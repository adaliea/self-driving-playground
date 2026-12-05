/**
 * Editor assistance: notices when someone is stuck and offers help in a card next to the code.
 *
 * Detectors (detectors.ts) watch the simulation and the editor and report active signals. The written
 * hint library (hints.ts) answers each signal for free. In a race room with a key, the room server can
 * also ask Claude for a hint about the player's own code when the written hints haven't helped.
 */

export type AssistSignalId =
  /** The compiler has blocked the code (syntax errors) for a while. */
  | 'compile-error'
  /** Red TypeScript underlines have stayed for a while. The code may still run. */
  | 'type-error'
  /** The driver keeps throwing the same runtime error. */
  | 'runtime-error'
  /** The car sits still or crawls with nothing ahead holding it back. */
  | 'not-moving'
  /** The car keeps causing crashes. */
  | 'crashing'
  /** The car weaves from side to side across its lane. */
  | 'lane-weave'
  /** The car keeps hitting the road edge or drifts out of its lane and stays out. */
  | 'leaving-road'
  /** The room's test drive rejected the same problem twice in a row. */
  | 'rejected'
  /**
   * The presenter has moved on to a step (a PID, a steering PID, feedforward) this player's code hasn't
   * taken, though nothing is going wrong. A quiet nudge: it only glows, and never asks Claude.
   */
  | 'next-step';

export const ASSIST_SIGNAL_IDS: readonly AssistSignalId[] = [
  'compile-error',
  'type-error',
  'runtime-error',
  'not-moving',
  'crashing',
  'lane-weave',
  'leaving-road',
  'rejected',
  'next-step',
];

/** Short labels, used in the card header and the presenter's stuck board. */
export const ASSIST_SIGNAL_LABELS: Record<AssistSignalId, string> = {
  'compile-error': 'Code won’t compile',
  'type-error': 'Red underlines',
  'runtime-error': 'Runtime error',
  'not-moving': 'Car isn’t moving',
  crashing: 'Crashing',
  'lane-weave': 'Weaving in the lane',
  'leaving-road': 'Leaving the lane',
  rejected: 'Test drive rejected',
  'next-step': 'The talk’s next step',
};

/** One simulation sample of the player's own car, taken a few times a second while the simulation runs. */
export interface AssistSample {
  /** Simulation time in seconds. Goes back to 0 when the simulation resets. */
  t: number;
  /** m/s */
  speed: number;
  /** Meters from the center of the lane the car last settled in. Positive is right. */
  laneOffset: number;
  /** Lane width in meters, for scale. */
  laneWidth: number;
  /** Running totals since the last reset. */
  collisions: number;
  atFaultCollisions: number;
  edgeHits: number;
  /** Bumper-to-bumper gap to the nearest car ahead in the same lane, in meters, if any within 120 m. */
  leadGap?: number;
  /** The speed of that car, m/s. */
  leadSpeed?: number;
  /** What the player's code returned (before assists), -1..1. */
  motor: number;
  steering: number;
  /** True while the assist is overriding the code, so its own steering or motor isn't being tested. */
  steerAssist: boolean;
  accelerateAssist: boolean;
}

/** One editor diagnostic, 1-based line. */
export interface AssistDiagnostic {
  line: number;
  message: string;
}

/** Everything outside the simulation that the detectors look at. */
export interface AssistObservation {
  /** Wall clock, ms (Date.now()). */
  now: number;
  code: string;
  /** Compiler errors that block the code from loading. Formatted like "Line 12, column 4: ..." when they have a position. */
  compileErrors: string[];
  /** Red underlines in Autopilot.ts. */
  typeErrors: AssistDiagnostic[];
  runtimeError?: string;
  /** True while the simulation is playing. */
  running: boolean;
  /** Wall clock ms of the last edit to Autopilot.ts. */
  lastEditAt: number;
  /** The room's latest test-drive verdict, when it rejected the code. `streak` counts rejections in a row for `check`. */
  rejection?: { check: string; message: string; streak: number };
  /** Where the room's talk is up to. Undefined in the solo playground. */
  talk?: AssistTalk;
}

/** A small chart of the evidence, drawn as a sparkline in the card. */
export interface AssistSeries {
  label: string;
  unit: string;
  values: number[];
  /** A reference line, e.g. the lane center at 0. */
  reference?: number;
}

export interface ActiveSignal {
  id: AssistSignalId;
  /**
   * Distinguishes different problems under the same signal, e.g. two different compile errors.
   * A new key restarts the stuck timer.
   */
  key: string;
  /** Wall clock ms when this problem (this key) was first seen. */
  since: number;
  /** 1-based line in Autopilot.ts the help is about. */
  line: number;
  /** One short sentence of what was seen, e.g. "3 crashes you caused in the last 40 s". */
  evidence: string;
  series?: AssistSeries;
  /** Raw facts for the hint library and for Claude, e.g. { error: "...", amplitude: 1.2 }. */
  facts: Record<string, string | number | boolean>;
}

/** One step of a written hint. Steps go from a gentle nudge to a concrete snippet. */
export interface HintStep {
  title: string;
  /**
   * Markdown subset: paragraphs, **bold**, *italic*, `code`, bullet lists, ```ts fences,
   * and math as $inline$ or $$display$$ (KaTeX).
   */
  markdown: string;
  /** Optional TypeScript to copy. Never a whole solution. */
  snippet?: string;
}

/** A hint Claude wrote for this player's code. Same markdown subset as HintStep. */
export interface AiHint {
  title: string;
  markdown: string;
  /** 1-based line in Autopilot.ts the hint points at, if any. */
  line?: number;
  snippet?: string;
}

/** What the player's browser sends the room server when it wants Claude's help. */
export interface AiHintRequest {
  signal: AssistSignalId;
  evidence: string;
  facts: Record<string, string | number | boolean>;
  source: string;
  /** Titles of the written hint steps the player has already seen, so Claude doesn't repeat them. */
  seenHints: string[];
  /** Short plain-text telemetry summary, at most a couple of KB. */
  telemetry: string;
  /** Example id of the presenter's latest checkpoint, if any. The server fills this in from the room. */
  checkpointId?: string;
  /** Toolbox helpers (snippet ids) the presenter still has locked. The server fills this in from the room. */
  lockedHelpers?: string[];
}

/**
 * Where a room's talk is up to, so hints point at the step the room is on and never at a locked helper.
 * Undefined in the solo playground, which follows no talk.
 */
export interface AssistTalk {
  /** Example id of the presenter's latest checkpoint; undefined near the start of the talk. */
  checkpointId?: string;
  /** Toolbox snippet ids the presenter still has locked. */
  lockedHelpers: readonly string[];
}

/** Room-wide assistance settings the server sends each player. */
export interface AssistPlayerConfig {
  /** Written hints on or off for the whole room. */
  hints: boolean;
  /** True when Claude hints are on, a key is set, and the budget isn't spent. */
  ai: boolean;
}

/** What the presenter sees under Host controls. The key itself never leaves the server. */
export interface AssistAdminState {
  hintsEnabled: boolean;
  aiEnabled: boolean;
  /** "sk-ant-…a1b2" when a key is set. */
  keyHint?: string;
  keySetAt?: number;
  /** Why the last key was refused, or why calls are failing. */
  keyError?: string;
  /** True when the Worker's DISABLE_AI_HINTS switch is on: no Claude calls for any room. */
  disabledByServer: boolean;
  budgetUsd: number;
  spentUsd: number;
  aiHintCount: number;
  perPlayerLimit: number;
  model: string;
  /** How many players are currently stuck on each signal. */
  stuck: Partial<Record<AssistSignalId, number>>;
}

export const DEFAULT_AI_BUDGET_USD = 100;
export const DEFAULT_AI_HINTS_PER_PLAYER = 8;
export const MAX_AI_BUDGET_USD = 500;
