import {
  ASSIST_SIGNAL_IDS,
  MAX_AI_BUDGET_USD,
  type AiHint,
  type AiHintRequest,
  type AssistAdminState,
  type AssistPlayerConfig,
  type AssistSignalId,
} from '../assist/types';

// Wire protocol shared by the room Durable Object, the host (presenter) view, and player clients.
// The host is authoritative: it runs every submitted driver and computes scores. The room server
// relays code to hosts and results back to players. Before relaying, it test-drives each submission
// in an isolated Dynamic Worker (worker/validator.ts) and rejects drivers that would spoil the race.

export const ROOM_CODE_LENGTH = 5;
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const MAX_PLAYER_NAME_LENGTH = 24;
export const MAX_SOURCE_BYTES = 64 * 1024;
export const MAX_MESSAGE_BYTES = MAX_SOURCE_BYTES + 4 * 1024;
export const MIN_SUBMIT_INTERVAL_MS = 3000;
/**
 * The presenter steps every car every 22 ms. On a 16-core laptop (`bench/race.html`), 100 drivers
 * kept the race in real time at 56 fps; each runner also takes about 30 MB of the presenter's memory.
 */
export const MAX_PLAYERS_PER_ROOM = 100;

export type RoundPhase = 'lobby' | 'racing' | 'intermission';

/** What the presenter currently lets players see. */
export interface PresentationState {
  /** Toolbox snippet ids hidden from players' toolbox menus. */
  lockedHelpers: string[];
  /** Whether players may submit drivers to race. Closed until the presenter opens racing. */
  submissionsOpen: boolean;
  /** Example id players can "Catch up to presenter" with, replacing their code. */
  checkpointId?: string;
  /**
   * Settings each player applies once, e.g. turning "Steer for me" off when the talk
   * gets to steering. Players can change them back; a new `id` applies again.
   */
  settingsPush?: SettingsPush;
}

export interface SettingsPush {
  id: string;
  steerAssist?: boolean;
}

/** New rooms start with the ready-made answers locked and racing closed, so the presenter can reveal them. */
export const DEFAULT_PRESENTATION: PresentationState = {
  lockedHelpers: ['adaptive-cruise', 'fastest-lane', 'lateral-velocity'],
  submissionsOpen: false,
};

const MAX_LOCKED_HELPERS = 32;

export interface RoundState {
  phase: RoundPhase;
  round: number;
  /** Epoch milliseconds when the current phase ends, if timed. */
  endsAt?: number;
  /** Driver version each player is racing with in the current round. */
  racingVersions?: Record<string, number>;
}

export interface PlayerSummary {
  id: string;
  name: string;
  connected: boolean;
  /** Latest submitted driver version, if any. */
  version?: number;
  submittedAt?: number;
}

export interface RoundResult {
  round: number;
  distance: number;
  collisions: number;
  atFaultCollisions: number;
  edgeHits: number;
  points: number;
  place: number;
  finishedRacers: number;
}

export interface LeaderboardEntry {
  playerId: string;
  name: string;
  totalPoints: number;
  bestRoundPoints: number;
  roundsRaced: number;
  totalAtFault: number;
  lastRound?: RoundResult;
}

export type DriverStatus = 'queued' | 'ready' | 'racing' | 'error';

export interface DriverStatusUpdate {
  playerId: string;
  version: number;
  status: DriverStatus;
  message?: string;
}

/** Measurements from the pre-race test drive every submission must pass. See validation.ts. */
export interface ValidationMetrics {
  simulatedSeconds: number;
  distance: number;
  /** Average speed after warmup, in m/s. */
  averageSpeed: number;
  /** Share of post-warmup time spent slow with nothing ahead holding the car back. */
  blockingFraction: number;
  collisions: number;
  atFaultCollisions: number;
  failedSteps: number;
  /** Steps that took longer than the race's per-step budget. Missing in reports from older servers. */
  slowSteps?: number;
  /** Longest single step, in ms. */
  slowestStepMs?: number;
}

export type ValidationCheck = 'blocking' | 'collisions' | 'errors' | 'speed' | 'compile' | 'timeout' | 'unavailable';

export interface ValidationIssue {
  check: ValidationCheck;
  message: string;
}

export interface ValidationReport {
  passed: boolean;
  issues: ValidationIssue[];
  metrics?: ValidationMetrics;
  /** First error the driver threw, if any. */
  firstError?: string;
}

// ---- Player -> server ----
export type PlayerToServerMessage =
  | { type: 'submit'; source: string }
  /** The problems this player is currently stuck on, for the presenter's stuck board. Ids only, never code. */
  | { type: 'assist-status'; signals: AssistSignalId[] }
  /** Asks Claude for a hint about this player's own code. Answered with assist-hint or assist-hint-unavailable. */
  | { type: 'assist-request'; requestId: string; request: AiHintRequest }
  | { type: 'ping' };

// ---- Host -> server ----
export type HostToServerMessage =
  | { type: 'round-state'; state: RoundState }
  | { type: 'leaderboard'; entries: LeaderboardEntry[] }
  | ({ type: 'driver-status' } & DriverStatusUpdate)
  | { type: 'presentation'; state: PresentationState }
  /** Changes the room's hint settings. Omitted fields stay as they are. */
  | { type: 'assist-settings'; hintsEnabled?: boolean; aiEnabled?: boolean; budgetUsd?: number; perPlayerLimit?: number }
  /** Sets the room's Anthropic API key, or removes it with null. The key is never sent back. */
  | { type: 'assist-key'; key: string | null }
  | { type: 'ping' };

// ---- Server -> player ----
export type ServerToPlayerMessage =
  | {
      type: 'welcome';
      playerId: string;
      name: string;
      roomCode: string;
      round: RoundState;
      presentation: PresentationState;
      version?: number;
      /** True while a submission from this player is still being test-driven. */
      validating?: boolean;
    }
  /** The submission is being test-driven. `queuedBehind` counts validations that must finish first. */
  | { type: 'submission-validating'; queuedBehind: number }
  | { type: 'submission-accepted'; version: number; submittedAt: number; report: ValidationReport }
  /** The submission failed its test drive and was not sent to the race. The previous version keeps racing. */
  | { type: 'submission-rejected'; report: ValidationReport }
  | { type: 'round-state'; state: RoundState }
  | { type: 'leaderboard'; entries: LeaderboardEntry[] }
  | ({ type: 'driver-status' } & DriverStatusUpdate)
  | { type: 'presentation'; state: PresentationState }
  | { type: 'assist-config'; config: AssistPlayerConfig }
  | { type: 'assist-hint'; requestId: string; hint: AiHint }
  | { type: 'assist-hint-unavailable'; requestId: string; message: string }
  | { type: 'error'; message: string }
  | { type: 'pong' };

// ---- Server -> host ----
export type ServerToHostMessage =
  | {
      type: 'room';
      roomCode: string;
      players: PlayerSummary[];
      round: RoundState;
      leaderboard: LeaderboardEntry[];
      presentation: PresentationState;
    }
  | { type: 'player'; player: PlayerSummary }
  | { type: 'submission'; playerId: string; version: number; submittedAt: number; source: string }
  /** Sent when any host connection changes the presentation state, so every host view stays in sync. */
  | { type: 'presentation'; state: PresentationState }
  /** Hint settings, Claude spend, and the stuck board. Sent on connect and whenever any of it changes. */
  | { type: 'assist-admin'; state: AssistAdminState }
  | { type: 'error'; message: string }
  | { type: 'pong' };

/** Site settings from the Worker's environment, served at /api/config. */
export interface SiteConfig {
  showPracticeLink: boolean;
}

export interface CreateRoomResponse {
  roomCode: string;
  hostToken: string;
}

export interface JoinRoomRequest {
  name: string;
  playerId?: string;
  playerToken?: string;
}

export interface JoinRoomResponse {
  playerId: string;
  playerToken: string;
  name: string;
}

export function normalizeRoomCode(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, ROOM_CODE_LENGTH);
}

export function isValidRoomCode(value: string): boolean {
  if (value.length !== ROOM_CODE_LENGTH) return false;
  for (const character of value) if (!ROOM_CODE_ALPHABET.includes(character)) return false;
  return true;
}

export function sanitizePlayerName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  // Strip control and bidi-override characters so names cannot spoof the presenter screen.
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const name = Array.from(cleaned).slice(0, MAX_PLAYER_NAME_LENGTH).join('');
  return name.length > 0 ? name : undefined;
}

export function parsePlayerMessage(value: unknown): PlayerToServerMessage | undefined {
  if (!isRecord(value)) return undefined;
  if (value.type === 'ping') return { type: 'ping' };
  if (value.type === 'submit' && typeof value.source === 'string') return { type: 'submit', source: value.source };
  if (value.type === 'assist-status' && Array.isArray(value.signals)) {
    return { type: 'assist-status', signals: [...new Set(value.signals.filter(isAssistSignalId))] };
  }
  if (value.type === 'assist-request' && typeof value.requestId === 'string' && /^[\w-]{1,40}$/.test(value.requestId)) {
    const request = parseAiHintRequest(value.request);
    return request ? { type: 'assist-request', requestId: value.requestId, request } : undefined;
  }
  return undefined;
}

const MAX_HINT_TEXT = 2000;

function parseAiHintRequest(value: unknown): AiHintRequest | undefined {
  if (!isRecord(value) || !isAssistSignalId(value.signal) || typeof value.source !== 'string') return undefined;
  const facts: AiHintRequest['facts'] = {};
  if (isRecord(value.facts)) {
    for (const [key, fact] of Object.entries(value.facts).slice(0, 16)) {
      if (!/^[A-Za-z][\w]{0,30}$/.test(key)) continue;
      if (typeof fact === 'string') facts[key] = fact.slice(0, 600);
      else if (isFiniteNumber(fact) || typeof fact === 'boolean') facts[key] = fact;
    }
  }
  return {
    signal: value.signal,
    evidence: typeof value.evidence === 'string' ? value.evidence.slice(0, 300) : '',
    facts,
    source: value.source,
    seenHints: Array.isArray(value.seenHints)
      ? value.seenHints.filter((title): title is string => typeof title === 'string').slice(0, 8).map((title) => title.slice(0, 120))
      : [],
    telemetry: typeof value.telemetry === 'string' ? value.telemetry.slice(0, MAX_HINT_TEXT) : '',
    checkpointId: isSlug(value.checkpointId) ? value.checkpointId : undefined,
  };
}

function isAssistSignalId(value: unknown): value is AssistSignalId {
  return typeof value === 'string' && (ASSIST_SIGNAL_IDS as readonly string[]).includes(value);
}

export function parseHostMessage(value: unknown): HostToServerMessage | undefined {
  if (!isRecord(value)) return undefined;
  switch (value.type) {
    case 'ping':
      return { type: 'ping' };
    case 'round-state': {
      const state = parseRoundState(value.state);
      return state ? { type: 'round-state', state } : undefined;
    }
    case 'presentation': {
      const state = parsePresentationState(value.state);
      return state ? { type: 'presentation', state } : undefined;
    }
    case 'leaderboard': {
      if (!Array.isArray(value.entries) || value.entries.length > MAX_PLAYERS_PER_ROOM) return undefined;
      const entries = value.entries.map(parseLeaderboardEntry);
      return entries.every(Boolean) ? { type: 'leaderboard', entries: entries as LeaderboardEntry[] } : undefined;
    }
    case 'driver-status': {
      const status = value.status;
      if (
        typeof value.playerId !== 'string' ||
        !isFiniteNumber(value.version) ||
        (status !== 'queued' && status !== 'ready' && status !== 'racing' && status !== 'error')
      ) {
        return undefined;
      }
      return {
        type: 'driver-status',
        playerId: value.playerId,
        version: value.version,
        status,
        message: typeof value.message === 'string' ? value.message.slice(0, 2000) : undefined,
      };
    }
    case 'assist-settings':
      return {
        type: 'assist-settings',
        hintsEnabled: typeof value.hintsEnabled === 'boolean' ? value.hintsEnabled : undefined,
        aiEnabled: typeof value.aiEnabled === 'boolean' ? value.aiEnabled : undefined,
        budgetUsd: isFiniteNumber(value.budgetUsd) ? Math.max(0, Math.min(MAX_AI_BUDGET_USD, value.budgetUsd)) : undefined,
        perPlayerLimit: isFiniteNumber(value.perPlayerLimit) ? Math.max(0, Math.min(50, Math.round(value.perPlayerLimit))) : undefined,
      };
    case 'assist-key':
      if (value.key === null) return { type: 'assist-key', key: null };
      return typeof value.key === 'string' && value.key.length <= 300 ? { type: 'assist-key', key: value.key.trim() } : undefined;
    default:
      return undefined;
  }
}

/** The settings a push changes, in the shape the app's settings use. */
export function settingsFromPush(push: SettingsPush | undefined): { id: string; settings: { steerAssist?: boolean } } | undefined {
  if (!push) return undefined;
  const settings: { steerAssist?: boolean } = {};
  if (push.steerAssist !== undefined) settings.steerAssist = push.steerAssist;
  return { id: push.id, settings };
}

export function parsePresentationState(value: unknown): PresentationState | undefined {
  if (!isRecord(value) || !Array.isArray(value.lockedHelpers) || value.lockedHelpers.length > MAX_LOCKED_HELPERS) return undefined;
  const lockedHelpers = value.lockedHelpers.filter((id): id is string => isSlug(id));
  return {
    lockedHelpers: [...new Set(lockedHelpers)],
    submissionsOpen: value.submissionsOpen === true,
    checkpointId: isSlug(value.checkpointId) ? value.checkpointId : undefined,
    settingsPush:
      isRecord(value.settingsPush) && isSlug(value.settingsPush.id)
        ? {
            id: value.settingsPush.id,
            steerAssist: typeof value.settingsPush.steerAssist === 'boolean' ? value.settingsPush.steerAssist : undefined,
          }
        : undefined,
  };
}

/** Short lowercase ids such as toolbox snippet and example ids. */
function isSlug(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z][a-z0-9-]{0,39}$/.test(value);
}

function parseRoundState(value: unknown): RoundState | undefined {
  if (!isRecord(value) || !isFiniteNumber(value.round)) return undefined;
  if (value.phase !== 'lobby' && value.phase !== 'racing' && value.phase !== 'intermission') return undefined;
  let racingVersions: Record<string, number> | undefined;
  if (isRecord(value.racingVersions)) {
    racingVersions = {};
    for (const [id, version] of Object.entries(value.racingVersions).slice(0, MAX_PLAYERS_PER_ROOM)) {
      if (isFiniteNumber(version)) racingVersions[id] = version;
    }
  }
  return {
    phase: value.phase,
    round: value.round,
    endsAt: isFiniteNumber(value.endsAt) ? value.endsAt : undefined,
    racingVersions,
  };
}

function parseRoundResult(value: unknown): RoundResult | undefined {
  if (!isRecord(value)) return undefined;
  const fields = ['round', 'distance', 'collisions', 'atFaultCollisions', 'points', 'place', 'finishedRacers'] as const;
  if (!fields.every((field) => isFiniteNumber(value[field]))) return undefined;
  return {
    ...(Object.fromEntries(fields.map((field) => [field, value[field]])) as Omit<RoundResult, 'edgeHits'>),
    edgeHits: isFiniteNumber(value.edgeHits) ? value.edgeHits : 0,
  };
}

function parseLeaderboardEntry(value: unknown): LeaderboardEntry | undefined {
  if (!isRecord(value) || typeof value.playerId !== 'string') return undefined;
  const name = sanitizePlayerName(value.name);
  const numbers = ['totalPoints', 'bestRoundPoints', 'roundsRaced', 'totalAtFault'] as const;
  if (!name || !numbers.every((field) => isFiniteNumber(value[field]))) return undefined;
  const lastRound = value.lastRound === undefined ? undefined : parseRoundResult(value.lastRound);
  if (value.lastRound !== undefined && !lastRound) return undefined;
  return {
    playerId: value.playerId,
    name,
    totalPoints: value.totalPoints as number,
    bestRoundPoints: value.bestRoundPoints as number,
    roundsRaced: value.roundsRaced as number,
    totalAtFault: value.totalAtFault as number,
    lastRound,
  };
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
