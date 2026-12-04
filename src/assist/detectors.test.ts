import { describe, expect, it } from 'vitest';
import { compileUserCode } from '../sandbox/compiler';
import { driverFactoryBody } from '../sandbox/runnerSource';
import { DEFAULT_SETTINGS, DRIVER_LATENCY_STEPS, FIXED_TIMESTEP, Simulation } from '../simulation';
import { brakingStarterExample, checkpointExamples, controllerExamples, starterExample } from '../toolbox/examples';
import type { PlaygroundSettings } from '../types';
import { AssistEngine, countCrossings } from './detectors';
import { assistSampleFromSimulation } from './sample';
import type { ActiveSignal, AssistObservation, AssistSample } from './types';

// Drivers go through the real compiler and the same runtime wrapper the server and sandbox use.
function loadDriver(source: string): (input: unknown) => unknown {
  const compiled = compileUserCode(source);
  if (!compiled.ok) throw new Error(compiled.errors.join('\n'));
  return new Function(driverFactoryBody(compiled.js))() as (input: unknown) => unknown;
}

const exampleCode = (id: string) =>
  [...controllerExamples, ...checkpointExamples, starterExample, brakingStarterExample].find((example) => example.id === id)!.code;

const START = 1_000_000;

function observation(code: string, now: number, extra: Partial<AssistObservation> = {}): AssistObservation {
  return { now, code, compileErrors: [], typeErrors: [], running: true, lastEditAt: 0, ...extra };
}

/**
 * Drives `source` in the real simulation for `seconds`, sampling 4 times a second like the app,
 * with wall time running at simulation speed. Returns every signal id seen and the final signals.
 */
function drive(source: string, seconds: number, settings: Partial<PlaygroundSettings> = {}) {
  const fullSettings = { ...DEFAULT_SETTINGS, steerAssist: false, accelerateAssist: false, ...settings };
  const simulation = new Simulation(fullSettings);
  const autopilot = loadDriver(source);
  const engine = new AssistEngine();
  const delayed: unknown[] = [];
  const seen = new Set<string>();
  let last: ActiveSignal[] = [];
  let nextSample = 0;
  let lastOutput = { motor: 0, steering: 0 };
  while (simulation.currentTime < seconds) {
    const output = autopilot(simulation.createEgoInput(fullSettings, FIXED_TIMESTEP));
    delayed.push(output);
    const applied = delayed.length > DRIVER_LATENCY_STEPS ? delayed.shift() : undefined;
    simulation.step(FIXED_TIMESTEP, applied, fullSettings);
    if (applied && typeof applied === 'object') lastOutput = applied as { motor: number; steering: number };
    if (simulation.currentTime >= nextSample) {
      nextSample += 0.25;
      const now = START + simulation.currentTime * 1000;
      engine.pushSample(assistSampleFromSimulation(simulation, fullSettings, lastOutput), now);
      last = engine.evaluate(observation(source, now));
      for (const signal of last) seen.add(signal.id);
    }
  }
  return { seen, last };
}

function sample(t: number, patch: Partial<AssistSample> = {}): AssistSample {
  return {
    t,
    speed: 25,
    laneOffset: 0,
    laneWidth: 3.7,
    collisions: 0,
    atFaultCollisions: 0,
    edgeHits: 0,
    motor: 0.5,
    steering: 0,
    steerAssist: false,
    accelerateAssist: false,
    ...patch,
  };
}

/** Pushes samples every 0.25 s from t0 to t1 and evaluates at the end. */
function feed(engine: AssistEngine, t0: number, t1: number, patch: (t: number) => Partial<AssistSample>, extra: Partial<AssistObservation> = {}) {
  for (let t = t0; t <= t1 + 1e-9; t += 0.25) engine.pushSample(sample(t, patch(t)), START + t * 1000);
  return engine.evaluate(observation(exampleCode('starter'), START + t1 * 1000, extra));
}

describe('AssistEngine with the real simulation', () => {
  it('sees the bad oscillating controller weave', () => {
    const { seen } = drive(exampleCode('bad-oscillator'), 30);
    expect(seen.has('lane-weave')).toBe(true);
  }, 30_000);

  it.each(['checkpoint-tuned-steering', 'checkpoint-race-ready', 'pid-lane-default'])('stays quiet for %s', (id) => {
    const { seen } = drive(exampleCode(id), 40);
    expect([...seen]).toEqual([]);
  }, 30_000);

  it('stays quiet for the braking starter with Steer for me on', () => {
    const { seen } = drive(exampleCode('starter-braking'), 40, { steerAssist: true });
    expect([...seen]).toEqual([]);
  }, 30_000);

  // The talk opens with this: bang-bang without braking rear-ends traffic, which is the point of the slide.
  it('sees the plain starter crash', () => {
    const { seen } = drive(exampleCode('starter'), 60, { steerAssist: true });
    expect(seen.has('crashing')).toBe(true);
  }, 30_000);

  it('sees a car steering the wrong way leave its lane', () => {
    const source = exampleCode('starter').replace('lane.centerOffset * 0.3', '-lane.centerOffset * 0.3 - 0.05');
    const { seen, last } = drive(source, 30);
    expect(seen.has('leaving-road')).toBe(true);
    const leaving = last.find((signal) => signal.id === 'leaving-road');
    if (leaving) expect(leaving.facts.steeringWrongWay).toBe(true);
  }, 30_000);

  it('sees a parked car', () => {
    const source = exampleCode('starter').replace('let motor = 0.5;', 'let motor = -1;');
    const { last } = drive(source, 15, { steerAssist: true });
    expect(last.map((signal) => signal.id)).toContain('not-moving');
  }, 30_000);

  it('sees a car that rams traffic', () => {
    const source = exampleCode('starter').replace('motor = 0;\n', 'motor = 1;\n').replace('let motor = 0.5;', 'let motor = 1;');
    const { seen } = drive(source, 60, { steerAssist: true, trafficDensity: 0.7 });
    expect(seen.has('crashing')).toBe(true);
  }, 30_000);
});

describe('AssistEngine', () => {
  it('reports compile errors with their line and a stable key', () => {
    const engine = new AssistEngine();
    const first = engine.evaluate(
      observation('x', START, { compileErrors: ["Line 12, column 4: ';' expected."] }),
    );
    expect(first).toMatchObject([{ id: 'compile-error', line: 12, since: START }]);
    const later = engine.evaluate(observation('x', START + 5000, { compileErrors: ["Line 13, column 2: ';' expected."] }));
    expect(later[0]).toMatchObject({ line: 13, since: START, key: first[0].key });
  });

  it('starts a new timer for a different problem, and forgets old ones', () => {
    const engine = new AssistEngine();
    engine.evaluate(observation('x', START, { typeErrors: [{ line: 3, message: "Cannot find name 'leed'." }] }));
    const other = engine.evaluate(observation('x', START + 1000, { typeErrors: [{ line: 3, message: "Cannot find name 'lane'." }] }));
    expect(other[0].since).toBe(START + 1000);
    engine.evaluate(observation('x', START + 200_000));
    const back = engine.evaluate(observation('x', START + 201_000, { typeErrors: [{ line: 3, message: "Cannot find name 'leed'." }] }));
    expect(back[0].since).toBe(START + 201_000);
  });

  it('hides driving signals behind a compile error', () => {
    const engine = new AssistEngine();
    const signals = feed(engine, 0, 12, () => ({ speed: 0, motor: 0 }), { compileErrors: ['Line 2, column 1: oops'] });
    expect(signals.map((signal) => signal.id)).toEqual(['compile-error']);
  });

  it('reports runtime errors only while running, at the line that reads the property', () => {
    const engine = new AssistEngine();
    const code = 'export function autopilot(input) {\n  const lead = undefined;\n  return { motor: lead.relativeY, steering: 0 };\n}';
    const error = "Cannot read properties of undefined (reading 'relativeY')";
    expect(engine.evaluate(observation(code, START, { runtimeError: error, running: false }))).toEqual([]);
    expect(engine.evaluate(observation(code, START, { runtimeError: error }))).toMatchObject([{ id: 'runtime-error', line: 3 }]);
  });

  it('reports a repeated rejection, keyed by check', () => {
    const engine = new AssistEngine();
    const rejection = { check: 'collisions', message: 'The car caused 5 crashes in 30 s.', streak: 1 };
    expect(engine.evaluate(observation(exampleCode('starter'), START, { rejection }))).toEqual([]);
    const signals = engine.evaluate(observation(exampleCode('starter'), START, { rejection: { ...rejection, streak: 2 } }));
    expect(signals).toMatchObject([{ id: 'rejected', key: 'collisions' }]);
  });

  it('only counts driving evidence from after the last edit', () => {
    const engine = new AssistEngine();
    const before = feed(engine, 0, 12, () => ({ speed: 0, motor: 0 }));
    expect(before.map((signal) => signal.id)).toEqual(['not-moving']);
    const after = engine.evaluate(observation(exampleCode('starter'), START + 12_500, { lastEditAt: START + 12_000 }));
    expect(after).toEqual([]);
  });

  it('keeps the stuck timer across an edit when the problem comes back', () => {
    const engine = new AssistEngine();
    const first = feed(engine, 0, 12, () => ({ speed: 0, motor: 0 }));
    const editAt = START + 12_500;
    for (let t = 13; t <= 25; t += 0.25) engine.pushSample(sample(t, { speed: 0, motor: 0 }), START + t * 1000);
    const again = engine.evaluate(observation(exampleCode('starter'), START + 25_000, { lastEditAt: editAt }));
    expect(again[0]).toMatchObject({ id: 'not-moving', since: first[0].since });
  });

  it('does not call a car stuck behind slow traffic not moving', () => {
    const engine = new AssistEngine();
    const signals = feed(engine, 0, 12, () => ({ speed: 1, leadGap: 6, leadSpeed: 1 }));
    expect(signals).toEqual([]);
  });

  it('clears history when the simulation resets', () => {
    const engine = new AssistEngine();
    feed(engine, 0, 12, () => ({ speed: 0 }));
    engine.pushSample(sample(0.25, { speed: 0 }), START + 13_000);
    expect(engine.evaluate(observation(exampleCode('starter'), START + 13_000))).toEqual([]);
  });

  it('sees weaving and keeps a sparkline of at most 60 points', () => {
    const engine = new AssistEngine();
    const signals = feed(engine, 0, 20, (t) => ({ laneOffset: Math.sin(t * 1.5) }));
    const weave = signals.find((signal) => signal.id === 'lane-weave')!;
    expect(weave).toBeDefined();
    expect(weave.series!.values.length).toBeLessThanOrEqual(60);
    expect(weave.evidence).toMatch(/Weaving ±1\.0 m/);
  });

  it('ignores weaving while Steer for me is on', () => {
    const engine = new AssistEngine();
    expect(feed(engine, 0, 20, (t) => ({ laneOffset: Math.sin(t * 1.5), steerAssist: true }))).toEqual([]);
  });

  it('summarizes the last 20 s of driving for Claude', () => {
    const engine = new AssistEngine();
    expect(engine.summary()).toBe('');
    feed(engine, 0, 30, (t) => ({ laneOffset: Math.sin(t * 1.5), steering: t > 25 ? 1 : 0.2, leadGap: 30, edgeHits: t > 28 ? 1 : 0 }));
    const summary = engine.summary();
    expect(summary.length).toBeLessThanOrEqual(1200);
    expect(summary).toMatch(/Last 20\.0 s/);
    expect(summary).toMatch(/Speed km\/h: min 90, avg 90, max 90/);
    expect(summary).toMatch(/1 road-edge hits/);
    expect(summary).toMatch(/at ±1 2\d% of the time/);
    expect(summary).toMatch(/Steer for me off/);
  });

  it('counts lane crossings with hysteresis', () => {
    expect(countCrossings([0.5, 0.1, -0.1, 0.2, -0.5, -0.2, 0.4], 0.3)).toBe(2);
  });
});

describe('AssistEngine and the talk’s next step', () => {
  const room = (checkpointId: string, lockedHelpers: string[] = []) => ({ talk: { checkpointId, lockedHelpers } });
  const nextStep = (code: string, extra: Partial<AssistObservation>) =>
    new AssistEngine().evaluate(observation(code, START, extra)).find((signal) => signal.id === 'next-step');

  it('notices bang-bang once the room has moved to a PID, at the motor line', () => {
    const signal = nextStep(brakingStarterExample.code, room('checkpoint-pid'));
    expect(signal?.facts.step).toBe('distance-pid');
    expect(brakingStarterExample.code.split('\n')[signal!.line - 1]).toMatch(/let motor = 0\.5/);
  });

  it('asks for the earliest missing step, and nothing once the code has caught up', () => {
    expect(nextStep(exampleCode('checkpoint-tuned-following'), room('checkpoint-race-ready'))?.facts.step).toBe('steering-pid');
    expect(nextStep(exampleCode('checkpoint-tuned-steering'), room('checkpoint-race-ready'))?.facts.step).toBe('steering-feedforward');
    expect(nextStep(exampleCode('checkpoint-race-ready'), room('checkpoint-race-ready'))).toBeUndefined();
  });

  it('does not count a TODO comment as taking the step', () => {
    // The steering-PID checkpoint names lanePid.update in a comment but still steers with a multiplier.
    expect(nextStep(exampleCode('checkpoint-steering-pid'), room('checkpoint-steering-pid'))?.facts.step).toBe('steering-pid');
  });

  it('stays quiet before any checkpoint, in the solo playground, for locked helpers, and while the code does not compile', () => {
    expect(nextStep(starterExample.code, {})).toBeUndefined();
    expect(nextStep(starterExample.code, { talk: { lockedHelpers: [] } })).toBeUndefined();
    expect(nextStep(exampleCode('checkpoint-tuned-steering'), room('checkpoint-race-ready', ['steering-feedforward']))).toBeUndefined();
    expect(nextStep(brakingStarterExample.code, { ...room('checkpoint-pid'), compileErrors: ["Line 3, column 1: ';' expected."] })).toBeUndefined();
  });

  it('keys the nudge by checkpoint and step, so a new one starts a fresh wait', () => {
    const engine = new AssistEngine();
    const first = engine.evaluate(observation(brakingStarterExample.code, START, room('checkpoint-pid')))[0];
    const later = engine.evaluate(observation(brakingStarterExample.code, START + 60_000, room('checkpoint-tuned-following')))[0];
    expect(first.key).not.toBe(later.key);
    expect(later.since).toBe(START + 60_000);
  });
});
