import type { SupportReplyDesk } from "@asym/api/admin/support-hub/answers";

export type OpenDesk = Extract<SupportReplyDesk, { enabled: true }>;

export type ReplyTarget = OpenDesk["target"];

export interface Answered {
  messageId: string | null;
  messagesSeen: number;
  fingerprint: string;
  to: string | null;
}

export interface Writing {
  draftId: string;
  revision: number;
  value: string;
  withSignature: boolean;
  answers: Answered | null;
}

export interface Written extends Writing {
  answers: Answered;
}

export function answeredBy(target: ReplyTarget): Answered {
  return {
    messageId: target.messageId,
    messagesSeen: target.messagesSeen,
    fingerprint: target.fingerprint,
    to: target.to,
  };
}

export function sameAddress(left: string | null, right: string | null) {
  return left?.toLowerCase() === right?.toLowerCase();
}

export function sameMessage(left: Answered, right: Answered) {
  return (
    left.messageId === right.messageId &&
    left.messagesSeen === right.messagesSeen
  );
}

export function sameReply(left: Written, right: Written) {
  return (
    left.draftId === right.draftId &&
    left.value === right.value &&
    left.withSignature === right.withSignature &&
    left.answers.fingerprint === right.answers.fingerprint &&
    left.answers.to === right.answers.to &&
    sameMessage(left.answers, right.answers)
  );
}

export function startWriting(freshId: string, desk?: OpenDesk): Writing {
  if (!desk?.draft) {
    return {
      draftId: freshId,
      revision: 0,
      value: "",
      withSignature: true,
      answers: null,
    };
  }

  const { draft, target } = desk;

  return {
    draftId: draft.id,
    revision: draft.revision,
    value: JSON.stringify(draft.body),
    withSignature: draft.withSignature,
    answers: {
      messageId: draft.answersMessageId,
      messagesSeen: draft.messagesSeen,
      fingerprint: target.fingerprint,
      to: draft.to,
    },
  };
}

export function countingOwnReply(answers: Answered): Answered {
  return { ...answers, messagesSeen: answers.messagesSeen + 1 };
}

export function writingAfter(
  taken: Writing,
  submitted: Written | null,
  freshId: string,
  desk?: OpenDesk,
): Writing {
  const isOurs = submitted?.draftId === taken.draftId;

  if (isOurs && submitted.value === taken.value) {
    return startWriting(freshId, desk);
  }

  return {
    ...taken,
    draftId: freshId,
    revision: 0,
    answers:
      isOurs && taken.answers ? countingOwnReply(taken.answers) : taken.answers,
  };
}
