import { describe, expect, it } from 'vitest';
import { starterExample, steeringPidCheckpointExample, tunedSteeringExample } from '../toolbox/examples';
import { writtenHints } from './hints';
import { ASSIST_SIGNAL_IDS, type ActiveSignal, type AssistSignalId } from './types';

function signal(id: AssistSignalId, facts: ActiveSignal['facts'] = {}, line = 7): ActiveSignal {
  return { id, key: id, since: 0, line, evidence: 'seen', facts };
}

const allText = (steps: { title: string; markdown: string; snippet?: string }[]) =>
  steps.map((step) => `${step.title}\n${step.markdown}\n${step.snippet ?? ''}`).join('\n');

describe('writtenHints', () => {
  const cases: [AssistSignalId, ActiveSignal['facts']][] = [
    ['compile-error', { error: "';' expected.", errorLine: 4 }],
    ['compile-error', { error: 'Something odd' }],
    ['type-error', { error: "Cannot find name 'leed'.", errorLine: 4 }],
    ['type-error', { error: "Type 'string' is not assignable to type 'number'.", errorLine: 4 }],
    ['runtime-error', { error: "Cannot read properties of undefined (reading 'relativeY')" }],
    ['runtime-error', { error: "Cannot read properties of undefined (reading 'foo')" }],
    ['runtime-error', { error: 'lanePid.updat is not a function' }],
    ['runtime-error', { error: 'Maximum call stack size exceeded' }],
    ['runtime-error', { error: 'boom' }],
    ['not-moving', { averageMotor: 0, maxMotor: 0 }],
    ['crashing', { atFaultCrashes: 3, seconds: 40, minMotor: 0, steerAssist: true }],
    ['lane-weave', { amplitude: 1.2, periodSeconds: 3, steeringSaturated: false }],
    ['leaving-road', { edgeHits: 3, side: 'right', steeringWrongWay: false }],
    ['leaving-road', { edgeHits: 3, side: 'right', steeringWrongWay: true }],
    ...(['blocking', 'collisions', 'errors', 'speed', 'timeout', 'compile', 'unavailable'].map(
      (check) => ['rejected', { check, message: 'Turned down.', streak: 2 }] as [AssistSignalId, ActiveSignal['facts']],
    )),
  ];

  it.each(cases)('gives 2–4 short steps for %s %j', (id, facts) => {
    const steps = writtenHints(signal(id, facts), starterExample.code);
    expect(steps.length).toBeGreaterThanOrEqual(2);
    expect(steps.length).toBeLessThanOrEqual(4);
    for (const step of steps) {
      expect(step.title.length).toBeGreaterThan(0);
      // Each step stays short enough to read at a glance (math and code don't count much).
      const words = step.markdown.replace(/\$\$[\s\S]*?\$\$|```[\s\S]*?```/g, '').split(/\s+/).filter(Boolean).length;
      expect(words).toBeLessThanOrEqual(95);
      // Markdown subset only: no HTML, headings or tables.
      expect(step.markdown).not.toMatch(/<[a-z]|^#|^\|/m);
      // Missing facts must not leak into the text (a bare undefined or NaN, outside `code`).
      expect(step.markdown).not.toMatch(/(?<!`)\b(?:undefined|NaN)\b(?!`)|\[object/);
      expect(step.markdown).not.toMatch(/\?(?:\.\d|\b) m/);
    }
  });

  it('covers every signal', () => {
    const covered = new Set(cases.map(([id]) => id));
    expect([...ASSIST_SIGNAL_IDS].filter((id) => !covered.has(id))).toEqual([]);
  });

  it('points at the anchor line', () => {
    const text = allText(writtenHints(signal('not-moving', { averageMotor: 0, maxMotor: 0 }, 31), starterExample.code));
    expect(text).toMatch(/line 31/);
  });

  it('suggests a near-miss name for a typo', () => {
    const text = allText(writtenHints(signal('type-error', { error: "Cannot find name 'laen'." }), starterExample.code));
    expect(text).toMatch(/Did you mean `lane`\?/);
  });

  it('explains a locked toolbox helper', () => {
    const text = allText(writtenHints(signal('runtime-error', { error: 'steeringFeedforward is not defined' }), starterExample.code));
    expect(text).toMatch(/Steering Feedforward/);
    expect(text).toMatch(/unlocked/);
  });

  it('explains an always-coasting follow distance', () => {
    const code = starterExample.code.replace('FOLLOW_DISTANCE = 30', 'FOLLOW_DISTANCE = 150');
    const text = allText(writtenHints(signal('not-moving', { averageMotor: 0, maxMotor: 0 }), code));
    expect(text).toMatch(/150 m/);
  });

  it('suggests adding D to a lane PID without one', () => {
    const code = steeringPidCheckpointExample.code.replace(
      '  const steering = lane.centerOffset * 0.3;',
      '  const steering = lanePid.update(lane.centerOffset, input.dt);',
    ).replace('export function autopilot', 'const lanePid = createPidController({ kp: 0.3, ki: 0, kd: 0, outputMin: -1, outputMax: 1 });\nexport function autopilot');
    const text = allText(writtenHints(signal('lane-weave', { amplitude: 1 }), code));
    expect(text).toMatch(/no D yet/);
  });

  it('suggests a steering PID for a fixed multiplier, and tuning for a tuned one', () => {
    expect(allText(writtenHints(signal('lane-weave', { amplitude: 1 }), starterExample.code))).toMatch(/PID Controller Object/);
    expect(allText(writtenHints(signal('lane-weave', { amplitude: 1 }), tunedSteeringExample.code))).toMatch(/Bounces back and forth/);
  });

  it('explains the steering sign when the car steers away from the center', () => {
    const text = allText(writtenHints(signal('leaving-road', { steeringWrongWay: true, side: 'left' }), starterExample.code));
    expect(text).toMatch(/same sign/);
  });

  it('suggests a brake for a bang-bang car that only coasts', () => {
    const steps = writtenHints(signal('crashing', { atFaultCrashes: 3, minMotor: 0, steerAssist: true }), starterExample.code);
    expect(steps.some((step) => step.snippet?.includes('motor = -1'))).toBe(true);
  });
});
