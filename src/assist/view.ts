import type { AssistSeries, AssistSignalId } from './types';

/** The step of help the card is showing. */
export interface HintCardModel {
  signal: AssistSignalId;
  /** ASSIST_SIGNAL_LABELS[signal] */
  label: string;
  /** What was seen, e.g. "3 crashes you caused in the last 40 s". */
  evidence: string;
  series?: AssistSeries;
  title: string;
  /** Markdown subset, see HintStep. */
  markdown: string;
  snippet?: string;
  /** 0-based index of this step and how many steps exist so far (written steps, plus Claude's when it has arrived). */
  step: number;
  stepCount: number;
  /** Who wrote this step. */
  origin: 'written' | 'claude';
  /**
   * Claude's hint for the current problem, when the room has Claude hints on: shown as a status line
   * under the written steps while it loads, or why it isn't available.
   */
  ai?: { status: 'loading' } | { status: 'ready' } | { status: 'unavailable'; message: string };
  /** True once the problem has gone away: the card says so and closes itself shortly after. */
  resolved: boolean;
}

/** What the editor shows for assistance. EditorPanel renders it; useAssist decides it. */
export type EditorAssistView =
  /** The player turned hints off. The status bar offers to turn them back on. */
  | { mode: 'off'; onEnable: () => void }
  /** Nothing to show. */
  | { mode: 'idle' }
  /** Someone seems stuck: the line glows and a lightbulb sits next to it. Clicking either opens the card. */
  | { mode: 'glow'; line: number; label: string; onOpen: () => void }
  /** The hint card is open, anchored to `line`. */
  | {
      mode: 'card';
      line: number;
      card: HintCardModel;
      onNext?: () => void;
      onPrevious?: () => void;
      /** "Not now": closes the card and snoozes this problem for a few minutes. */
      onClose: () => void;
      /** "Turn off hints" for this browser in this room or playground. */
      onDisable: () => void;
    };
