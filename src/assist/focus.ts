import type { ActiveSignal, AiHint, AssistSignalId, HintStep } from './types';

/** How long a problem must last before the line glows, by signal. Simulation problems already need evidence over a window. */
export const GLOW_AFTER_MS: Record<AssistSignalId, number> = {
  'compile-error': 40_000,
  'type-error': 60_000,
  'runtime-error': 20_000,
  'not-moving': 12_000,
  crashing: 8_000,
  'lane-weave': 15_000,
  'leaving-road': 10_000,
  rejected: 0,
  // Time to take the step along with the room before it nudges.
  'next-step': 150_000,
};
/**
 * Nudges about the talk rather than problems: they only glow (the card never opens by itself), never ask
 * Claude, give way to any real problem, and "Not now" lasts until the room moves to another step.
 */
export const NUDGE_SIGNALS: ReadonlySet<AssistSignalId> = new Set(['next-step']);
/** Problems that are really the same trouble: while one of a family is active, a card about another stays up. */
export const SIGNAL_FAMILY: Record<AssistSignalId, string> = {
  'compile-error': 'code',
  'type-error': 'code',
  'runtime-error': 'runtime',
  'not-moving': 'speed',
  crashing: 'speed',
  'lane-weave': 'steering',
  'leaving-road': 'steering',
  rejected: 'rejected',
  'next-step': 'next-step',
};
/** After the glow, the card opens by itself if nobody clicked it. */
export const AUTO_OPEN_AFTER_GLOW_MS = 45_000;
/** With the card open and the problem still there, Claude takes a closer look after this long… */
export const AI_AFTER_OPEN_MS = 50_000;
/** …or this long after they reached the last written step. */
export const AI_AFTER_LAST_STEP_MS = 15_000;
/** Claude hints only go to someone who has done something recently, so an idle tab never spends budget. */
export const ACTIVE_WITHIN_MS = 120_000;
export const SNOOZE_MS = 3 * 60_000;
/**
 * How long a problem must stay gone before the card calls it fixed. Driving problems only count time
 * spent driving the edited code: right after an edit, or while paused, there's no evidence either way.
 */
export const RESOLVE_AFTER_MS: Record<string, number> = {
  code: 5_000,
  runtime: 6_000,
  rejected: 1_000,
  speed: 20_000,
  steering: 20_000,
  'next-step': 3_000,
};
/** Families whose evidence comes from driving, so their "gone" time only counts while the simulation runs. */
const DRIVING_FAMILIES = new Set(['runtime', 'speed', 'steering']);
/** The detectors ignore samples from just after an edit, while the new code loads. */
const EDIT_SETTLE_MS = 1_500;
export const RESOLVED_DISPLAY_MS = 4_000;
export const TICK_MS = 1_000;

/** The problem the editor is helping with, and how far along that help is. */
export interface Focus {
  signal: ActiveSignal;
  steps: HintStep[];
  step: number;
  /** Wall clock ms. */
  glowAt?: number;
  openedAt?: number;
  /** When they first reached the last written step. */
  lastStepAt?: number;
  ai?: { status: 'loading' } | { status: 'ready'; hint: AiHint } | { status: 'unavailable'; message: string };
  /** How long the problem has been gone, counted as described at RESOLVE_AFTER_MS. */
  missingMs?: number;
  resolvedAt?: number;
}

/** What "Not now" snoozes: the problem, or for a nudge, that one step at that checkpoint. */
export function snoozeKey(signal: ActiveSignal): string {
  return NUDGE_SIGNALS.has(signal.id) ? `${signal.id}:${signal.key}` : signal.id;
}

export interface TickContext {
  now: number;
  /** What the detectors see right now, most important first. */
  signals: ActiveSignal[];
  quiet: readonly AssistSignalId[];
  /** snoozeKey → wall clock ms until which it is snoozed. */
  snoozed: ReadonlyMap<string, number>;
  running: boolean;
  lastEditAt: number;
  lastActivityAt: number;
  visible: boolean;
  /** Claude hints can be requested. */
  aiAvailable: boolean;
  /** Written steps for a newly focused problem. */
  hintsFor: (signal: ActiveSignal) => HintStep[];
}

export interface TickResult {
  focus: Focus | undefined;
  /** Problems this player has been stuck on long enough to glow, for the presenter's stuck board. */
  stuck: AssistSignalId[];
  /** True when the caller should ask Claude now; `focus.ai` is already 'loading'. */
  requestAi: boolean;
}

/** One second of the assistance state machine: glow → card → Claude → fixed. Pure, so it can be tested. */
export function advanceFocus(current: Focus | undefined, context: TickContext): TickResult {
  const { now, signals, quiet } = context;
  const stuckSignals = signals.filter((signal) => !quiet.includes(signal.id) && now - signal.since >= GLOW_AFTER_MS[signal.id]);
  const stuck = [...new Set(stuckSignals.map((signal) => signal.id))].sort();
  let next = current;

  if (current) {
    // A related problem counts as the same one: a weaving car that starts hitting the edge hasn't been fixed.
    // A nudge is about one step: once that's taken, the next step is a new nudge.
    const still =
      signals.find((signal) => signal.id === current.signal.id && signal.key === current.signal.key) ??
      (NUDGE_SIGNALS.has(current.signal.id)
        ? undefined
        : signals.find((signal) => SIGNAL_FAMILY[signal.id] === SIGNAL_FAMILY[current.signal.id] && !quiet.includes(signal.id)));
    if (current.resolvedAt !== undefined) {
      if (now - current.resolvedAt >= RESOLVED_DISPLAY_MS) next = undefined;
    } else if (still) {
      // Keep the card where it is, but refresh the evidence and chart while it's the same problem.
      const same = still.id === current.signal.id && still.key === current.signal.key;
      next = { ...current, signal: same ? { ...still, line: current.signal.line } : current.signal, missingMs: 0 };
    } else {
      const family = SIGNAL_FAMILY[current.signal.id];
      const counting = !DRIVING_FAMILIES.has(family) || (context.running && now - context.lastEditAt > EDIT_SETTLE_MS);
      const missingMs = (current.missingMs ?? 0) + (counting ? TICK_MS : 0);
      if (missingMs >= RESOLVE_AFTER_MS[family]) {
        // Only celebrate when the card was open; a glow just fades.
        next = current.openedAt !== undefined ? { ...current, resolvedAt: now } : undefined;
      } else if (missingMs !== current.missingMs) {
        next = { ...current, missingMs };
      }
    }
  }

  const available = stuckSignals.filter((signal) => (context.snoozed.get(snoozeKey(signal)) ?? 0) <= now);
  // A real problem takes over from a nudge nobody has opened.
  const problem = available.find((signal) => !NUDGE_SIGNALS.has(signal.id));
  if (next && NUDGE_SIGNALS.has(next.signal.id) && next.openedAt === undefined && next.resolvedAt === undefined && problem) next = undefined;
  if (!next) {
    const candidate = problem ?? available[0];
    if (candidate) next = { signal: candidate, steps: context.hintsFor(candidate), step: 0, glowAt: now };
  }

  let requestAi = false;
  if (next && next.resolvedAt === undefined) {
    const nudge = NUDGE_SIGNALS.has(next.signal.id);
    if (!nudge && next.openedAt === undefined && next.glowAt !== undefined && now - next.glowAt >= AUTO_OPEN_AFTER_GLOW_MS) {
      next = { ...next, openedAt: now };
    }
    const recentlyActive = now - context.lastActivityAt < ACTIVE_WITHIN_MS && context.visible;
    const aiDue =
      next.openedAt !== undefined &&
      (now - next.openedAt >= AI_AFTER_OPEN_MS || (next.lastStepAt !== undefined && now - next.lastStepAt >= AI_AFTER_LAST_STEP_MS));
    if (!nudge && !next.ai && aiDue && recentlyActive && context.aiAvailable) {
      next = { ...next, ai: { status: 'loading' } };
      requestAi = true;
    }
  }

  return { focus: next, stuck, requestAi };
}
