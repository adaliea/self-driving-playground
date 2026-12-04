import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { CARTOON_FONT, CartoonRenderer, raceCameraTarget, type CartoonPlayerLabel } from '../rendering';
import { RoomConnection, createRoom, readStoredJson, roomSocketUrl, writeStoredJson, type ConnectionStatus } from './connection';
import { HOST_SESSION_KEY, saveHostSession, useHostSessionChanges } from './hostRoom';
import { toolboxSnippets } from '../toolbox/snippets';
import {
  DEFAULT_PRESENTATION,
  type CreateRoomResponse,
  type HostToServerMessage,
  type LeaderboardEntry,
  type PresentationState,
  type RoundPhase,
  type ServerToHostMessage,
} from './protocol';
import { ASSIST_SIGNAL_LABELS, type AssistAdminState, type AssistSignalId } from '../assist/types';
import { RaceEngine, type DriverView, type LiveStanding, type RaceConfig } from './RaceEngine';
import { RACE_SCORING } from './scoring';

const UI_REFRESH_MS = 250;
const PACK_WINDOW_METERS = 120;
/** Width reserved on the right for the standings column. */
const SIDEBAR_PX = 380;
const MIN_SCALE = 6.5;
const MAX_SCALE = 13;
const BACKLOG_FRAME_SKIP_SECONDS = 0.08;
const MAX_SKIPPED_FRAMES = 2;

const ink = '#1d1b2e';
const panel = 'rounded-2xl border-[3px] border-[#1d1b2e] bg-white shadow-[4px_4px_0_#1d1b2e]';
// The presenter view is light; the rest of the app sets a dark color scheme on :root.
const fontStyle: CSSProperties = { fontFamily: CARTOON_FONT, colorScheme: 'light' };

interface HostUiState {
  phase: RoundPhase;
  round: number;
  paused: boolean;
  timeRemaining: number;
  drivers: DriverView[];
  standings: LiveStanding[];
  leaderboard: LeaderboardEntry[];
  lastResults: { playerId: string; name: string; color: string; points: number; distance: number; atFault: number; collisions: number; edgeHits: number }[];
  progress: { playerId: string; name: string; color: string; distance: number }[];
}

const initialUi: HostUiState = {
  phase: 'lobby',
  round: 0,
  paused: false,
  timeRemaining: 0,
  drivers: [],
  standings: [],
  leaderboard: [],
  lastResults: [],
  progress: [],
};

export function HostView() {
  const [session, setSession] = useState<CreateRoomResponse | undefined>(() => readStoredJson(HOST_SESSION_KEY));
  const [connection, setConnection] = useState<ConnectionStatus>('connecting');
  const [error, setError] = useState<string>();
  const [ui, setUi] = useState<HostUiState>(initialUi);
  const [config, setConfig] = useState<RaceConfig>();
  const [controlsOpen, setControlsOpen] = useState(false);
  const [presentation, setPresentation] = useState<PresentationState>(DEFAULT_PRESENTATION);
  const [assist, setAssist] = useState<AssistAdminState>();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<RaceEngine>();
  const connectionRef = useRef<RoomConnection<ServerToHostMessage, HostToServerMessage>>();

  const startNewRoom = useCallback(async () => {
    setError(undefined);
    try {
      saveHostSession(await createRoom());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }, []);

  const switchRoom = useCallback((next: CreateRoomResponse) => {
    setSession((current) => (current?.roomCode === next.roomCode ? current : next));
  }, []);
  useHostSessionChanges(switchRoom);

  const autoCreateTried = useRef(false);
  useEffect(() => {
    // Guarded so React StrictMode's double effect run does not create two rooms.
    if (session || autoCreateTried.current) return;
    autoCreateTried.current = true;
    void startNewRoom();
  }, [session, startNewRoom]);

  useEffect(() => {
    if (!session) return undefined;
    let restored = false;
    const send = (message: HostToServerMessage) => connectionRef.current?.send(message);
    const engine = new RaceEngine({
      onDriverStatus: (update) => send({ type: 'driver-status', ...update }),
      onRoundState: (state) => send({ type: 'round-state', state }),
      onLeaderboard: (entries) => send({ type: 'leaderboard', entries }),
    });
    engineRef.current = engine;
    setConfig({ ...engine.config });

    const handleMessage = (message: ServerToHostMessage) => {
      switch (message.type) {
        case 'room':
          setPresentation(message.presentation ?? DEFAULT_PRESENTATION);
          for (const player of message.players) engine.upsertPlayer(player);
          if (!restored) {
            restored = true;
            engine.restore(message.round, message.leaderboard);
            engine.enterLobby();
          } else {
            engine.resync();
          }
          break;
        case 'player':
          engine.upsertPlayer(message.player);
          break;
        case 'presentation':
          setPresentation(message.state);
          break;
        case 'assist-admin':
          setAssist(message.state);
          break;
        case 'submission':
          void engine.submit(message.playerId, message.version, message.source);
          break;
        case 'error':
          setError(message.message);
          break;
      }
    };
    const roomConnection = new RoomConnection<ServerToHostMessage, HostToServerMessage>(
      roomSocketUrl(session.roomCode, { role: 'host', token: session.hostToken }),
      handleMessage,
      setConnection,
    );
    connectionRef.current = roomConnection;

    return () => {
      // Leaving the race view (e.g. the deck's race slide) ends the race for everyone, not just here.
      // A round in progress is scored first so it still counts on the leaderboard.
      if (engine.phase === 'racing') engine.endRound();
      if (engine.phase !== 'lobby') engine.enterLobby();
      roomConnection.close();
      engine.dispose();
      connectionRef.current = undefined;
      engineRef.current = undefined;
    };
  }, [session]);

  // Simulation loop, separate from rendering so slow frames do not slow the race clock.
  useEffect(() => {
    let disposed = false;
    let previous = performance.now();
    const loop = async () => {
      while (!disposed) {
        const now = performance.now();
        const elapsed = (now - previous) / 1000;
        previous = now;
        await engineRef.current?.tick(elapsed);
        await new Promise((resolve) => window.setTimeout(resolve, 4));
      }
    };
    void loop();
    return () => {
      disposed = true;
    };
  }, []);

  // Render loop.
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const renderer = new CartoonRenderer(canvas);
    const observer = new ResizeObserver(() => renderer.resize());
    observer.observe(canvas);
    const camera = { centerS: 0, scale: 9, round: -1 };
    let previous = performance.now();
    let frame = 0;
    let skipped = 0;

    const loop = (now: number) => {
      const elapsed = Math.max(0, (now - previous) / 1000);
      previous = now;
      const engine = engineRef.current;
      // Advance the interpolation clock every frame, including skipped ones, so it keeps real time.
      const poses = engine?.renderFrames(elapsed);
      // When drivers are falling behind real time, drop frames to free the main thread for them.
      if (engine && engine.backlogSeconds > BACKLOG_FRAME_SKIP_SECONDS && skipped < MAX_SKIPPED_FRAMES) {
        skipped += 1;
        frame = requestAnimationFrame(loop);
        return;
      }
      skipped = 0;
      const allStates = engine?.playerStates() ?? [];
      // Benched cars leave the road, so the camera follows whoever is still racing.
      const onRoad = allStates.filter((state) => !state.retired);
      const states = (onRoad.length > 0 ? onRoad : allStates).map((state) => ({ ...state, s: poses?.get(state.id)?.s ?? state.s }));
      if (!engine || states.length === 0) {
        renderer.renderIdle(now / 1000);
      } else {
        const visibleWidth = Math.max(320, renderer.viewportWidth - SIDEBAR_PX);
        const target = raceCameraTarget(
          states.map((state) => state.s),
          { viewportWidth: visibleWidth, minScale: MIN_SCALE, maxScale: MAX_SCALE, packWindowMeters: PACK_WINDOW_METERS },
        )!;
        const snap = camera.round !== engine.round;
        const blend = snap ? 1 : Math.min(1, elapsed * 2.5);
        camera.round = engine.round;
        camera.centerS += (target.centerS - camera.centerS) * blend;
        camera.scale += (target.scale - camera.scale) * blend;
        const centerX = visibleWidth / 2;
        const half = Math.max(centerX, renderer.viewportWidth - centerX) / camera.scale + 30;
        const snapshot = engine.snapshot({ centerS: camera.centerS, behindMeters: half, aheadMeters: half, poses });
        if (snapshot) {
          const standings = engine.liveStandings();
          const players = new Map<string, CartoonPlayerLabel>(
            standings.map((standing, index) => [
              standing.playerId,
              { name: standing.name, color: standing.color, place: index + 1, stalled: standing.stalled },
            ]),
          );
          renderer.render({
            snapshot,
            scale: camera.scale,
            players,
            atFaultPenalty: RACE_SCORING.atFaultPenalty,
            time: now / 1000,
            centerX,
          });
        }
      }
      frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, []);

  // Low-frequency UI refresh for overlays.
  useEffect(() => {
    const timer = window.setInterval(() => {
      const engine = engineRef.current;
      if (!engine) return;
      const standings = engine.liveStandings();
      setUi({
        phase: engine.phase,
        round: engine.round,
        paused: engine.paused,
        timeRemaining: engine.timeRemaining,
        drivers: engine.driverViews(),
        standings,
        leaderboard: engine.leaderboard,
        lastResults: [...engine.lastResults.entries()]
          .map(([playerId, result]) => ({
            playerId,
            name: engine.playerName(playerId) ?? 'Driver',
            color: engine.playerColor(playerId),
            points: result.points,
            distance: result.distance,
            atFault: result.atFaultCollisions,
            collisions: result.collisions,
            edgeHits: result.edgeHits,
          }))
          .sort((a, b) => b.points - a.points),
        progress: standings.map(({ playerId, name, color, distance }) => ({ playerId, name, color, distance })),
      });
    }, UI_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, []);

  const updatePresentation = (next: PresentationState) => {
    setPresentation(next);
    connectionRef.current?.send({ type: 'presentation', state: next });
  };

  const updateConfig = (patch: Partial<RaceConfig>) => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.config = { ...engine.config, ...patch };
    setConfig({ ...engine.config });
  };

  const joinUrl = session ? `${window.location.origin}/play/${session.roomCode}` : '';
  const joinHost = window.location.host;
  const readyCount = ui.drivers.filter((driver) => driver.readyVersion !== undefined).length;

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-[#7fd35a] text-[#1d1b2e]" style={fontStyle}>
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" />

      {/* Room code badge */}
      <div className={`absolute left-4 top-4 px-4 py-2 ${panel}`}>
        <div className="text-xs font-black uppercase tracking-widest opacity-60">Join at {joinHost}</div>
        <div className="text-4xl font-black tracking-[0.2em]">{session?.roomCode ?? '·····'}</div>
        {connection !== 'open' ? <div className="text-xs font-bold text-[#ef233c]">{connection}…</div> : null}
      </div>

      {/* Round timer */}
      {ui.phase !== 'lobby' ? (
        <div className={`absolute left-1/2 top-4 -translate-x-1/2 px-6 py-2 text-center ${panel}`}>
          <div className="text-xs font-black uppercase tracking-widest opacity-60">
            {ui.phase === 'racing' ? `Round ${ui.round}` : `Next round in`}
            {ui.paused ? ' · paused' : ''}
          </div>
          <div className="text-4xl font-black tabular-nums">{formatClock(ui.timeRemaining)}</div>
        </div>
      ) : null}

      {/* Standings */}
      <div className="absolute bottom-24 right-4 top-4 flex w-[22rem] flex-col gap-3">
        {ui.phase === 'racing' ? (
          <Panel title={`Round ${ui.round} · live`}>
            {ui.standings.map((standing, index) => (
              <Row
                key={standing.playerId}
                place={index + 1}
                color={standing.color}
                name={standing.name}
                detail={`${Math.round(standing.distance)} m${standing.atFaultCollisions ? ` · 💥${standing.atFaultCollisions}` : ''}${standing.edgeHits ? ` · 🚧${standing.edgeHits}` : ''}${standing.benched ? ' · benched' : ''}`}
                value={standing.points}
              />
            ))}
          </Panel>
        ) : null}
        <Panel title="Leaderboard">
          {ui.leaderboard.length === 0 ? (
            <div className="px-3 py-2 text-sm font-bold opacity-60">No rounds finished yet.</div>
          ) : (
            ui.leaderboard.slice(0, ui.phase === 'racing' ? 6 : 14).map((entry, index) => (
              <Row
                key={entry.playerId}
                place={index + 1}
                color={engineRef.current?.playerColor(entry.playerId) ?? '#ccc'}
                name={entry.name}
                detail={`best ${entry.bestRoundPoints} · ${entry.roundsRaced} rd${entry.totalAtFault ? ` · 💥${entry.totalAtFault}` : ''}`}
                value={entry.totalPoints}
              />
            ))
          )}
        </Panel>
        <div className={`px-3 py-2 text-xs font-bold ${panel}`}>
          Score = meters driven − {RACE_SCORING.atFaultPenalty} per crash you cause − {RACE_SCORING.involvedPenalty} per crash
          you're in − {RACE_SCORING.edgeHitPenalty} per road-edge hit. Causing a crash also stalls your car for{' '}
          {RACE_SCORING.atFaultStallSeconds}s.
        </div>
      </div>

      {/* Progress strip */}
      {ui.phase === 'racing' && ui.progress.length > 0 ? <ProgressStrip progress={ui.progress} /> : null}

      {/* Lobby */}
      {ui.phase === 'lobby' ? (
        <div className="absolute inset-0 flex items-center justify-center pr-[23rem]">
          <div className={`w-[min(60rem,100%)] p-10 text-center ${panel}`}>
            <div className="text-4xl font-black">Join the race! 🏁</div>
            <div className="mt-3 text-2xl font-bold opacity-70">Open</div>
            <div className="break-all text-4xl font-black text-[#3d8bff]">{joinUrl || '…'}</div>
            <div className="mt-3 text-2xl font-bold opacity-70">or enter code</div>
            <div className="text-9xl font-black tracking-[0.25em]">{session?.roomCode ?? '·····'}</div>
            <div className="mt-6 flex flex-wrap justify-center gap-2">
              {ui.drivers.length === 0 ? <span className="text-2xl font-bold opacity-60">Waiting for drivers…</span> : null}
              {ui.drivers.map((driver) => (
                <DriverChip key={driver.playerId} driver={driver} />
              ))}
            </div>
            <button
              type="button"
              disabled={readyCount === 0}
              onClick={() => void engineRef.current?.startRound()}
              className="mt-8 rounded-2xl border-[3px] border-[#1d1b2e] bg-[#ffd23f] px-10 py-4 text-3xl font-black shadow-[4px_4px_0_#1d1b2e] active:translate-y-0.5 disabled:opacity-40"
            >
              {readyCount === 0 ? 'Waiting for submitted drivers' : `Start race with ${readyCount} driver${readyCount === 1 ? '' : 's'}`}
            </button>
          </div>
        </div>
      ) : null}

      {/* Intermission results */}
      {ui.phase === 'intermission' ? (
        <div className="absolute inset-0 flex items-center justify-center bg-[#1d1b2e]/30 pr-[23rem]">
          <div className={`w-[min(44rem,90vw)] p-6 ${panel}`}>
            <div className="text-center text-3xl font-black">Round {ui.round} results</div>
            <div className="mt-4 grid grid-cols-3 items-end gap-3">
              {[1, 0, 2].map((index) => {
                const result = ui.lastResults[index];
                if (!result) return <div key={index} />;
                const heights = ['h-40', 'h-28', 'h-20'];
                return (
                  <div key={result.playerId} className="text-center">
                    <div className="truncate text-lg font-black">{result.name}</div>
                    <div className="text-sm font-bold">{result.points} pts</div>
                    <div
                      className={`${heights[index]} mt-1 flex items-start justify-center rounded-t-xl border-[3px] border-[#1d1b2e] pt-2 text-4xl font-black`}
                      style={{ background: result.color }}
                    >
                      {index + 1}
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="mt-4 max-h-56 overflow-auto">
              {ui.lastResults.slice(3).map((result, index) => (
                <Row
                  key={result.playerId}
                  place={index + 4}
                  color={result.color}
                  name={result.name}
                  detail={`${result.distance} m${result.atFault ? ` · 💥${result.atFault} at fault` : ''}${result.edgeHits ? ` · 🚧${result.edgeHits} edge` : ''}`}
                  value={result.points}
                />
              ))}
            </div>
            <div className="mt-4 text-center text-lg font-bold">
              Submit new code now. It races in {Math.ceil(ui.timeRemaining)}s!
            </div>
          </div>
        </div>
      ) : null}

      {connection === 'unreachable' ? (
        <div className="absolute inset-0 z-10 flex items-center justify-center bg-[#1d1b2e]/40">
          <div className={`max-w-md p-6 text-center ${panel}`}>
            <div className="text-2xl font-black">Can't reach room {session?.roomCode}</div>
            <div className="mt-2 font-bold opacity-70">It may have expired after a day without activity.</div>
            <button
              type="button"
              onClick={() => void startNewRoom()}
              className="mt-4 rounded-2xl border-[3px] border-[#1d1b2e] bg-[#ffd23f] px-6 py-2 text-xl font-black shadow-[4px_4px_0_#1d1b2e]"
            >
              Create a new room
            </button>
            {error ? <div className="mt-2 text-sm text-[#ef233c]">{error}</div> : null}
          </div>
        </div>
      ) : null}

      {/* Host controls */}
      <div className="absolute bottom-4 right-4 flex flex-col items-end gap-2">
        {controlsOpen && config ? (
          <div className={`max-h-[calc(100vh-5rem)] w-80 overflow-auto p-3 text-sm font-bold ${panel}`}>
            <label className="flex items-center justify-between gap-2 py-1">
              Round length (s)
              <input
                type="number"
                min={20}
                max={600}
                value={config.roundSeconds}
                onChange={(event) => updateConfig({ roundSeconds: clampInput(event.target.value, 20, 600, 90) })}
                className="w-20 rounded border-2 border-[#1d1b2e] bg-white px-1 text-[#1d1b2e]"
              />
            </label>
            <label className="flex items-center justify-between gap-2 py-1">
              Break between rounds (s)
              <input
                type="number"
                min={3}
                max={300}
                value={config.intermissionSeconds}
                onChange={(event) => updateConfig({ intermissionSeconds: clampInput(event.target.value, 3, 300, 12) })}
                className="w-20 rounded border-2 border-[#1d1b2e] bg-white px-1 text-[#1d1b2e]"
              />
            </label>
            <label className="flex items-center justify-between gap-2 py-1">
              Traffic {Math.round(config.trafficDensity * 100)}%
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={config.trafficDensity}
                onChange={(event) => updateConfig({ trafficDensity: Number(event.target.value) })}
              />
            </label>
            <label className="flex items-center justify-between gap-2 py-1">
              Auto-start next round
              <input type="checkbox" checked={config.autoAdvance} onChange={(event) => updateConfig({ autoAdvance: event.target.checked })} />
            </label>
            <div className="mt-2 grid grid-cols-2 gap-2">
              {ui.phase === 'racing' ? (
                <>
                  <HostButton onClick={() => engineRef.current?.setPaused(!ui.paused)}>{ui.paused ? 'Resume' : 'Pause'}</HostButton>
                  <HostButton onClick={() => engineRef.current?.endRound()}>End round</HostButton>
                </>
              ) : (
                <HostButton onClick={() => void engineRef.current?.startRound()}>Start round</HostButton>
              )}
              <HostButton onClick={() => engineRef.current?.enterLobby()}>Lobby</HostButton>
              <HostButton
                onClick={() => {
                  if (window.confirm('Clear every score on the leaderboard?')) engineRef.current?.resetLeaderboard();
                }}
              >
                Reset scores
              </HostButton>
              <HostButton
                onClick={() => {
                  if (window.confirm('Close this room and open a new one with a new code?')) void startNewRoom();
                }}
              >
                New room
              </HostButton>
              <HostButton onClick={() => void document.documentElement.requestFullscreen?.()}>Fullscreen</HostButton>
            </div>
            <label className="mt-3 flex items-center justify-between gap-2 border-t-2 border-[#1d1b2e] pt-2">
              Submissions open
              <input
                type="checkbox"
                checked={presentation.submissionsOpen}
                onChange={(event) => updatePresentation({ ...presentation, submissionsOpen: event.target.checked })}
              />
            </label>
            <div className="mt-3 border-t-2 border-[#1d1b2e] pt-2">
              <div className="text-xs font-black uppercase tracking-widest opacity-60">Player toolbox</div>
              {toolboxSnippets.map((snippet) => {
                const unlocked = !presentation.lockedHelpers.includes(snippet.id);
                return (
                  <label key={snippet.id} className="flex items-center justify-between gap-2 py-0.5">
                    {snippet.title}
                    <input
                      type="checkbox"
                      checked={unlocked}
                      onChange={() => {
                        const lockedHelpers = unlocked
                          ? [...presentation.lockedHelpers, snippet.id]
                          : presentation.lockedHelpers.filter((id) => id !== snippet.id);
                        updatePresentation({ ...presentation, lockedHelpers });
                      }}
                    />
                  </label>
                );
              })}
            </div>
            {assist ? <HintControls assist={assist} send={(message) => connectionRef.current?.send(message)} /> : null}
            {error ? <div className="mt-2 text-xs text-[#ef233c]">{error}</div> : null}
          </div>
        ) : null}
        <div className="flex items-center gap-2">
          {assist && !controlsOpen ? <StuckPill stuck={assist.stuck} onClick={() => setControlsOpen(true)} /> : null}
          <HostButton onClick={() => setControlsOpen((open) => !open)}>{controlsOpen ? 'Hide controls' : '⚙ Host controls'}</HostButton>
        </div>
      </div>
    </div>
  );
}

function stuckEntries(stuck: AssistAdminState['stuck']): [AssistSignalId, number][] {
  return (Object.entries(stuck) as [AssistSignalId, number][]).filter(([, count]) => count > 0).sort((a, b) => b[1] - a[1]);
}

/** How many players are stuck right now, next to the controls button. Counts only, never names. */
function StuckPill({ stuck, onClick }: { stuck: AssistAdminState['stuck']; onClick: () => void }) {
  const entries = stuckEntries(stuck);
  if (entries.length === 0) return null;
  const [top, count] = entries[0];
  return (
    <button
      type="button"
      onClick={onClick}
      title="Players the editor thinks are stuck, by problem"
      className="rounded-xl border-[3px] border-[#1d1b2e] bg-[#ffd23f] px-3 py-1.5 text-sm font-black shadow-[3px_3px_0_#1d1b2e]"
      style={{ color: ink }}
    >
      💡 {count} stuck: {ASSIST_SIGNAL_LABELS[top]}
      {entries.length > 1 ? ` +${entries.length - 1}` : ''}
    </button>
  );
}

function HintControls({ assist, send }: { assist: AssistAdminState; send: (message: HostToServerMessage) => void }) {
  const [keyDraft, setKeyDraft] = useState('');
  const [savingKey, setSavingKey] = useState(false);
  const entries = stuckEntries(assist.stuck);
  const keyHint = assist.keyHint;
  // Clear the "Checking…" state when the server answers, with the saved key or an error.
  useEffect(() => setSavingKey(false), [keyHint, assist.keySetAt, assist.keyError]);
  useEffect(() => {
    if (!savingKey) return undefined;
    const timer = window.setTimeout(() => setSavingKey(false), 20_000);
    return () => window.clearTimeout(timer);
  }, [savingKey]);
  const input = 'rounded border-2 border-[#1d1b2e] bg-white px-1 text-[#1d1b2e]';

  return (
    <div className="mt-3 border-t-2 border-[#1d1b2e] pt-2">
      <div className="text-xs font-black uppercase tracking-widest opacity-60">Editor hints</div>
      <div className="mt-1 rounded-lg bg-[#1d1b2e]/5 px-2 py-1">
        <div className="text-xs font-black opacity-60">Stuck right now</div>
        {entries.length === 0 ? (
          <div className="text-xs opacity-60">Nobody, as far as the editor can tell.</div>
        ) : (
          entries.map(([signal, count]) => (
            <div key={signal} className="flex justify-between text-xs">
              <span>{ASSIST_SIGNAL_LABELS[signal]}</span>
              <span className="tabular-nums">{count}</span>
            </div>
          ))
        )}
      </div>
      <label className="flex items-center justify-between gap-2 py-1">
        Hints in players’ editors
        <input type="checkbox" checked={assist.hintsEnabled} onChange={(event) => send({ type: 'assist-settings', hintsEnabled: event.target.checked })} />
      </label>
      <label className={`flex items-center justify-between gap-2 py-1 ${keyHint && assist.hintsEnabled ? '' : 'opacity-50'}`}>
        Claude hints when written ones don’t help
        <input
          type="checkbox"
          disabled={!keyHint || !assist.hintsEnabled}
          checked={assist.aiEnabled && Boolean(keyHint)}
          onChange={(event) => send({ type: 'assist-settings', aiEnabled: event.target.checked })}
        />
      </label>
      {keyHint ? (
        <div className="flex items-center justify-between gap-2 py-1 text-xs">
          <span>
            Key <span className="font-mono">{keyHint}</span>
          </span>
          <button
            type="button"
            className="rounded border-2 border-[#1d1b2e] px-2 font-black"
            onClick={() => {
              if (window.confirm('Remove this room’s Anthropic key? Claude hints stop right away.')) send({ type: 'assist-key', key: null });
            }}
          >
            Remove key
          </button>
        </div>
      ) : (
        <form
          className="flex items-center gap-2 py-1"
          onSubmit={(event) => {
            event.preventDefault();
            if (!keyDraft.trim()) return;
            setSavingKey(true);
            send({ type: 'assist-key', key: keyDraft.trim() });
            setKeyDraft('');
          }}
        >
          <input
            type="password"
            autoComplete="off"
            placeholder="Anthropic key for this room"
            value={keyDraft}
            onChange={(event) => setKeyDraft(event.target.value)}
            className={`min-w-0 flex-1 text-xs ${input}`}
          />
          <button type="submit" disabled={savingKey || !keyDraft.trim()} className="rounded border-2 border-[#1d1b2e] px-2 text-xs font-black disabled:opacity-40">
            {savingKey ? 'Checking…' : 'Save'}
          </button>
        </form>
      )}
      {assist.keyError ? <div className="text-xs text-[#ef233c]">{assist.keyError}</div> : null}
      {assist.disabledByServer ? (
        <div className="text-xs text-[#ef233c]">Claude hints are switched off for every room on this server (DISABLE_AI_HINTS).</div>
      ) : null}
      <label className="flex items-center justify-between gap-2 py-1">
        Room budget ($)
        <input
          type="number"
          min={0}
          max={500}
          step={5}
          defaultValue={assist.budgetUsd}
          key={`budget-${assist.budgetUsd}`}
          onBlur={(event) => send({ type: 'assist-settings', budgetUsd: clampInput(event.target.value, 0, 500, assist.budgetUsd) })}
          className={`w-20 ${input}`}
        />
      </label>
      <label className="flex items-center justify-between gap-2 py-1">
        Claude hints per player
        <input
          type="number"
          min={0}
          max={50}
          defaultValue={assist.perPlayerLimit}
          key={`limit-${assist.perPlayerLimit}`}
          onBlur={(event) => send({ type: 'assist-settings', perPlayerLimit: clampInput(event.target.value, 0, 50, assist.perPlayerLimit) })}
          className={`w-20 ${input}`}
        />
      </label>
      <div className="text-xs opacity-70">
        Spent ${assist.spentUsd.toFixed(2)} of ${assist.budgetUsd.toFixed(0)} · {assist.aiHintCount} Claude hint{assist.aiHintCount === 1 ? '' : 's'}
      </div>
    </div>
  );
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className={`flex min-h-0 flex-col overflow-hidden ${panel}`}>
      <div className="border-b-[3px] border-[#1d1b2e] bg-[#ffd23f] px-3 py-1.5 text-lg font-black">{title}</div>
      <div className="min-h-0 overflow-auto py-1">{children}</div>
    </div>
  );
}

function Row({ place, color, name, detail, value }: { place: number; color: string; name: string; detail: string; value: number }) {
  return (
    <div className="flex items-center gap-2 px-3 py-1">
      <span className="w-6 text-right text-lg font-black">{place === 1 ? '👑' : place}</span>
      <span className="h-4 w-4 shrink-0 rounded-full border-2 border-[#1d1b2e]" style={{ background: color }} />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-black">{name}</span>
        <span className="block truncate text-xs font-bold opacity-60">{detail}</span>
      </span>
      <span className="text-lg font-black tabular-nums">{value}</span>
    </div>
  );
}

function DriverChip({ driver }: { driver: DriverView }) {
  const ready = driver.readyVersion !== undefined;
  return (
    <span
      className="flex items-center gap-1.5 rounded-full border-[3px] border-[#1d1b2e] bg-white px-3 py-1 font-black"
      style={{ opacity: driver.connected || ready ? 1 : 0.5 }}
      title={driver.message}
    >
      <span className="h-3 w-3 rounded-full border-2 border-[#1d1b2e]" style={{ background: driver.color }} />
      {driver.name}
      <span>{driver.status === 'error' && !ready ? '⚠️' : ready ? '✅' : '⌨️'}</span>
    </span>
  );
}

function ProgressStrip({ progress }: { progress: HostUiState['progress'] }) {
  const max = Math.max(50, ...progress.map((entry) => entry.distance));
  return (
    <div className={`absolute bottom-4 left-4 right-[24rem] h-16 px-6 ${panel}`}>
      <div className="absolute left-6 right-6 top-1/2 h-2 -translate-y-1/2 rounded-full bg-[#1d1b2e]/15" />
      {progress.map((entry) => (
        <div
          key={entry.playerId}
          className="absolute top-1/2 flex h-9 w-9 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-[3px] border-[#1d1b2e] text-sm font-black transition-[left] duration-300 ease-linear"
          style={{ left: `calc(1.5rem + (100% - 3rem) * ${Math.max(0, entry.distance) / max})`, background: entry.color }}
          title={`${entry.name}: ${Math.round(entry.distance)} m`}
        >
          {initials(entry.name)}
        </div>
      ))}
      <div className="absolute bottom-0.5 right-3 text-[10px] font-black opacity-50">{Math.round(max)} m</div>
    </div>
  );
}

function HostButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="rounded-xl border-[3px] border-[#1d1b2e] bg-white px-3 py-1.5 text-sm font-black shadow-[3px_3px_0_#1d1b2e] active:translate-y-0.5"
      style={{ color: ink }}
    >
      {children}
    </button>
  );
}

function initials(name: string): string {
  const parts = name.split(' ').filter(Boolean);
  return (parts.length > 1 ? parts[0][0] + parts[1][0] : name.slice(0, 2)).toUpperCase();
}

function formatClock(seconds: number): string {
  const whole = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

function clampInput(value: string, min: number, max: number, fallback: number): number {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback;
}
