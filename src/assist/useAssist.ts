import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AssistEngine } from './detectors';
import { writtenHints } from './hints';
import { NUDGE_SIGNALS, SNOOZE_MS, TICK_MS, advanceFocus, snoozeKey, type Focus } from './focus';
import {
  ASSIST_SIGNAL_LABELS,
  type AiHint,
  type AiHintRequest,
  type AssistDiagnostic,
  type AssistObservation,
  type AssistSignalId,
  type AssistTalk,
} from './types';
import type { EditorAssistView, HintCardModel } from './view';

/**
 * Where help comes from and goes to. The solo playground passes only `storageNamespace`; race rooms
 * add the room's settings, Claude hints, the presenter's stuck board, and test-drive verdicts.
 */
export interface AssistBridge {
  /** Written hints on. When false nothing shows, whatever the player chose. */
  hints: boolean;
  /** Claude hints available in this room right now. */
  ai: boolean;
  requestAiHint?: (request: AiHintRequest) => Promise<AiHint>;
  /** Called with the problems this player is stuck on whenever the set changes. */
  reportStuck?: (signals: AssistSignalId[]) => void;
  rejection?: AssistObservation['rejection'];
  /** Where the room's talk is up to. Undefined in the solo playground, which follows no talk. */
  talk?: AssistTalk;
  /** Problems to leave alone for now, e.g. crashes while the talk is still showing why bang-bang crashes. */
  quietSignals?: readonly AssistSignalId[];
}

interface AssistInputs {
  bridge?: AssistBridge;
  engine: AssistEngine;
  storageNamespace: string;
  code: string;
  compileErrors: string[];
  typeErrors: AssistDiagnostic[];
  runtimeError?: string;
  running: boolean;
}

const disabledKey = (namespace: string) => `self-driving-playground:${namespace}assist-off:v1`;

export function useAssist({ bridge, engine, storageNamespace, code, compileErrors, typeErrors, runtimeError, running }: AssistInputs): EditorAssistView {
  const [disabled, setDisabled] = useState(() => readDisabled(storageNamespace));
  const [focus, setFocus] = useState<Focus>();
  const focusRef = useRef<Focus>();
  focusRef.current = focus;
  const snoozedRef = useRef(new Map<string, number>());
  const lastActivityRef = useRef(Date.now());
  const lastEditRef = useRef(Date.now());
  const reportedRef = useRef('');
  const requestSequenceRef = useRef(0);

  const inputsRef = useRef({ bridge, code, compileErrors, typeErrors, runtimeError, running });
  inputsRef.current = { bridge, code, compileErrors, typeErrors, runtimeError, running };

  useEffect(() => setDisabled(readDisabled(storageNamespace)), [storageNamespace]);
  useEffect(() => {
    lastEditRef.current = Date.now();
    lastActivityRef.current = Date.now();
  }, [code]);
  useEffect(() => {
    if (running) lastActivityRef.current = Date.now();
  }, [running]);

  const enabled = !disabled && Boolean(bridge?.hints);

  const requestAi = useCallback((current: Focus) => {
    const { bridge: currentBridge, code: currentCode } = inputsRef.current;
    if (!currentBridge?.ai || !currentBridge.requestAiHint) return;
    const sequence = ++requestSequenceRef.current;
    const signalKey = current.signal.key;
    setFocus((value) => (value && value.signal.key === signalKey ? { ...value, ai: { status: 'loading' } } : value));
    currentBridge
      .requestAiHint({
        signal: current.signal.id,
        evidence: current.signal.evidence,
        facts: current.signal.facts,
        source: currentCode,
        seenHints: current.steps.slice(0, current.step + 1).map((step) => step.title),
        telemetry: engine.summary(),
        checkpointId: currentBridge.talk?.checkpointId,
      })
      .then(
        (hint) => {
          if (sequence !== requestSequenceRef.current) return;
          setFocus((value) => (value && value.signal.key === signalKey ? { ...value, ai: { status: 'ready', hint } } : value));
        },
        (error: unknown) => {
          if (sequence !== requestSequenceRef.current) return;
          const message = error instanceof Error ? error.message : 'Claude hints aren’t available right now.';
          setFocus((value) => (value && value.signal.key === signalKey ? { ...value, ai: { status: 'unavailable', message } } : value));
        },
      );
  }, [engine]);

  useEffect(() => {
    if (!enabled) {
      setFocus(undefined);
      inputsRef.current.bridge?.reportStuck?.([]);
      reportedRef.current = '';
      return undefined;
    }

    const tick = () => {
      const now = Date.now();
      const inputs = inputsRef.current;
      const signals = engine.evaluate({
        now,
        code: inputs.code,
        compileErrors: inputs.compileErrors,
        typeErrors: inputs.typeErrors,
        runtimeError: inputs.runtimeError,
        running: inputs.running,
        lastEditAt: lastEditRef.current,
        rejection: inputs.bridge?.rejection,
        talk: inputs.bridge?.talk,
      });
      const current = focusRef.current;
      const result = advanceFocus(current, {
        now,
        signals,
        quiet: inputs.bridge?.quietSignals ?? [],
        snoozed: snoozedRef.current,
        running: inputs.running,
        lastEditAt: lastEditRef.current,
        lastActivityAt: lastActivityRef.current,
        visible: document.visibilityState === 'visible',
        aiAvailable: Boolean(inputs.bridge?.ai && inputs.bridge.requestAiHint),
        hintsFor: (signal) => writtenHints(signal, inputs.code, inputs.bridge?.talk),
      });

      const report = result.stuck.join(',');
      if (report !== reportedRef.current) {
        reportedRef.current = report;
        inputs.bridge?.reportStuck?.(result.stuck);
      }
      const next = result.focus;
      if (result.requestAi && next) requestAi(next);
      if (next !== current) setFocus(next);
    };

    tick();
    const timer = window.setInterval(tick, TICK_MS);
    return () => window.clearInterval(timer);
  }, [enabled, engine, requestAi]);

  const markActive = useCallback(() => {
    lastActivityRef.current = Date.now();
  }, []);

  const open = useCallback(() => {
    markActive();
    setFocus((value) => (value && !value.openedAt ? { ...value, openedAt: Date.now(), lastStepAt: value.steps.length <= 1 ? Date.now() : undefined } : value));
  }, [markActive]);

  const goToStep = useCallback((delta: number) => {
    markActive();
    setFocus((value) => {
      if (!value) return value;
      const total = value.steps.length + (value.ai?.status === 'ready' ? 1 : 0);
      const step = Math.max(0, Math.min(total - 1, value.step + delta));
      const reachedLastWritten = step >= value.steps.length - 1;
      return { ...value, step, lastStepAt: value.lastStepAt ?? (reachedLastWritten ? Date.now() : undefined) };
    });
  }, [markActive]);

  const close = useCallback(() => {
    const current = focusRef.current;
    // A nudge stays dismissed until the room moves to another step; a problem comes back after a while.
    if (current) snoozedRef.current.set(snoozeKey(current.signal), NUDGE_SIGNALS.has(current.signal.id) ? Infinity : Date.now() + SNOOZE_MS);
    setFocus(undefined);
  }, []);

  const disable = useCallback(() => {
    writeDisabled(storageNamespace, true);
    setDisabled(true);
  }, [storageNamespace]);

  const enable = useCallback(() => {
    writeDisabled(storageNamespace, false);
    snoozedRef.current.clear();
    setDisabled(false);
  }, [storageNamespace]);

  return useMemo((): EditorAssistView => {
    if (!bridge?.hints) return { mode: 'idle' };
    if (disabled) return { mode: 'off', onEnable: enable };
    if (!focus) return { mode: 'idle' };
    const aiHint = focus.ai?.status === 'ready' ? focus.ai.hint : undefined;
    const label = ASSIST_SIGNAL_LABELS[focus.signal.id];
    if (!focus.openedAt) return { mode: 'glow', line: focus.signal.line, label, onOpen: open };

    const onClaudeStep = aiHint !== undefined && focus.step >= focus.steps.length;
    const step = onClaudeStep ? undefined : focus.steps[Math.min(focus.step, focus.steps.length - 1)];
    const stepCount = focus.steps.length + (aiHint ? 1 : 0);
    const card: HintCardModel = {
      signal: focus.signal.id,
      label,
      evidence: focus.signal.evidence,
      series: focus.signal.series,
      title: onClaudeStep ? aiHint.title : (step?.title ?? label),
      markdown: onClaudeStep ? aiHint.markdown : (step?.markdown ?? ''),
      snippet: onClaudeStep ? aiHint.snippet : step?.snippet,
      step: Math.min(focus.step, stepCount - 1),
      stepCount,
      origin: onClaudeStep ? 'claude' : 'written',
      ai: focus.ai ? (focus.ai.status === 'ready' ? { status: 'ready' } : focus.ai) : undefined,
      resolved: focus.resolvedAt !== undefined,
    };
    // The card stays on its line while someone reads through the steps; Claude's hint names any other line it means.
    const line = focus.signal.line;
    return {
      mode: 'card',
      line,
      card,
      onPrevious: card.step > 0 ? () => goToStep(-1) : undefined,
      onNext: card.step < stepCount - 1 ? () => goToStep(1) : undefined,
      onClose: close,
      onDisable: disable,
    };
  }, [bridge, disabled, enable, focus, open, goToStep, close, disable]);
}

function readDisabled(namespace: string): boolean {
  try {
    return window.localStorage.getItem(disabledKey(namespace)) === '1';
  } catch {
    return false;
  }
}

function writeDisabled(namespace: string, value: boolean): void {
  try {
    if (value) window.localStorage.setItem(disabledKey(namespace), '1');
    else window.localStorage.removeItem(disabledKey(namespace));
  } catch {
    // Ignore storage errors; the choice then lasts until the page reloads.
  }
}
