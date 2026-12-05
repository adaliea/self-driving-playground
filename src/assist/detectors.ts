import { findAnchorLine, parseErrorLine } from './anchors';
import { checkpointTitle, missingTalkStep } from './talk';
import type { ActiveSignal, AssistObservation, AssistSample, AssistSeries, AssistSignalId } from './types';

/** Thresholds for the simulation-based detectors. Times are simulation seconds. */
export const DETECTOR_RULES = {
  /** Simulation history kept. */
  historySeconds: 60,
  /**
   * Samples taken this soon after an edit may still come from the old code (the compile is debounced),
   * so evidence only counts from this long after the last edit.
   */
  editSettleMs: 1500,
  notMoving: { seconds: 8, maxSpeed: 3, clearAhead: 25 },
  crashing: { seconds: 45, atFault: 2, collisions: 3 },
  laneWeave: { seconds: 20, minSpan: 10, hysteresis: 0.3, crossings: 4, amplitude: 0.6 },
  leavingRoad: { seconds: 30, edgeHits: 2, offLaneFraction: 0.45, offLaneSeconds: 5 },
  /** Rejections in a row, for the same check, before it counts. */
  rejectionStreak: 2,
  /** A problem not seen for this long is forgotten, so it starts a fresh stuck timer if it comes back. */
  forgetAfterMs: 90_000,
  /** Points in a card's sparkline. */
  seriesPoints: 60,
} as const;

/** Most important first. Earlier signals also explain later ones: a car whose code won't compile doesn't move. */
const PRIORITY: AssistSignalId[] = [
  'compile-error',
  'runtime-error',
  'rejected',
  'type-error',
  'crashing',
  'leaving-road',
  'lane-weave',
  'not-moving',
  // Not a problem, just a step the room has taken: anything actually going wrong comes first.
  'next-step',
];

interface TimedSample extends AssistSample {
  /** Wall clock ms when the sample was pushed. */
  at: number;
}

type Detection = Omit<ActiveSignal, 'since'>;

/**
 * Watches the player's car and editor and reports what they seem stuck on. It only reports what is
 * happening now; how long someone has to be stuck before help appears is up to the caller, using `since`.
 */
export class AssistEngine {
  private samples: TimedSample[] = [];
  /** First and last time each problem (signal id + key) was seen, wall clock ms. */
  private readonly seen = new Map<string, { since: number; lastSeen: number }>();

  /** Adds a sample of the car. A sample earlier than the last one means the simulation reset, which clears the history. */
  pushSample(sample: AssistSample, now = Date.now()): void {
    const last = this.samples[this.samples.length - 1];
    if (last && sample.t < last.t - 1e-6) this.samples = [];
    this.samples.push({ ...sample, at: now });
    const oldest = sample.t - DETECTOR_RULES.historySeconds;
    let drop = 0;
    while (drop < this.samples.length && this.samples[drop].t < oldest) drop += 1;
    if (drop > 0) this.samples.splice(0, drop);
  }

  /** Forgets the car's history, e.g. after the simulation resets. Stuck timers keep running. */
  reset(): void {
    this.samples = [];
  }

  /**
   * A short plain-text summary of the last ~20 s of driving, for Claude. Empty when there are no samples.
   * Includes samples from before the last edit: it describes what the car did, whichever code drove it.
   */
  summary(seconds = 20): string {
    if (this.samples.length === 0) return '';
    const window = windowOf(this.samples, seconds);
    const first = window[0];
    const latest = window[window.length - 1];
    const span = spanOf(window);
    const kmh = (speed: number) => Math.round(speed * 3.6);
    const speeds = window.map((sample) => sample.speed);
    const offsets = window.map((sample) => sample.laneOffset);
    const motors = window.map((sample) => sample.motor);
    const steerings = window.map((sample) => sample.steering);
    const saturated = (values: number[]) => percentOf(values.filter((value) => Math.abs(value) > 0.98).length, values.length);
    const gaps = window.map((sample) => sample.leadGap).filter((gap): gap is number => gap !== undefined);
    const rms = Math.sqrt(mean(offsets.map((offset) => offset * offset)));
    const lines = [
      `Last ${span.toFixed(1)} s of simulation (t=${first.t.toFixed(1)}..${latest.t.toFixed(1)} s, ${window.length} samples).`,
      `Speed km/h: min ${kmh(Math.min(...speeds))}, avg ${kmh(mean(speeds))}, max ${kmh(Math.max(...speeds))}, now ${kmh(latest.speed)}.`,
      `Lane offset m (positive = right of lane center, lane ${latest.laneWidth.toFixed(1)} m wide): min ${Math.min(...offsets).toFixed(2)}, max ${Math.max(...offsets).toFixed(2)}, RMS ${rms.toFixed(2)}, now ${latest.laneOffset.toFixed(2)}, ${countCrossings(offsets, DETECTOR_RULES.laneWeave.hysteresis)} crossings of the center.`,
      `Code's motor: min ${Math.min(...motors).toFixed(2)}, avg ${mean(motors).toFixed(2)}, max ${Math.max(...motors).toFixed(2)}, at ±1 ${saturated(motors)} of the time.`,
      `Code's steering: min ${Math.min(...steerings).toFixed(2)}, avg ${mean(steerings).toFixed(2)}, max ${Math.max(...steerings).toFixed(2)}, at ±1 ${saturated(steerings)} of the time.`,
      `In this window: ${latest.collisions - first.collisions} collisions (${latest.atFaultCollisions - first.atFaultCollisions} caused by this car), ${latest.edgeHits - first.edgeHits} road-edge hits.`,
      gaps.length > 0
        ? `Car ahead in lane present ${percentOf(gaps.length, window.length)} of the time: gap m min ${Math.min(...gaps).toFixed(1)}, avg ${mean(gaps).toFixed(1)}.`
        : 'No car ahead in the lane within 120 m.',
      `Assists: Steer for me ${latest.steerAssist ? 'ON (the code’s steering is ignored)' : 'off'}, Accelerate for me ${latest.accelerateAssist ? 'ON (the code’s motor is ignored)' : 'off'}.`,
    ];
    return lines.join('\n').slice(0, 1200);
  }

  /** The problems seen right now, most important first. */
  evaluate(observation: AssistObservation): ActiveSignal[] {
    const now = observation.now;
    const detections: Detection[] = [];
    const add = (detection: Detection | undefined) => {
      if (detection) detections.push(detection);
    };

    const compile = detectCompileError(observation);
    add(compile);
    const runtime = compile ? undefined : detectRuntimeError(observation);
    add(runtime);
    add(detectRejection(observation));
    if (!compile) add(detectNextStep(observation));
    if (!compile) add(detectTypeError(observation));

    // A car whose code doesn't load or keeps throwing coasts, so the driving detectors would only repeat that.
    if (!compile && !runtime) {
      const fresh = this.samples.filter((sample) => sample.at >= observation.lastEditAt + DETECTOR_RULES.editSettleMs);
      if (fresh.length > 1) {
        add(detectCrashing(fresh, observation.code));
        add(detectLeavingRoad(fresh, observation.code));
        add(detectLaneWeave(fresh, observation.code));
        add(detectNotMoving(fresh, observation.code));
      }
    }

    for (const [key, entry] of this.seen) {
      if (now - entry.lastSeen > DETECTOR_RULES.forgetAfterMs) this.seen.delete(key);
    }
    return detections
      .map((detection) => {
        const mapKey = `${detection.id}\n${detection.key}`;
        const entry = this.seen.get(mapKey) ?? { since: now, lastSeen: now };
        entry.lastSeen = now;
        this.seen.set(mapKey, entry);
        return { ...detection, since: entry.since };
      })
      .sort((a, b) => PRIORITY.indexOf(a.id) - PRIORITY.indexOf(b.id));
  }
}

// ---------------------------------------------------------------------------
// Editor and room detectors

function detectCompileError(observation: AssistObservation): Detection | undefined {
  const [first] = observation.compileErrors;
  if (!first) return undefined;
  const line = parseErrorLine(first);
  const message = stripPosition(first);
  return {
    id: 'compile-error',
    key: normalizeMessage(message),
    line: line ?? findAnchorLine(observation.code, 'autopilot'),
    evidence: truncate(line ? `Line ${line}: ${message}` : message),
    facts: { error: message, count: observation.compileErrors.length, ...(line ? { errorLine: line } : {}) },
  };
}

function detectTypeError(observation: AssistObservation): Detection | undefined {
  const [first] = observation.typeErrors;
  if (!first) return undefined;
  return {
    id: 'type-error',
    key: normalizeMessage(first.message),
    line: first.line,
    evidence: truncate(`Red underline on line ${first.line}: ${firstLine(first.message)}`),
    facts: { error: first.message, errorLine: first.line, count: observation.typeErrors.length },
  };
}

function detectRuntimeError(observation: AssistObservation): Detection | undefined {
  if (!observation.running || !observation.runtimeError) return undefined;
  const message = firstLine(observation.runtimeError);
  return {
    id: 'runtime-error',
    key: normalizeMessage(message),
    line: runtimeErrorLine(observation.code, message),
    evidence: truncate(`Your code throws: ${message}`),
    facts: { error: message },
  };
}

const NEXT_STEP_TEXT = {
  'distance-pid': { what: 'a PID for the motor', anchor: 'motor' },
  'steering-pid': { what: 'a PID for steering', anchor: 'steering' },
  'steering-feedforward': { what: 'steering feedforward', anchor: 'steering' },
} as const;

function detectNextStep(observation: AssistObservation): Detection | undefined {
  const step = missingTalkStep(observation.code, observation.talk);
  if (!step) return undefined;
  const text = NEXT_STEP_TEXT[step];
  const checkpoint = checkpointTitle(observation.talk);
  return {
    id: 'next-step',
    // A new checkpoint or step starts a fresh wait, and "Not now" lasts until one of them changes.
    key: `${observation.talk?.checkpointId}:${step}`,
    line: (step === 'distance-pid' && motorDeclarationLine(observation.code)) || findAnchorLine(observation.code, text.anchor),
    evidence: `The room has moved on to ${text.what}; your code doesn’t have it yet.`,
    facts: { step, ...(checkpoint ? { checkpoint } : {}) },
  };
}

/** Where bang-bang starts (`let motor = 0.5;`), which the hint says to delete. 0 when there's no such line. */
function motorDeclarationLine(code: string): number {
  return code.split('\n').findIndex((line) => /^\s*(?:let|var)\s+motor\b/.test(line)) + 1;
}

function detectRejection(observation: AssistObservation): Detection | undefined {
  const rejection = observation.rejection;
  if (!rejection || rejection.streak < DETECTOR_RULES.rejectionStreak) return undefined;
  const target = rejection.check === 'blocking' ? 'motor' : rejection.check === 'collisions' ? 'follow' : 'autopilot';
  const line =
    rejection.check === 'errors' ? runtimeErrorLine(observation.code, rejection.message) : findAnchorLine(observation.code, target);
  return {
    id: 'rejected',
    key: rejection.check,
    line,
    evidence: truncate(`Rejected ${rejection.streak} times in a row: ${firstSentence(rejection.message)}`),
    facts: { check: rejection.check, message: rejection.message, streak: rejection.streak },
  };
}

/** The line a runtime error most likely comes from: where the property it names is read, else autopilot. */
function runtimeErrorLine(code: string, message: string): number {
  const property = /\(reading '([^']+)'\)|of undefined reading '([^']+)'|\.(\w+) is not a function|(\w+) is not a function|(\w+) is not defined/.exec(message);
  const name = property?.slice(1).find(Boolean);
  if (name) {
    const lines = code.split('\n');
    const pattern = new RegExp(`(?:\\.|\\b)${escapeRegExp(name)}\\b`);
    const index = lines.findIndex((line) => !/^\s*(?:\/\/|\*)/.test(line) && pattern.test(line));
    if (index !== -1) return index + 1;
  }
  return findAnchorLine(code, 'autopilot');
}

// ---------------------------------------------------------------------------
// Driving detectors. `samples` are the fresh samples, oldest first, at least two.

function windowOf(samples: TimedSample[], seconds: number): TimedSample[] {
  const end = samples[samples.length - 1].t;
  return samples.filter((sample) => sample.t >= end - seconds - 1e-6);
}

function spanOf(samples: TimedSample[]): number {
  return samples.length > 1 ? samples[samples.length - 1].t - samples[0].t : 0;
}

function detectNotMoving(samples: TimedSample[], code: string): Detection | undefined {
  const rules = DETECTOR_RULES.notMoving;
  const latest = samples[samples.length - 1];
  if (latest.accelerateAssist) return undefined;
  const window = windowOf(samples, rules.seconds);
  // The window must reach back the full time: fresh samples may only cover the last few seconds.
  if (spanOf(window) < rules.seconds - 0.5) return undefined;
  if (window.some((sample) => sample.speed >= rules.maxSpeed)) return undefined;
  const heldBack = window.filter((sample) => sample.leadGap !== undefined && sample.leadGap < rules.clearAhead).length;
  if (heldBack > window.length / 4) return undefined;
  const averageSpeed = mean(window.map((sample) => sample.speed));
  const averageMotor = mean(window.map((sample) => sample.motor));
  return {
    id: 'not-moving',
    key: 'not-moving',
    line: findAnchorLine(code, 'motor'),
    evidence:
      averageSpeed < 0.5
        ? `Stopped for the last ${Math.round(rules.seconds)} s with an empty road ahead.`
        : `Crawling at ${averageSpeed.toFixed(1)} m/s for ${Math.round(rules.seconds)} s with nothing ahead.`,
    series: series(window, 'Speed', 'm/s', (sample) => sample.speed),
    facts: {
      averageSpeed: round(averageSpeed, 2),
      averageMotor: round(averageMotor, 2),
      maxMotor: round(Math.max(...window.map((sample) => sample.motor)), 2),
      seconds: rules.seconds,
    },
  };
}

function detectCrashing(samples: TimedSample[], code: string): Detection | undefined {
  const rules = DETECTOR_RULES.crashing;
  const window = windowOf(samples, rules.seconds);
  const first = window[0];
  const latest = window[window.length - 1];
  const atFault = latest.atFaultCollisions - first.atFaultCollisions;
  const collisions = latest.collisions - first.collisions;
  if (atFault < rules.atFault && collisions < rules.collisions) return undefined;
  const seconds = Math.max(1, Math.round(spanOf(window)));
  const gaps = window.map((sample) => sample.leadGap).filter((gap): gap is number => gap !== undefined);
  const evidence =
    atFault >= rules.atFault
      ? `You caused ${atFault} crashes in the last ${seconds} s.`
      : `${collisions} crashes in the last ${seconds} s.`;
  return {
    id: 'crashing',
    key: 'crashing',
    line: findAnchorLine(code, 'follow'),
    evidence,
    series: series(window, 'Gap to the car ahead', 'm', (sample) => Math.min(sample.leadGap ?? 60, 60)),
    facts: {
      atFaultCrashes: atFault,
      crashes: collisions,
      seconds,
      closestGap: gaps.length > 0 ? round(Math.min(...gaps), 1) : 'none',
      averageSpeed: round(mean(window.map((sample) => sample.speed)), 1),
      averageMotor: round(mean(window.map((sample) => sample.motor)), 2),
      minMotor: round(Math.min(...window.map((sample) => sample.motor)), 2),
      steerAssist: latest.steerAssist,
    },
  };
}

function detectLaneWeave(samples: TimedSample[], code: string): Detection | undefined {
  const rules = DETECTOR_RULES.laneWeave;
  const latest = samples[samples.length - 1];
  if (latest.steerAssist) return undefined;
  const window = windowOf(samples, rules.seconds);
  if (spanOf(window) < rules.minSpan) return undefined;
  const crossings = countCrossings(window.map((sample) => sample.laneOffset), rules.hysteresis);
  const amplitude = Math.max(...window.map((sample) => Math.abs(sample.laneOffset)));
  if (crossings < rules.crossings || amplitude < rules.amplitude) return undefined;
  const seconds = Math.round(spanOf(window));
  const steeringSwing = Math.max(...window.map((sample) => Math.abs(sample.steering)));
  return {
    id: 'lane-weave',
    key: 'lane-weave',
    line: findAnchorLine(code, 'steering'),
    evidence: `Weaving ±${amplitude.toFixed(1)} m across the lane, ${crossings} swings in ${seconds} s.`,
    series: { ...series(window, 'Offset from lane center', 'm', (sample) => sample.laneOffset), reference: 0 },
    facts: {
      amplitude: round(amplitude, 2),
      swings: crossings,
      seconds,
      // Two swings make one full period.
      periodSeconds: round((2 * seconds) / crossings, 1),
      maxSteering: round(steeringSwing, 2),
      steeringSaturated: steeringSwing > 0.98,
    },
  };
}

function detectLeavingRoad(samples: TimedSample[], code: string): Detection | undefined {
  const rules = DETECTOR_RULES.leavingRoad;
  const latest = samples[samples.length - 1];
  if (latest.steerAssist) return undefined;
  const window = windowOf(samples, rules.seconds);
  const edgeHits = latest.edgeHits - window[0].edgeHits;
  const limit = rules.offLaneFraction * latest.laneWidth;
  // The longest stretch out of the lane, in simulation seconds, ending at the latest sample.
  let outSince: number | undefined;
  for (const sample of window) {
    if (Math.abs(sample.laneOffset) > limit) outSince ??= sample.t;
    else outSince = undefined;
  }
  const outSeconds = outSince === undefined ? 0 : latest.t - outSince;
  if (edgeHits < rules.edgeHits && outSeconds < rules.offLaneSeconds) return undefined;

  const off = window.filter((sample) => Math.abs(sample.laneOffset) > 0.3);
  // Steering should push back toward the center: against the offset. Steering along it makes things worse.
  const wrongWay = off.length >= 4 && mean(off.map((sample) => Math.sign(sample.steering) * Math.sign(sample.laneOffset))) > 0.5;
  const maxOffset = Math.max(...window.map((sample) => Math.abs(sample.laneOffset)));
  const side = mean(window.map((sample) => sample.laneOffset)) > 0 ? 'right' : 'left';
  const seconds = Math.max(1, Math.round(spanOf(window)));
  return {
    id: 'leaving-road',
    key: 'leaving-road',
    line: findAnchorLine(code, 'steering'),
    evidence:
      edgeHits >= rules.edgeHits
        ? `Hit the road edge ${edgeHits} times in ${seconds} s.`
        : `${Math.abs(latest.laneOffset).toFixed(1)} m ${side} of the lane center for ${Math.round(outSeconds)} s.`,
    series: { ...series(window, 'Offset from lane center', 'm', (sample) => sample.laneOffset), reference: 0 },
    facts: {
      edgeHits,
      seconds,
      maxOffset: round(maxOffset, 2),
      side,
      steeringWrongWay: wrongWay,
      averageSteering: round(mean(window.map((sample) => sample.steering)), 2),
    },
  };
}

// ---------------------------------------------------------------------------
// Helpers

/** Sign changes of `values`, ignoring wiggles inside ±hysteresis. */
export function countCrossings(values: number[], hysteresis: number): number {
  let side = 0;
  let crossings = 0;
  for (const value of values) {
    const next = value > hysteresis ? 1 : value < -hysteresis ? -1 : 0;
    if (next === 0) continue;
    if (side !== 0 && next !== side) crossings += 1;
    side = next;
  }
  return crossings;
}

function series(samples: TimedSample[], label: string, unit: string, value: (sample: TimedSample) => number): AssistSeries {
  return { label, unit, values: downsample(samples.map(value), DETECTOR_RULES.seriesPoints).map((v) => round(v, 2)) };
}

function downsample(values: number[], points: number): number[] {
  if (values.length <= points) return values;
  return Array.from({ length: points }, (_, index) => values[Math.round((index * (values.length - 1)) / (points - 1))]);
}

function mean(values: number[]): number {
  return values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;
}

function percentOf(count: number, total: number): string {
  return `${total === 0 ? 0 : Math.round((count / total) * 100)}%`;
}

function round(value: number, digits: number): number {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
}

function stripPosition(message: string): string {
  return message.replace(/^Line \d+, column \d+:\s*/, '');
}

/** Same problem, same key: positions and numbers in a message don't make it a new problem. */
function normalizeMessage(message: string): string {
  return firstLine(stripPosition(message))
    .replace(/\d+(?:\.\d+)?/g, '#')
    .trim()
    .slice(0, 200);
}

function firstLine(message: string): string {
  return message.split('\n')[0].trim();
}

function firstSentence(message: string): string {
  const line = firstLine(message);
  const end = line.search(/[.!?](?:\s|$)/);
  return end === -1 ? line : line.slice(0, end + 1);
}

function truncate(text: string, length = 140): string {
  return text.length <= length ? text : `${text.slice(0, length - 1).trimEnd()}…`;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
