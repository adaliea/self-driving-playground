import { describe, expect, it } from 'vitest';
import { compileUserCode } from '../sandbox/compiler';
import { driverFactoryBody, driverWorkerModule } from '../sandbox/runnerSource';
import { controllerExamples } from '../toolbox/examples';
import { DriverTooSlowError, VALIDATION_RULES, runValidation } from './validation';

// Drivers go through the real compiler and the same runtime wrapper the server and sandbox use.
function loadDriver(source: string): (input: unknown) => unknown {
  const compiled = compileUserCode(source);
  if (!compiled.ok) throw new Error(compiled.errors.join('\n'));
  return new Function(driverFactoryBody(compiled.js))() as (input: unknown) => unknown;
}

const example = (id: string) => controllerExamples.find((candidate) => candidate.id === id)!.code;
// Keeps the default example's steering but overrides its throttle.
const withMotor = (motor: string) =>
  example('pid-lane-default').replace('export function autopilot', 'function steer') +
  `\nexport function autopilot(input: AutopilotInput): AutopilotOutput { return { steering: steer(input).steering, motor: ${motor} }; }`;

const SEED = 11;

describe('pre-race validation', () => {
  it.each(['pid-lane-default', 'adaptive-cruise'])('passes the %s example', async (id) => {
    const report = await runValidation(loadDriver(example(id)), { seed: SEED });
    expect(report.issues).toEqual([]);
    expect(report.passed).toBe(true);
  }, 30_000);

  it.each([
    ['a parked car', withMotor('-1'), 'blocking'],
    ['a crawling car', withMotor('input.ego.speed > 5 ? -0.3 : 0.3'), 'blocking'],
    ['a car that rams traffic ahead', withMotor('1'), 'collisions'],
  ])('rejects %s', async (_, source, check) => {
    const report = await runValidation(loadDriver(source), { seed: SEED });
    expect(report.passed).toBe(false);
    expect(report.issues.map((issue) => issue.check)).toContain(check);
  }, 30_000);

  it('stops early and rejects a driver that always throws', async () => {
    const autopilot = loadDriver(`export function autopilot(input: AutopilotInput): AutopilotOutput { throw new Error('boom'); }`);
    const report = await runValidation(autopilot, { seed: SEED });
    expect(report).toMatchObject({ passed: false, firstError: 'boom', issues: [{ check: 'errors' }] });
  });

  it('rejects a run that misses its deadline', async () => {
    const report = await runValidation(() => ({ motor: 1, steering: 0 }), { seed: SEED, deadline: Date.now() - 1 });
    expect(report).toMatchObject({ passed: false, issues: [{ check: 'timeout' }] });
  });

  describe('step time', () => {
    // A driver that spends `ms` of CPU on every `every`-th call.
    const spiky = (every: number, ms: number) => {
      let calls = 0;
      return () => {
        if (++calls % every === 0) {
          const until = performance.now() + ms;
          while (performance.now() < until);
        }
        return { motor: 0.5, steering: 0 };
      };
    };

    it('rejects a driver that keeps going over the race budget', async () => {
      // 90 steps, a 35 ms step every 6th: 15 slow steps.
      const report = await runValidation(spiky(6, 35), { seed: SEED, simulatedSeconds: 2 });
      expect(report.metrics?.slowSteps).toBe(15);
      expect(report.issues.map((issue) => issue.check)).toContain('speed');
    });

    it(`allows up to ${VALIDATION_RULES.maxSlowSteps} slow steps`, async () => {
      const report = await runValidation(spiky(30, 35), { seed: SEED, simulatedSeconds: 2 });
      expect(report.metrics?.slowSteps).toBe(3);
      expect(report.issues.map((issue) => issue.check)).not.toContain('speed');
    });

    it('stops at once when the driver runs out of CPU time', async () => {
      let calls = 0;
      const report = await runValidation(
        () => {
          if (++calls > 20) throw new DriverTooSlowError('out of CPU');
          return { motor: 0.5, steering: 0 };
        },
        { seed: SEED },
      );
      expect(calls).toBe(21);
      expect(report).toMatchObject({ passed: false, issues: [{ check: 'speed', message: 'out of CPU' }] });
    });
  });

  it('builds a driver worker module with the sandbox helpers', () => {
    const module = driverWorkerModule('exports.autopilot = () => ({ motor: 0, steering: 0 });');
    expect(module).toContain('function analyzeLane');
    expect(module).toContain('export default class Driver');
  });

  it('treats graph(...) as a pass-through and lets drivers declare their own graph', () => {
    const graphed = loadDriver(`export function autopilot(input: AutopilotInput): AutopilotOutput { return { motor: graph('motor', 0.25), steering: 0 }; }`);
    expect(graphed({})).toEqual({ motor: 0.25, steering: 0 });
    const shadowed = loadDriver(`const graph = 3;\nexport function autopilot(input: AutopilotInput): AutopilotOutput { return { motor: graph / 10, steering: 0 }; }`);
    expect(shadowed({})).toEqual({ motor: 0.3, steering: 0 });
  });
});
