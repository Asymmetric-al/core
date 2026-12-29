import "server-only";

import { renderPageProse } from "@asym/ui/components/public/blocks";
import type {
  PublicBlockSurface,
  renderPublicBlocks,
} from "@asym/ui/components/public/blocks";
import type { ReactNode } from "react";

import { isJsonBodyRecord } from "@/lib/value-guards";
import type { buildWebStudioPreviewModel } from "@/src/cms/preview/authenticated-preview";

export function PreviewDocument({
  preview,
  surface,
  renderBlocks,
  children,
}: {
  preview: ReturnType<typeof buildWebStudioPreviewModel>;
  surface: PublicBlockSurface;
  renderBlocks: typeof renderPublicBlocks;
  children: ReactNode;
}) {
  const content = isJsonBodyRecord(preview.content) ? preview.content : null;

  const renderedContent = renderPageProse(
    content,
    preview.id,
    surface.renderVideo,
  );

  const renderedBlocks = renderBlocks(preview.layout, {
    keyPrefix: preview.id,
    preview: true,
    surface,
  });

  const renderedLayout = renderedBlocks.length ? (
    <div className="space-y-4">{renderedBlocks}</div>
  ) : null;

  return (
    <main className="min-h-dvh bg-background text-foreground">
      {children}
      <article className="mx-auto w-full max-w-5xl px-4 py-10 sm:px-6">
        {preview.summary ? (
          <p className="mb-8 max-w-3xl text-lg text-muted-foreground">
            {preview.summary}
          </p>
        ) : null}

        <div className="space-y-6">
          {renderedLayout}

          {renderedContent ? (
            <section className="prose prose-zinc max-w-none rounded-lg border border-border bg-card p-6">
              {renderedContent}
            </section>
          ) : null}

          {preview.bodyNotice ? (
            <p className="text-sm text-muted-foreground">
              {preview.bodyNotice}
            </p>
          ) : null}

          {!renderedLayout && !renderedContent && !preview.bodyNotice ? (
            <section className="rounded-lg border border-border bg-card p-6">
              <p className="text-muted-foreground text-sm">
                This draft has no previewable rich-text or layout content yet.
              </p>
            </section>
          ) : null}
        </div>
      </article>
    </main>
  );
}
