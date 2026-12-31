import { postedChangeEffectSchema } from "@asym/api/admin/contribution-operations/types";
import type {
  ContributionSourceSurface,
  PostedChangeAction,
  PostedChangeEffect,
} from "@asym/api/admin/contribution-operations/types";
import { useDocumentScope } from "@asym/database/document-scope";
import { useDebouncedValue } from "@asym/database/hooks";
import { ownApiFetch } from "@asym/database/own-api";
import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { z } from "zod";

import {
  donorConsequence,
  entryPointSentence,
} from "./posted-change-consequence";
import { runDetached } from "../_lib/route-guards";

const endpoint = "/api/admin/contribution-operations/posted-changes/preview";
const TYPING_PAUSE_MS = 250;

export type PostedChangeProposal =
  | { amountCents: number }
  | { fundId: string; lineId: string | undefined }
  | { designation: string; lineId: string | undefined }
  | { anonymous: boolean }
  | { importedVoid?: true };

export type PostedChangeQuestion = {
  giftId: string;
  revision: number | undefined;
} & (
  | { requestId: string }
  | { action: PostedChangeAction; proposal: PostedChangeProposal }
);

export type PostedChangeAnswer = { again: () => void; renew: () => void } & (
  | { state: "idle" | "loading" | "unavailable" }
  | { state: "refused"; message: string }
  | { state: "ready"; effect: PostedChangeEffect; version: string }
);

interface EffectNoticeProps {
  answer: PostedChangeAnswer;
  title: string;
  note?: string;
  refusedNote?: string;
  idleText?: string;
  sourceSurface: ContributionSourceSurface | undefined;
  onRetry: () => void;
}

const refusalSchema = z.object({ error: z.string().min(1) });

class PostedChangeRefusalError extends Error {
  override name = "PostedChangeRefusalError";
}

async function readEffect(
  body: string,
  signal: AbortSignal,
): Promise<PostedChangeEffect> {
  const response = await ownApiFetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
    signal,
  });

  const data: unknown = await response.json().catch(() => null);

  if (response.status === 400 || response.status === 409) {
    const refusal = refusalSchema.safeParse(data);

    if (refusal.success) {
      throw new PostedChangeRefusalError(refusal.data.error);
    }
  }

  if (!response.ok) {
    throw new Error("Could not read what the donor will see.");
  }

  return postedChangeEffectSchema.parse(data);
}

export function usePostedChangeEffect(
  question: PostedChangeQuestion | null,
): PostedChangeAnswer {
  const queryClient = useQueryClient();
  const scope = useDocumentScope();
  const asked = question ? JSON.stringify(question) : null;
  const settled = useDebouncedValue(asked, TYPING_PAUSE_MS);
  const known = question?.revision !== undefined;
  const enabled = known && asked === settled;

  const queryKey = [
    "posted-gift-change-effect",
    scope?.tenantId,
    scope?.userId,
    scope?.assignmentId,
    asked,
  ];

  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => readEffect(asked ?? "", signal),
    enabled,
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });

  const retries = {
    again: () => {
      runDetached(query.refetch());
    },
    renew: () => {
      runDetached(queryClient.resetQueries({ queryKey, exact: true }));
    },
  };

  if (!question) {
    return { state: "idle", ...retries };
  }

  if (!known) {
    return { state: "unavailable", ...retries };
  }

  if (query.error instanceof PostedChangeRefusalError) {
    return { state: "refused", message: query.error.message, ...retries };
  }

  if (query.isError) {
    return { state: "unavailable", ...retries };
  }

  if (!query.data) {
    return { state: "loading", ...retries };
  }

  const answersQuestion =
    query.data.giftId === question.giftId &&
    query.data.revision === question.revision &&
    (!("action" in question) || query.data.action === question.action);

  return answersQuestion
    ? {
        state: "ready",
        effect: query.data,
        version: query.data.version,
        ...retries,
      }
    : { state: "unavailable", ...retries };
}

function EffectSentences({
  answer,
  title,
  note,
  refusedNote,
  idleText,
  sourceSurface,
  onRetry,
}: EffectNoticeProps) {
  if (answer.state === "idle") {
    return idleText ? (
      <p className="text-sm text-muted-foreground">{idleText}</p>
    ) : null;
  }

  if (answer.state === "loading") {
    return (
      <p className="text-sm text-muted-foreground">
        Checking what the donor will see…
      </p>
    );
  }

  if (answer.state === "ready") {
    const { history, receipt, later } = donorConsequence(answer.effect);
    const entryPoint = entryPointSentence(sourceSurface);

    return (
      <Alert role="note">
        <AlertDescription>
          <strong>{title}</strong>
          {history.map((sentence, index) => (
            <p key={`${index}:${sentence}`}>{sentence}</p>
          ))}
          <p>{receipt}</p>
          {later && <p>{later}</p>}
          {note && <p>{note}</p>}
          {entryPoint && <p>{entryPoint}</p>}
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <Alert role="note">
      <AlertDescription>
        <p>
          {answer.state === "refused"
            ? answer.message
            : "What the donor will see can’t be shown right now, so you can’t confirm this yet."}
        </p>
        {answer.state === "refused" && refusedNote && <p>{refusedNote}</p>}
        <Button
          variant="link"
          type="button"
          onClick={() => {
            onRetry();
            answer.again();
          }}
        >
          Try again
        </Button>
      </AlertDescription>
    </Alert>
  );
}

export function PostedChangeEffectNotice({
  id,
  onRetry,
  ...notice
}: EffectNoticeProps & { id: string }) {
  const region = useRef<HTMLDivElement>(null);

  return (
    <div
      ref={region}
      id={id}
      aria-live="polite"
      tabIndex={-1}
      className="rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <EffectSentences
        {...notice}
        onRetry={() => {
          region.current?.focus();
          onRetry();
        }}
      />
    </div>
  );
}
