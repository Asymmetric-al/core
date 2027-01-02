"use client";

import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { pictureUse } from "@asym/api/cms/media/picture-use";
import type {
  PictureAnswer,
  PictureUse,
} from "@asym/api/cms/media/picture-use";
import { withAppBasePath } from "@asym/database/app-base-path";
import { useDocumentScope } from "@asym/database/document-scope";
import { Button } from "@asym/ui/components/shadcn/button";
import { Card, CardContent } from "@asym/ui/components/shadcn/card";
import { useLoadRetry } from "@asym/ui/hooks";
import { useAuth } from "@payloadcms/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useRef } from "react";
import { z } from "zod";

import { isJsonBodyRecord } from "../../../../lib/value-guards";
import { PictureRow } from "./PictureRow";

async function send<T>(
  schema: z.ZodType<T>,
  body: PictureAnswer | { assetIds: string[]; siteId: string | null },
  unconfirmed: string,
  signal?: AbortSignal,
): Promise<T> {
  const limit = AbortSignal.timeout(budgetLimit("picture.answerRequestTime"));

  const reply = await fetch(
    withAppBasePath("/web-studio/api/web-studio/media/answers"),
    {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      signal: signal ? AbortSignal.any([signal, limit]) : limit,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  ).catch(() => null);

  if (reply?.status === 409) {
    throw new Error(
      "The answers changed. Cancel and review the latest answers before trying again.",
    );
  }

  const result = reply?.ok
    ? schema.safeParse(await reply.json().catch(() => null))
    : null;

  if (!result?.success) {
    throw new Error(unconfirmed);
  }

  return result.data;
}

export function PicturePanel({
  assetId,
  siteId = null,
  choose,
}: {
  assetId: string;
  siteId?: string | null;
  choose?: () => void;
}) {
  const title = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  const { user } = useAuth();
  const scope = useDocumentScope();
  const cache = useQueryClient();

  const key = [
    "web-studio",
    "picture-answers",
    scope?.tenantId,
    scope?.assignmentId,
  ];

  const answers = useQuery({
    queryKey: [...key, assetId, siteId],
    queryFn: ({ signal }) =>
      send(
        z.array(pictureUse).min(1),
        { assetIds: [assetId], siteId },
        "We couldn’t check this picture.",
        signal,
      ),
    retry: false,
  });

  const { failureView, ...readAgain } = useLoadRetry({
    retryRef: retryButton,
    error: answers.error,
    loading: answers.isFetching,
    onRetry: answers.refetch,
    landing: () => heading.current,
  });

  async function save(answer: PictureAnswer) {
    const uses = { queryKey: [...key, assetId] };

    try {
      const saved = await send(
        pictureUse,
        answer,
        answer.action === "withdraw"
          ? "We couldn’t confirm the withdrawal. This picture may still be public. Try again."
          : "We couldn’t confirm that your answers were saved. Try again.",
      );

      cache.setQueriesData<PictureUse[]>(uses, (known) =>
        known?.map((use) => (use.siteId === saved.siteId ? saved : use)),
      );
      await cache.invalidateQueries(uses);

      return saved;
    } catch (error) {
      await cache.invalidateQueries(uses);

      const read = cache.getQueryState<PictureUse[]>([...key, assetId, siteId]);

      const now =
        read?.status === "success" && !read.isInvalidated
          ? read.data?.find((use) => use.siteId === answer.siteId)
          : undefined;

      if (
        answer.action === "withdraw" &&
        now?.reason === "withdrawn" &&
        (answer.reason !== "safety" || now.safetyWithdrawal)
      ) {
        return now;
      }

      throw error;
    }
  }

  return (
    <section aria-labelledby={title} className="min-w-0">
      <Card>
        <CardContent className="grid min-w-0 gap-4">
          <h3
            ref={heading}
            id={title}
            tabIndex={-1}
            className="text-base font-semibold outline-none"
          >
            Where this picture may be shown
          </h3>
          {answers.isPending && !readAgain.error ? (
            <p role="status">Checking this picture…</p>
          ) : null}
          {readAgain.error ? (
            <div ref={failureView} className="grid justify-items-start gap-2">
              <p key={readAgain.failedRetries} role="alert">
                {answers.data
                  ? "We couldn’t read the latest answers."
                  : "We couldn’t check this picture."}
              </p>
              <Button
                ref={retryButton}
                type="button"
                variant="outline"
                disabled={readAgain.retrying}
                focusableWhenDisabled
                onClick={readAgain.retry}
              >
                {readAgain.retrying ? "Trying again…" : "Try again"}
              </Button>
            </div>
          ) : null}
          {answers.data?.map((item) => (
            <PictureRow
              key={item.siteId}
              use={item}
              website={
                !siteId && answers.data.length === 1
                  ? "your website"
                  : item.website
              }
              canPublish={isJsonBodyRecord(user) && user.canPublish === true}
              choose={answers.isError ? undefined : choose}
              save={save}
            />
          ))}
        </CardContent>
      </Card>
    </section>
  );
}
