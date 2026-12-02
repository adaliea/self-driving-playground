import { DEFAULT_SETTINGS } from '../simulation/defaults';
import type { PlaygroundSettings } from '../types';

/**
 * Time one driver run may take in a race before its runner is restarted, wiping whatever the driver
 * remembers between steps. The pre-race test drive holds submissions to the same budget.
 */
export const DRIVER_TIMEOUT_MS = 28;

export function raceSettings(round: number, trafficDensity: number): PlaygroundSettings {
  return {
    ...DEFAULT_SETTINGS,
    seed: 1000 + round * 37,
    trafficDensity,
    startingSpeed: 20,
    noisyLaneLines: true,
    noisyVehicles: true,
    actuatorVariation: true,
    wind: true,
    debugOverlays: false,
    steerAssist: false,
    accelerateAssist: false,
  };
}
