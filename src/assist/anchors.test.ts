import { describe, expect, it } from 'vitest';
import { raceReadyExample, starterExample, tunedFollowingExample } from '../toolbox/examples';
import { findAnchorLine, parseErrorLine } from './anchors';

const lineOf = (code: string, text: string) => code.split('\n').findIndex((line) => line.includes(text)) + 1;

describe('findAnchorLine', () => {
  const starter = starterExample.code;

  it('finds the steering, motor and follow lines in the starter', () => {
    expect(findAnchorLine(starter, 'steering')).toBe(lineOf(starter, 'const steering = lane.centerOffset'));
    // The last assignment inside autopilot: the bang-bang rule.
    expect(findAnchorLine(starter, 'motor')).toBe(lineOf(starter, '    motor = 0;'));
    expect(findAnchorLine(starter, 'follow')).toBe(lineOf(starter, 'closestVehicleDistance < FOLLOW_DISTANCE'));
    expect(findAnchorLine(starter, 'autopilot')).toBe(lineOf(starter, 'export function autopilot'));
  });

  it('ignores comments that mention motor and steering', () => {
    // The starter's header comment says "motor:" and "steering:" before any code.
    expect(findAnchorLine(starter, 'steering')).toBeGreaterThan(lineOf(starter, 'export function autopilot'));
    const code = 'export function autopilot(input) {\n  /* steering = 1;\n  motor = 1; */\n  // steering = 2\n  return { motor: 0, steering: 0 };\n}';
    expect(findAnchorLine(code, 'steering')).toBe(5);
    expect(findAnchorLine(code, 'motor')).toBe(5);
  });

  it('points at the distance PID when there is no comparison', () => {
    const code = tunedFollowingExample.code;
    expect(findAnchorLine(code, 'follow')).toBe(lineOf(code, 'distancePid.update('));
  });

  it('prefers the steering line inside autopilot in multi-line expressions', () => {
    const code = raceReadyExample.code;
    expect(findAnchorLine(code, 'steering')).toBe(lineOf(code, 'const steering = lanePid.update'));
  });

  it('does not take comparisons for assignments', () => {
    const code = 'export function autopilot(input) {\n  let steering = 0;\n  if (steering === 0) {}\n  return { motor: 1, steering };\n}';
    expect(findAnchorLine(code, 'steering')).toBe(2);
  });

  it('falls back to autopilot, then line 1', () => {
    expect(findAnchorLine('const x = 1;\n\nexport function autopilot(input) {\n  return x;\n}', 'steering')).toBe(3);
    expect(findAnchorLine('nothing here', 'follow')).toBe(1);
  });
});

describe('parseErrorLine', () => {
  it('reads the line of an Autopilot.ts error', () => {
    expect(parseErrorLine("Line 12, column 4: ';' expected.")).toBe(12);
  });

  it('ignores errors without a position or in other files', () => {
    expect(parseErrorLine('Toolbox: Line 3, column 1: oops')).toBeUndefined();
    expect(parseErrorLine('Something broke')).toBeUndefined();
  });
});
