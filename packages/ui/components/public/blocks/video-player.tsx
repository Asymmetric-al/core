"use client";

import { videoUrls } from "@asym/database/cms-video";
import type { CmsVideo } from "@asym/database/cms-video";
import { useState } from "react";

import { Button } from "../../shadcn/button";

function focusPlayer(frame: HTMLIFrameElement | null) {
  frame?.focus();
}

export function VideoPlayer({ video }: { video: CmsVideo }) {
  const [loaded, setLoaded] = useState(false);
  const { name, embed, watch } = videoUrls(video);
  const title = video.children[0].text;

  return (
    <figure className="not-prose flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-card p-4 wrap-anywhere">
      <figcaption className="text-lg font-semibold" dir="auto">
        {title}
      </figcaption>
      {loaded ? (
        <iframe
          ref={focusPlayer}
          src={embed}
          title={title}
          className="aspect-video w-full rounded-md border-0"
          // oxlint-disable-next-line react/iframe-missing-sandbox -- AL-1361: YouTube and Vimeo stay empty without their own origin, and the address is always one of these two, never the site's own.
          sandbox="allow-scripts allow-same-origin allow-presentation"
          allow="fullscreen; picture-in-picture"
          referrerPolicy="origin"
          allowFullScreen
        />
      ) : (
        <div className="flex flex-col items-start gap-3">
          <p className="text-sm text-muted-foreground">
            When you play this video, {name} receives data about your visit.
          </p>
          <Button
            type="button"
            aria-label={`Play video: ${title}`}
            onClick={() => setLoaded(true)}
            className="noscript:hidden"
          >
            Play video
          </Button>
        </div>
      )}
      <a
        className="w-fit underline underline-offset-4"
        aria-label={`Watch on ${name}: ${title}`}
        href={watch}
        rel="noreferrer noopener"
      >
        Watch on {name}
      </a>
    </figure>
  );
}
