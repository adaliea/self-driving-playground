import { checkpointExamples } from '../toolbox/examples';
import type { AssistTalk } from './types';

/** The checkpoints in the order the talk reaches them. */
const CHECKPOINT_ORDER = [
  'checkpoint-pid',
  'checkpoint-tuned-following',
  'checkpoint-steering-pid',
  'checkpoint-tuned-steering',
  'checkpoint-race-ready',
] as const;

export type TalkCheckpoint = (typeof CHECKPOINT_ORDER)[number];

/**
 * Whether the room's talk has reached a checkpoint, so hints can use what it teaches there.
 * The solo playground follows no talk, so everything counts as reached.
 */
export function talkReached(talk: AssistTalk | undefined, checkpoint: TalkCheckpoint): boolean {
  if (!talk) return true;
  const current = CHECKPOINT_ORDER.indexOf(talk.checkpointId as TalkCheckpoint);
  return current >= CHECKPOINT_ORDER.indexOf(checkpoint);
}

/** True when the room's talk is at or past a checkpoint. Always false in the solo playground. */
export function roomReached(talk: AssistTalk | undefined, checkpoint: TalkCheckpoint): boolean {
  return talk !== undefined && talkReached(talk, checkpoint);
}

/** Whether a Toolbox helper (by snippet id, e.g. 'steering-feedforward') can be used. */
export function helperUnlocked(talk: AssistTalk | undefined, helperId: string): boolean {
  return !talk?.lockedHelpers.includes(helperId);
}

/** The title of the room's latest checkpoint, as the "Catch up to presenter" button loads it. */
export function checkpointTitle(talk: AssistTalk | undefined): string | undefined {
  const example = checkpointExamples.find((candidate) => candidate.id === talk?.checkpointId);
  const title = example?.title.replace(/^Checkpoint:\s*/, '');
  return title ? title[0].toUpperCase() + title.slice(1) : undefined;
}

/** A step the talk asks everyone to take in their own code. */
export type TalkStep = 'distance-pid' | 'steering-pid' | 'steering-feedforward';

/**
 * The steps in talk order: the checkpoint after which the room has taken each one, the Toolbox helper it
 * needs, and how to recognize it in someone's code (loosely, so a hand-written version counts too).
 */
const TALK_STEPS: { step: TalkStep; after: TalkCheckpoint; helper: string; done: RegExp }[] = [
  // Each checkpoint is set on the slide where everyone takes the step; the nudge waits a few minutes after it.
  { step: 'distance-pid', after: 'checkpoint-pid', helper: 'pid-controller', done: /\.update\([^)]*(?:istance|gap|relativeY)/i },
  { step: 'steering-pid', after: 'checkpoint-steering-pid', helper: 'pid-controller', done: /\.update\([^)]*(?:centerOffset|offset)/i },
  // Feedforward has its own slides but no checkpoint until "ready to race".
  { step: 'steering-feedforward', after: 'checkpoint-race-ready', helper: 'steering-feedforward', done: /steeringFeedforward\s*\(|curvature/ },
];

/** The earliest step the room's talk has asked for that this code hasn't taken yet. Never in the solo playground. */
export function missingTalkStep(code: string, talk: AssistTalk | undefined): TalkStep | undefined {
  if (!talk?.checkpointId) return undefined;
  return TALK_STEPS.find(
    (entry) => roomReached(talk, entry.after) && helperUnlocked(talk, entry.helper) && !entry.done.test(stripComments(code)),
  )?.step;
}

/** The code without comments, so a TODO that names a step doesn't count as taking it. */
function stripComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}
