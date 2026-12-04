import { describe, expect, it } from 'vitest';
import { parseHostMessage, parsePlayerMessage, parsePresentationState } from './protocol';

describe('presentation state', () => {
  it('keeps valid helper ids once each and drops anything else', () => {
    expect(parsePresentationState({ lockedHelpers: ['fastest-lane', 'fastest-lane', 'Bad Id', 7, 'lateral-velocity'] })).toEqual({
      lockedHelpers: ['fastest-lane', 'lateral-velocity'],
      submissionsOpen: false,
      checkpointId: undefined,
    });
  });

  it('rejects malformed state', () => {
    expect(parsePresentationState({})).toBeUndefined();
    expect(parsePresentationState({ lockedHelpers: Array.from({ length: 40 }, (_, index) => `id-${index}`) })).toBeUndefined();
    expect(parseHostMessage({ type: 'presentation', state: { lockedHelpers: 'clamp' } })).toBeUndefined();
  });

  it('parses a host presentation message', () => {
    expect(
      parseHostMessage({ type: 'presentation', state: { lockedHelpers: ['clamp'], submissionsOpen: true, checkpointId: 'checkpoint-pid' } }),
    ).toEqual({
      type: 'presentation',
      state: { lockedHelpers: ['clamp'], submissionsOpen: true, checkpointId: 'checkpoint-pid' },
    });
    expect(parsePresentationState({ lockedHelpers: [], checkpointId: '<script>' })?.checkpointId).toBeUndefined();
  });

  it('parses hint settings and keys from the host, clamping numbers', () => {
    expect(parseHostMessage({ type: 'assist-settings', aiEnabled: false, budgetUsd: 9999, perPlayerLimit: -3 })).toEqual({
      type: 'assist-settings',
      hintsEnabled: undefined,
      aiEnabled: false,
      budgetUsd: 500,
      perPlayerLimit: 0,
    });
    expect(parseHostMessage({ type: 'assist-key', key: '  sk-ant-abc  ' })).toEqual({ type: 'assist-key', key: 'sk-ant-abc' });
    expect(parseHostMessage({ type: 'assist-key', key: null })).toEqual({ type: 'assist-key', key: null });
    expect(parseHostMessage({ type: 'assist-key', key: 42 })).toBeUndefined();
    expect(parseHostMessage({ type: 'assist-key', key: 'x'.repeat(301) })).toBeUndefined();
  });

  it('keeps only known stuck signals from players', () => {
    expect(parsePlayerMessage({ type: 'assist-status', signals: ['crashing', 'crashing', 'nonsense', 3] })).toEqual({
      type: 'assist-status',
      signals: ['crashing'],
    });
  });

  it('parses a hint request and drops what it does not expect', () => {
    const message = parsePlayerMessage({
      type: 'assist-request',
      requestId: 'h-1',
      request: {
        signal: 'lane-weave',
        evidence: 'Weaving',
        facts: { amplitude: 1.2, 'bad key': 1, note: 'x'.repeat(900), nested: { a: 1 } },
        source: 'export function autopilot() {}',
        seenHints: ['First', 7],
        telemetry: 't'.repeat(5000),
        checkpointId: '<script>',
      },
    });
    expect(message?.type).toBe('assist-request');
    if (message?.type !== 'assist-request') return;
    expect(message.request.facts).toEqual({ amplitude: 1.2, note: 'x'.repeat(600) });
    expect(message.request.seenHints).toEqual(['First']);
    expect(message.request.telemetry).toHaveLength(2000);
    expect(message.request.checkpointId).toBeUndefined();
    expect(parsePlayerMessage({ type: 'assist-request', requestId: 'bad id!', request: message.request })).toBeUndefined();
    expect(parsePlayerMessage({ type: 'assist-request', requestId: 'h-2', request: { ...message.request, signal: 'nope' } })).toBeUndefined();
  });
});
