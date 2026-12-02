import type { PlaygroundSettings } from '../types';

export const DEFAULT_SETTINGS: PlaygroundSettings = {
  seed: 42,
  trafficDensity: 0.55,
  startingSpeed: 24,
  noisyLaneLines: true,
  noisyVehicles: true,
  actuatorVariation: true,
  wind: true,
  debugOverlays: true,
  steerAssist: false,
  accelerateAssist: false,
};

export const FIXED_TIMESTEP = 1 / 45;

/**
 * Drivers answer from sensor data this many steps old. Races run a step behind so every runner works
 * while the presenter renders. The playground and the pre-race test drive apply the same delay, so a
 * driver behaves the same everywhere.
 */
export const DRIVER_LATENCY_STEPS = 1;
