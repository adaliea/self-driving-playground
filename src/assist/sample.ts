import type { Simulation } from '../simulation';
import type { PlaygroundSettings } from '../types';
import type { AssistSample } from './types';

/** Cars farther ahead than this don't count as the car ahead. */
const LEAD_RANGE = 120;

/**
 * One AssistSample of the first player's car (the solo playground's car). Cheap enough to call a few
 * times a second from the frame loop. `userOutput` is what the player's code last returned, before assists.
 */
export function assistSampleFromSimulation(
  simulation: Simulation,
  settings: PlaygroundSettings,
  userOutput: { motor: number; steering: number },
): AssistSample {
  const id = simulation.playerIds[0];
  const state = simulation.getPlayerStates()[0];
  const { offset, laneWidth } = simulation.playerLaneOffset(id);
  const lead = simulation.playerLeadAhead(id);
  const nearLead = lead && lead.gap <= LEAD_RANGE ? lead : undefined;
  return {
    t: simulation.currentTime,
    speed: state.speed,
    laneOffset: offset,
    laneWidth,
    collisions: state.collisions,
    atFaultCollisions: state.atFaultCollisions,
    edgeHits: state.edgeHits,
    leadGap: nearLead ? Math.max(0, nearLead.gap) : undefined,
    leadSpeed: nearLead?.speed,
    motor: finiteOr(userOutput.motor),
    steering: finiteOr(userOutput.steering),
    steerAssist: settings.steerAssist,
    accelerateAssist: settings.accelerateAssist,
  };
}

function finiteOr(value: number): number {
  return Number.isFinite(value) ? value : 0;
}
