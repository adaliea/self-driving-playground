import { describe, expect, it } from 'vitest';
import {
  AI_AFTER_LAST_STEP_MS,
  AI_AFTER_OPEN_MS,
  AUTO_OPEN_AFTER_GLOW_MS,
  GLOW_AFTER_MS,
  RESOLVED_DISPLAY_MS,
  TICK_MS,
  advanceFocus,
  snoozeKey,
  type Focus,
  type TickContext,
} from './focus';
import type { ActiveSignal, AssistSignalId } from './types';

const signal = (id: AssistSignalId, since: number, key: string = id): ActiveSignal => ({
  id,
  key,
  since,
  line: 12,
  evidence: `${id} evidence`,
  facts: {},
});

const steps = [
  { title: 'Nudge', markdown: 'a' },
  { title: 'Concept', markdown: 'b' },
];

function context(now: number, signals: ActiveSignal[], overrides: Partial<TickContext> = {}): TickContext {
  return {
    now,
    signals,
    quiet: [],
    snoozed: new Map(),
    running: true,
    lastEditAt: 0,
    lastActivityAt: now,
    visible: true,
    aiAvailable: true,
    hintsFor: () => steps,
    ...overrides,
  };
}

/** Runs the state machine once a second from `from` to `to`, with the signals `signalsAt` gives for each moment. */
function run(focus: Focus | undefined, from: number, to: number, signalsAt: (now: number) => ActiveSignal[], overrides: Partial<TickContext> = {}) {
  let requests = 0;
  for (let now = from; now <= to; now += TICK_MS) {
    const result = advanceFocus(focus, context(now, signalsAt(now), overrides));
    focus = result.focus;
    if (result.requestAi) requests += 1;
  }
  return { focus, requests };
}

describe('advanceFocus', () => {
  it('glows only after a problem has lasted a while, then opens the card by itself', () => {
    const weave = signal('lane-weave', 0);
    expect(advanceFocus(undefined, context(GLOW_AFTER_MS['lane-weave'] - 1000, [weave])).focus).toBeUndefined();
    const glow = advanceFocus(undefined, context(GLOW_AFTER_MS['lane-weave'], [weave]));
    expect(glow.focus?.glowAt).toBe(GLOW_AFTER_MS['lane-weave']);
    expect(glow.focus?.openedAt).toBeUndefined();
    expect(glow.stuck).toEqual(['lane-weave']);

    const later = run(glow.focus, GLOW_AFTER_MS['lane-weave'] + 1000, GLOW_AFTER_MS['lane-weave'] + AUTO_OPEN_AFTER_GLOW_MS, () => [weave]);
    expect(later.focus?.openedAt).toBe(GLOW_AFTER_MS['lane-weave'] + AUTO_OPEN_AFTER_GLOW_MS);
  });

  it('keeps the card open when a related problem replaces the first one', () => {
    const opened: Focus = { signal: signal('leaving-road', 0), steps, step: 1, glowAt: 10_000, openedAt: 12_000 };
    // The car still swings, but now counts as weaving rather than hitting the edge.
    const { focus } = run(opened, 13_000, 60_000, (now) => [signal('lane-weave', now)]);
    expect(focus?.resolvedAt).toBeUndefined();
    expect(focus?.signal.id).toBe('leaving-road');
    expect(focus?.step).toBe(1);
  });

  it('does not call a driving problem fixed while the code is being edited or the car is paused', () => {
    const opened: Focus = { signal: signal('lane-weave', 0), steps, step: 0, glowAt: 10_000, openedAt: 12_000 };
    // The detectors go quiet right after every edit while they wait for fresh driving.
    const editing = run(opened, 13_000, 60_000, () => [], { lastEditAt: 0, running: false });
    expect(editing.focus?.resolvedAt).toBeUndefined();
    const typing = run(opened, 13_000, 60_000, () => [], { lastEditAt: 60_000 });
    expect(typing.focus?.resolvedAt).toBeUndefined();
  });

  it('calls a driving problem fixed after 20 s of driving without it, and closes the card shortly after', () => {
    const opened: Focus = { signal: signal('lane-weave', 0), steps, step: 0, glowAt: 10_000, openedAt: 12_000 };
    const almost = run(opened, 13_000, 31_000, () => []);
    expect(almost.focus?.resolvedAt).toBeUndefined();
    const fixed = run(almost.focus, 32_000, 32_000, () => []);
    expect(fixed.focus?.resolvedAt).toBe(32_000);
    expect(run(fixed.focus, 33_000, 32_000 + RESOLVED_DISPLAY_MS, () => []).focus).toBeUndefined();
  });

  it('lets a glow fade without celebrating when nobody opened the card', () => {
    const glowing: Focus = { signal: signal('compile-error', 0), steps, step: 0, glowAt: 40_000 };
    expect(run(glowing, 41_000, 50_000, () => []).focus).toBeUndefined();
  });

  it('asks Claude once, after the card has been open a while or after the last written step', () => {
    const weave = signal('lane-weave', 0);
    const opened: Focus = { signal: weave, steps, step: 0, glowAt: 10_000, openedAt: 20_000 };
    const waiting = run(opened, 21_000, 20_000 + AI_AFTER_OPEN_MS - 1000, () => [weave]);
    expect(waiting.requests).toBe(0);
    const asked = run(waiting.focus, 20_000 + AI_AFTER_OPEN_MS, 20_000 + AI_AFTER_OPEN_MS + 30_000, () => [weave]);
    expect(asked.requests).toBe(1);
    expect(asked.focus?.ai).toEqual({ status: 'loading' });

    const reachedEnd: Focus = { ...opened, step: 1, lastStepAt: 22_000 };
    expect(run(reachedEnd, 23_000, 22_000 + AI_AFTER_LAST_STEP_MS, () => [weave]).requests).toBe(1);
  });

  it('never asks Claude for an idle or hidden tab, or when the room has no Claude hints', () => {
    const weave = signal('lane-weave', 0);
    const opened: Focus = { signal: weave, steps, step: 1, glowAt: 10_000, openedAt: 20_000, lastStepAt: 20_000 };
    const span: [number, number] = [21_000, 120_000];
    expect(run(opened, ...span, () => [weave], { lastActivityAt: -1_000_000 }).requests).toBe(0);
    expect(run(opened, ...span, () => [weave], { visible: false }).requests).toBe(0);
    expect(run(opened, ...span, () => [weave], { aiAvailable: false }).requests).toBe(0);
  });

  it('skips snoozed and quiet problems, but still offers others', () => {
    const now = 100_000;
    const signals = [signal('crashing', 0), signal('lane-weave', 0)];
    const snoozed = advanceFocus(undefined, context(now, signals, { snoozed: new Map([['crashing', now + 1000]]) }));
    expect(snoozed.focus?.signal.id).toBe('lane-weave');
    const quiet = advanceFocus(undefined, context(now, signals, { quiet: ['crashing'] }));
    expect(quiet.focus?.signal.id).toBe('lane-weave');
    expect(quiet.stuck).toEqual(['lane-weave']);
  });

  it('keeps the card on its line while the evidence refreshes', () => {
    const opened: Focus = { signal: { ...signal('lane-weave', 0), line: 30 }, steps, step: 0, openedAt: 1 };
    const moved = { ...signal('lane-weave', 0), line: 11, evidence: 'newer' };
    const { focus } = advanceFocus(opened, context(5_000, [moved]));
    expect(focus?.signal.line).toBe(30);
    expect(focus?.signal.evidence).toBe('newer');
  });

  describe('the talk’s next step', () => {
    const nudge = signal('next-step', 0, 'checkpoint-pid:distance-pid');
    const glowAt = GLOW_AFTER_MS['next-step'];

    it('glows after a few minutes but never opens by itself or asks Claude', () => {
      const glow = advanceFocus(undefined, context(glowAt, [nudge]));
      expect(glow.focus?.signal.id).toBe('next-step');
      const { focus, requests } = run(glow.focus, glowAt + 1000, glowAt + 10 * 60_000, () => [nudge]);
      expect(focus?.openedAt).toBeUndefined();
      expect(requests).toBe(0);
      const opened = run({ ...focus!, openedAt: glowAt + 1000, step: 1, lastStepAt: glowAt + 1000 }, glowAt + 2000, glowAt + 5 * 60_000, () => [nudge]);
      expect(opened.requests).toBe(0);
    });

    it('gives way to a real problem unless the card is open', () => {
      const crash = signal('crashing', 0);
      const now = glowAt + 60_000;
      const glowing: Focus = { signal: nudge, steps, step: 0, glowAt };
      expect(advanceFocus(glowing, context(now, [crash, nudge])).focus?.signal.id).toBe('crashing');
      const reading: Focus = { ...glowing, openedAt: glowAt + 1000 };
      expect(advanceFocus(reading, context(now, [crash, nudge])).focus?.signal.id).toBe('next-step');
    });

    it('celebrates once the step is taken, and treats the next step as a new nudge', () => {
      const reading: Focus = { signal: nudge, steps, step: 0, glowAt, openedAt: glowAt + 1000 };
      const nextOne = signal('next-step', glowAt + 5000, 'checkpoint-race-ready:steering-pid');
      const { focus } = run(reading, glowAt + 5000, glowAt + 8000, () => [nextOne]);
      expect(focus?.signal.key).toBe('checkpoint-pid:distance-pid');
      expect(focus?.resolvedAt).toBeDefined();
    });

    it('snoozes one step at one checkpoint, not every nudge', () => {
      const snoozed = new Map([[snoozeKey(nudge), Infinity]]);
      expect(advanceFocus(undefined, context(glowAt, [nudge], { snoozed })).focus).toBeUndefined();
      const another = signal('next-step', 0, 'checkpoint-race-ready:steering-pid');
      expect(advanceFocus(undefined, context(glowAt, [another], { snoozed })).focus?.signal.key).toBe('checkpoint-race-ready:steering-pid');
    });
  });
});
