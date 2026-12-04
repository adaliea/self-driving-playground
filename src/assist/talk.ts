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
