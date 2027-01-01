"use client";

import type { SupportReplyReview } from "@asym/api/admin/support-hub/answers";
import type { saveReplyDraftSchema } from "@asym/api/admin/support-hub/schemas";
import * as React from "react";
import { toast } from "sonner";
import { z } from "zod";

import {
  useSaveSupportReplyDraft,
  useSendPreparedSupportReply,
} from "../../../hooks/use-support-mutations";
import { useSupportFailureRecovery } from "../../../hooks/use-support-failure-recovery";
import { useSupportMessages } from "../../../hooks/use-support-messages";
import { useSupportReplyDesk } from "../../../hooks/use-support-reply-desk";
import { isRichTextPayloadDirty } from "../../../lib/rich-text-dirty";
import {
  answeredBy,
  countingOwnReply,
  sameAddress,
  sameMessage,
  sameReply,
  startWriting,
  writingAfter,
} from "./reply-writing";

import type { ReplyTarget, Writing, Written } from "./reply-writing";
import type { SupportFailureKind } from "../../../hooks/use-support-failure-recovery";

import {
  isUnknownOutcome,
  RefusedWrite,
} from "@/features/mission-control/route-answer";

export type ReplyProblem = NonNullable<ReplyTarget["problem"]>;

type ReadyReview = Extract<SupportReplyReview, { ready: true }>;

export type EmailReplyAction = "send" | "draft" | "preview";

interface PreparedReply extends Written {
  review: SupportReplyReview;
}

interface ReadyReply extends Written {
  review: ReadyReview;
}

export type Attempt = (
  kind: SupportFailureKind,
  perform: () => Promise<void>,
  fallback: string,
) => Promise<void>;

export interface EmailReply {
  target: ReplyTarget;
  value: string;
  setValue: (value: string) => void;
  withSignature: boolean;
  setWithSignature: (withSignature: boolean) => void;
  isDirty: boolean;
  pendingAction: EmailReplyAction | null;
  isBlocked: boolean;
  problem: ReplyProblem | null;
  newerMessage: boolean;
  moved: { from: string | null; to: string } | null;
  keepWriting: () => void;
  changedElsewhere: boolean;
  loadStored: () => void;
  preview: {
    review: ReadyReview;
    needsCheck: boolean;
    isChanged: boolean;
  } | null;
  closePreview: () => void;
  openPreview: () => Promise<void>;
  saveDraft: () => Promise<void>;
  send: () => Promise<void>;
  confirm: () => Promise<void>;
}

export type EmailReplyState =
  | { status: "loading" }
  | { status: "record" }
  | { status: "failed"; retry: () => void }
  | { status: "email"; reply: EmailReply };

const QUEUED =
  "Reply queued. Its delivery status is shown in the conversation.";

const NEEDS_CONVERSATION =
  "This reply is not sent. Open its conversation to check it, then send it from there.";

const refusedReply = z.object({ code: z.string(), error: z.string() });

const storedBody = z
  .string()
  .transform((value) => z.json().parse(JSON.parse(value)));

function refusalOf(error: Error): ReplyProblem | null {
  const refused =
    error instanceof RefusedWrite
      ? refusedReply.safeParse(error.payload)
      : null;

  return refused?.success
    ? { code: refused.data.code, message: refused.data.error }
    : null;
}

const goesElsewhere = ({ answers, review }: ReadyReply) =>
  !sameAddress(answers.to, review.target.to);

export function useEmailReply({
  attempt,
  conversationId,
}: {
  attempt: Attempt;
  conversationId: string;
}): EmailReplyState {
  const desk = useSupportReplyDesk(conversationId);
  const open = desk.data?.enabled ? desk.data : undefined;
  const messages = useSupportMessages(open && conversationId);
  const storeDraft = useSaveSupportReplyDraft();
  const sendPrepared = useSendPreparedSupportReply();
  const failure = useSupportFailureRecovery();
  const [freshId, setFreshId] = React.useState(() => crypto.randomUUID());
  const [edited, setEdited] = React.useState<Writing | null>(null);
  const [submitted, setSubmitted] = React.useState<Written | null>(null);
  const [takenId, setTakenId] = React.useState<string | null>(null);
  const [changedId, setChangedId] = React.useState<string | null>(null);

  const [pendingAction, setPendingAction] =
    React.useState<EmailReplyAction | null>(null);

  const [refusal, setRefusal] = React.useState<ReplyProblem | null>(null);

  const [preview, setPreview] = React.useState<{
    ready: ReadyReply;
    needsCheck: boolean;
  } | null>(null);

  const prepared = React.useRef<PreparedReply | null>(null);
  const unconfirmed = React.useRef<Written | null>(null);
  const shown = React.useRef<Written | null>(null);
  const isShown = React.useRef(false);

  const current = open ? answeredBy(open.target) : null;

  const hasNewerThan = ({ answers }: Pick<Writing, "answers">) =>
    current !== null && answers !== null && !sameMessage(answers, current);

  const kept = edited ?? startWriting(freshId, open);

  const isInConversation =
    hasNewerThan(kept) &&
    messages.data.some(({ id }) => id === `msg-reply-${kept.draftId}`);

  const wasTaken = takenId === kept.draftId || isInConversation;

  const writing = wasTaken
    ? writingAfter(kept, submitted, freshId, open)
    : kept;

  const answers = writing.answers ?? current;
  let action = pendingAction;

  if (sendPrepared.isPending) {
    action = "send";
  } else if (storeDraft.isPending) {
    action ??= "draft";
  }

  const isOwnReplyCounted =
    action === "send" &&
    submitted?.draftId === writing.draftId &&
    !hasNewerThan({ answers: countingOwnReply(submitted.answers) });

  const newerMessage = hasNewerThan(writing) && !isOwnReplyCounted;

  const isFound = isInConversation && takenId !== kept.draftId && !action;

  const confirmLost = React.useEffectEvent(() => {
    const lost = failure.failure;

    if (
      lost?.kind === "send-reply" &&
      lost.conversationId === conversationId &&
      failure.clear()
    ) {
      toast.success(QUEUED);
    }
  });

  React.useEffect(() => {
    if (isFound) {
      confirmLost();
    }
  }, [isFound]);

  React.useEffect(() => {
    shown.current = answers && { ...writing, answers };
  });

  React.useEffect(() => {
    isShown.current = true;

    return () => {
      isShown.current = false;
    };
  }, []);

  if (desk.data?.enabled === false) {
    return { status: "record" };
  }

  if (!open || !answers) {
    return desk.isError
      ? {
          status: "failed",
          retry: () => {
            desk.refetch().catch(globalThis.reportError);
          },
        }
      : { status: "loading" };
  }

  const { target } = open;

  const hold = (next: Writing) => {
    setEdited((now) => (now?.draftId === next.draftId ? now : next));

    if (next.draftId === freshId) {
      setFreshId(crypto.randomUUID());
    }
  };

  const change = (next: Partial<Writing>) => {
    setRefusal(null);
    hold({ ...writing, answers });
    setEdited((now) => now && { ...now, ...next });
  };

  const startAgain = async () => {
    await desk.refetch();
    prepared.current = null;
    setEdited(null);
    setRefusal(null);
    setChangedId(null);
    setPreview(null);
  };

  const rememberSent = async <Answer>(
    draftId: string,
    answer: Promise<Answer>,
  ): Promise<Answer> => {
    try {
      return await answer;
    } catch (error) {
      if (error instanceof Error && refusalOf(error)?.code === "draft_sent") {
        await desk.refetch();
        setTakenId(draftId);
      }

      throw error;
    }
  };

  const save = async (written: Written): Promise<PreparedReply> => {
    const draft: z.input<typeof saveReplyDraftSchema> = {
      draftId: written.draftId,
      revision: written.revision,
      answersMessageId: written.answers.messageId,
      messagesSeen: written.answers.messagesSeen,
      fingerprint: written.answers.fingerprint,
      to: written.answers.to,
      body: storedBody.parse(written.value),
      withSignature: written.withSignature,
    };

    try {
      const saved = await rememberSent(
        written.draftId,
        storeDraft.mutateAsync({ conversationId, draft }),
      );

      unconfirmed.current = null;

      return {
        ...written,
        revision: saved.draft.revision,
        review: saved.review,
      };
    } catch (error) {
      unconfirmed.current = isUnknownOutcome(error) ? written : null;

      throw error;
    }
  };

  const store = async (): Promise<PreparedReply> => {
    const last = prepared.current;
    const lost = unconfirmed.current;
    let now = shown.current ?? { ...writing, answers };

    if (last?.review.ready && sameReply(last, now)) {
      return last;
    }

    hold(now);

    if (lost?.draftId === now.draftId && !sameReply(lost, now)) {
      const { revision } = await save(lost);
      now = { ...now, revision };
    }

    const next = await save(now);

    prepared.current = next;
    setEdited((latest) =>
      latest?.draftId === next.draftId
        ? { ...latest, answers: next.answers, revision: next.revision }
        : latest,
    );

    return next;
  };

  const submit = async (ready: ReadyReply, to: string) => {
    setSubmitted(ready);
    await rememberSent(
      ready.draftId,
      sendPrepared.mutateAsync({
        conversationId,
        answers: ready.answers,
        request: {
          draftId: ready.draftId,
          revision: ready.revision,
          digest: ready.review.digest,
          to,
        },
      }),
    );
    setTakenId(ready.draftId);
    toast.success(QUEUED);
  };

  const refuse = (problem: ReplyProblem) => {
    setPreview(null);
    setRefusal(problem);

    if (problem.code === "review_changed") {
      setChangedId(prepared.current?.draftId ?? null);
      prepared.current = null;
    }
  };

  const run = async (
    asked: EmailReplyAction,
    perform: () => Promise<void>,
    fallback: string,
  ) => {
    if (action) {
      return;
    }

    setPendingAction(asked);
    setRefusal(null);

    try {
      await attempt(
        asked === "send" ? "send-reply" : "save-draft",
        async () => {
          try {
            await perform();
          } catch (error) {
            const refused = error instanceof Error ? refusalOf(error) : null;

            if (!refused || !isShown.current) {
              throw error;
            }

            refuse(refused);
            await desk.refetch();
          }

          failure.clear();
        },
        fallback,
      );
    } finally {
      setPendingAction(null);
    }
  };

  const prepare = async (): Promise<ReadyReply | null> => {
    const stored = await store();

    if (stored.review.ready) {
      return { ...stored, review: stored.review };
    }

    if (!isShown.current) {
      throw new Error(NEEDS_CONVERSATION);
    }

    refuse(stored.review.problem);

    return null;
  };

  const show = (ready: ReadyReply, needsCheck: boolean) => {
    if (!isShown.current) {
      throw new Error(NEEDS_CONVERSATION);
    }

    setPreview({ ready, needsCheck });
  };

  const mustCheck = changedId === writing.draftId;
  const changedElsewhere = refusal?.code === "draft_changed";

  return {
    status: "email",
    reply: {
      target,
      value: writing.value,
      setValue: (value) => {
        if (value !== writing.value) {
          change({ value });
        }
      },
      withSignature: writing.withSignature,
      setWithSignature: (withSignature) => {
        change({ withSignature });
      },
      isDirty: isRichTextPayloadDirty(writing.value),
      pendingAction: action,
      problem: refusal ?? target.problem,
      isBlocked: target.problem !== null || newerMessage || changedElsewhere,
      newerMessage,
      moved:
        target.to !== null && !sameAddress(answers.to, target.to)
          ? { from: answers.to, to: target.to }
          : null,
      keepWriting: () => {
        change({ answers: { ...answeredBy(target), to: answers.to } });
      },
      changedElsewhere,
      loadStored: () => {
        startAgain().catch(globalThis.reportError);
      },
      preview:
        preview?.ready.draftId === writing.draftId
          ? {
              review: preview.ready.review,
              needsCheck: preview.needsCheck,
              isChanged:
                preview.ready.review.changed ||
                goesElsewhere(preview.ready) ||
                mustCheck,
            }
          : null,
      closePreview: () => {
        setPreview(null);
      },
      openPreview: () =>
        run(
          "preview",
          async () => {
            const ready = await prepare();

            if (ready) {
              show(ready, false);
            }
          },
          "Could not prepare the preview.",
        ),
      saveDraft: () =>
        run(
          "draft",
          async () => {
            await store();
            toast.success("Draft saved. Only you can see it.");
          },
          "Could not save the draft.",
        ),
      send: () => {
        let asked: ReadyReply | null = null;

        return run(
          "send",
          async () => {
            const ready = asked ?? (await prepare());

            if (!ready) {
              return;
            }

            const { to } = ready.answers;

            if (
              to === null ||
              ready.review.hasFields ||
              ready.review.changed ||
              goesElsewhere(ready) ||
              mustCheck
            ) {
              show(ready, true);

              return;
            }

            asked = ready;
            await submit(ready, to);
          },
          "Could not send the reply.",
        );
      },
      confirm: async () => {
        if (preview) {
          await run(
            "send",
            () => submit(preview.ready, preview.ready.review.target.to),
            "Could not send the reply.",
          );
        }
      },
    },
  };
}
