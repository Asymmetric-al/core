"use client";

import { pictureUse } from "@asym/api/cms/media/picture-use";
import type { PictureAnswer } from "@asym/api/cms/media/picture-use";
import { withAppBasePath } from "@asym/database/app-base-path";
import { useDocumentScope } from "@asym/database/document-scope";
import { Button } from "@asym/ui/components/shadcn/button";
import { useAuth } from "@payloadcms/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId } from "react";
import { z } from "zod";

import { runDetached } from "../../../../lib/detached";
import { isJsonBodyRecord } from "../../../../lib/value-guards";
import { PictureRow } from "./PictureRow";

async function send<T>(
  schema: z.ZodType<T>,
  body: PictureAnswer | { assetIds: string[]; siteId: string | null },
  signal?: AbortSignal,
): Promise<T> {
  const reply = await fetch(
    withAppBasePath("/web-studio/api/web-studio/media/answers"),
    {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      signal,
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
    throw new Error("We couldn’t check this picture. Try again.");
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
      send(z.array(pictureUse).min(1), { assetIds: [assetId], siteId }, signal),
    retry: false,
  });

  async function save(answer: PictureAnswer) {
    try {
      return await send(pictureUse, answer);
    } finally {
      await cache.invalidateQueries({ queryKey: [...key, assetId] });
    }
  }

  return (
    <section
      aria-labelledby={title}
      className="grid min-w-0 gap-4 rounded-xl border bg-card p-4 text-card-foreground"
    >
      <h3 id={title} className="text-base font-semibold">
        Where this picture may be shown
      </h3>
      {answers.isPending && <p role="status">Checking this picture…</p>}
      {answers.isError ? (
        <div className="grid justify-items-start gap-2">
          <p role="alert">We couldn’t check this picture.</p>
          <Button
            type="button"
            variant="outline"
            onClick={() => runDetached(answers.refetch())}
          >
            Try again
          </Button>
        </div>
      ) : (
        answers.data?.map((item) => (
          <PictureRow
            key={item.siteId}
            use={item}
            website={
              !siteId && answers.data.length === 1
                ? "your website"
                : item.website
            }
            canPublish={isJsonBodyRecord(user) && user.canPublish === true}
            choose={choose}
            save={save}
          />
        ))
      )}
    </section>
  );
}
