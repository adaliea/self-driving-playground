/**
 * Presenter load test: N copies of a driver race on this machine with the real RaceEngine, the
 * presenter's tick loop and its CartoonRenderer, and the page reports whether the race keeps up.
 *
 * Open /bench/race.html?players=20 on the dev server. Options: players, seconds (measured, after a
 * 3 s warm-up), driver (example id), busy (extra ms of CPU per driver run).
 * Results land in `window.benchResult`.
 */
import { CartoonRenderer, raceCameraTarget, type CartoonPlayerLabel } from '../src/rendering';
import { RaceEngine } from '../src/multiplayer/RaceEngine';
import { RACE_SCORING } from '../src/multiplayer/scoring';
import { checkpointExamples, controllerExamples } from '../src/toolbox/examples';

const params = new URLSearchParams(location.search);
const players = Number(params.get('players') ?? 10);
const measureSeconds = Number(params.get('seconds') ?? 15);
const driverId = params.get('driver') ?? 'checkpoint-race-ready';
const busyMs = Number(params.get('busy') ?? 0);
const render = params.get('render') !== '0';
const WARMUP_SECONDS = 3;

const status = document.getElementById('status')!;
const show = (text: string) => (status.textContent = text);

const example = [...checkpointExamples, ...controllerExamples].find((candidate) => candidate.id === driverId);
if (!example) throw new Error(`Unknown driver ${driverId}`);
const source =
  busyMs > 0
    ? `${example.code.replace('export function autopilot', 'function realAutopilot')}
export function autopilot(input: AutopilotInput): AutopilotOutput {
  const until = performance.now() + ${busyMs};
  while (performance.now() < until) {}
  return realAutopilot(input);
}`
    : example.code;

const engine = new RaceEngine({ onDriverStatus: () => undefined, onRoundState: () => undefined, onLeaderboard: () => undefined });
engine.config = { ...engine.config, roundSeconds: 10_000, autoAdvance: false };

async function main() {
  show(`compiling ${players} drivers`);
  for (let index = 0; index < players; index += 1) {
    const id = `p${index}`;
    engine.upsertPlayer({ id, name: `Player ${index + 1}`, connected: true } as never);
    await engine.submit(id, 1, source);
  }
  if (engine.readyDriverCount !== players) throw new Error(`Only ${engine.readyDriverCount} of ${players} drivers compiled`);
  show(`loading ${players} runners`);
  await engine.startRound();
  if (engine.racerIds.length !== players) throw new Error(`Only ${engine.racerIds.length} of ${players} runners loaded`);

  // Long main-thread tasks, as the presenter page would feel them.
  let longTaskMs = 0;
  let longTasks = 0;
  let measuring = false;
  new PerformanceObserver((list) => {
    if (!measuring) return;
    for (const entry of list.getEntries()) {
      longTasks += 1;
      longTaskMs += entry.duration;
    }
  }).observe({ type: 'longtask', buffered: false });

  // The presenter's simulation loop (HostView).
  let running = true;
  void (async () => {
    let previous = performance.now();
    while (running) {
      const now = performance.now();
      await engine.tick((now - previous) / 1000);
      previous = now;
      await new Promise((resolve) => window.setTimeout(resolve, 4));
    }
  })();

  // The presenter's render loop (HostView), minus the overlay UI.
  const canvas = document.getElementById('canvas') as HTMLCanvasElement;
  const renderer = new CartoonRenderer(canvas);
  renderer.resize();
  const camera = { centerS: 0, scale: 9 };
  let renderedFrames = 0;
  let skipped = 0;
  let previousFrame = performance.now();
  const frameGaps: number[] = [];
  const loop = (now: number) => {
    if (!running) return;
    const elapsed = Math.max(0, (now - previousFrame) / 1000);
    if (measuring) frameGaps.push(now - previousFrame);
    previousFrame = now;
    const poses = engine.renderFrames(elapsed);
    if (engine.backlogSeconds > 0.08 && skipped < 2) {
      skipped += 1;
      requestAnimationFrame(loop);
      return;
    }
    skipped = 0;
    if (!render) {
      requestAnimationFrame(loop);
      return;
    }
    const states = engine.playerStates().filter((state) => !state.retired).map((state) => ({ ...state, s: poses?.get(state.id)?.s ?? state.s }));
    if (states.length > 0) {
      const visibleWidth = Math.max(320, renderer.viewportWidth - 380);
      const target = raceCameraTarget(states.map((state) => state.s), { viewportWidth: visibleWidth, minScale: 6.5, maxScale: 13, packWindowMeters: 120 })!;
      const blend = Math.min(1, elapsed * 2.5);
      camera.centerS += (target.centerS - camera.centerS) * blend;
      camera.scale += (target.scale - camera.scale) * blend;
      const centerX = visibleWidth / 2;
      const half = Math.max(centerX, renderer.viewportWidth - centerX) / camera.scale + 30;
      const snapshot = engine.snapshot({ centerS: camera.centerS, behindMeters: half, aheadMeters: half, poses });
      if (snapshot) {
        const standings = engine.liveStandings();
        const labels = new Map<string, CartoonPlayerLabel>(
          standings.map((standing, index) => [standing.playerId, { name: standing.name, color: standing.color, place: index + 1, stalled: standing.stalled }]),
        );
        renderer.render({ snapshot, scale: camera.scale, players: labels, atFaultPenalty: RACE_SCORING.atFaultPenalty, time: now / 1000, centerX });
        if (measuring) renderedFrames += 1;
      }
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);

  const simTime = () => 10_000 - engine.timeRemaining;
  show(`warming up ${players} drivers`);
  await new Promise((resolve) => setTimeout(resolve, WARMUP_SECONDS * 1000));

  const racers = (engine as unknown as { racers: { timeouts: number; benched: boolean }[] }).racers;
  const startWall = performance.now();
  const startSim = simTime();
  let timeoutSteps = 0;
  const backlogs: number[] = [];
  measuring = true;
  const sampler = window.setInterval(() => {
    backlogs.push(engine.backlogSeconds);
    timeoutSteps += racers.filter((racer) => racer.timeouts > 0).length;
  }, 100);
  await new Promise((resolve) => setTimeout(resolve, measureSeconds * 1000));
  measuring = false;
  window.clearInterval(sampler);

  const wallSeconds = (performance.now() - startWall) / 1000;
  const simSeconds = simTime() - startSim;
  frameGaps.sort((a, b) => a - b);
  const result = {
    players,
    driver: driverId,
    busyMs,
    render,
    realtime: Number((simSeconds / wallSeconds).toFixed(3)),
    stepsPerSecond: Number((simSeconds / wallSeconds * 45).toFixed(1)),
    renderedFps: Number((renderedFrames / wallSeconds).toFixed(1)),
    frameGapP95Ms: Number((frameGaps[Math.floor(frameGaps.length * 0.95)] ?? 0).toFixed(1)),
    maxBacklogMs: Math.round(Math.max(0, ...backlogs) * 1000),
    longTasks,
    longTaskMsPerSecond: Math.round(longTaskMs / wallSeconds),
    benched: racers.filter((racer) => racer.benched).length,
    timeoutSamples: timeoutSteps,
  };
  running = false;
  engine.dispose();
  (window as unknown as { benchResult: unknown }).benchResult = result;
  show(JSON.stringify(result, null, 1));
}

main().catch((error) => {
  (window as unknown as { benchResult: unknown }).benchResult = { error: String(error) };
  show(String(error));
});
