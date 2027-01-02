"use client";

import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { Button } from "@asym/ui/components/shadcn/button";
import { Input } from "@asym/ui/components/shadcn/input";
import { Label } from "@asym/ui/components/shadcn/label";
import { useId, useLayoutEffect, useRef, useState } from "react";

import {
  imageSize,
  MEDIA_UPLOAD_MAX_MEGAPIXELS,
  MEDIA_UPLOAD_TYPES,
  preparingSince,
} from "./media-upload";

import type { MediaDetails, RecoveryEntry } from "./media-upload";

const states = {
  preparing: "Checking the uploaded image…",
  delayed: "This is taking longer than usual.",
  retry: "Something went wrong on our side",
  support: "This keeps failing on our side",
  waiting: "Waiting for your image",
  uploaded: "Your image arrived",
  ready: "Ready to add to the library",
  added: "Added to the library",
  conflict: "The library has different details",
  contained: "This image is unavailable",
  deleted: "This upload was stopped",
  expired: `The ${budgetLimit("picture.resumeHours")} hours for sending this image have passed`,
  unknown: "We can’t check this upload right now.",
  failed: "We couldn’t use this image",
};

const reasons = {
  type: "The image type doesn’t match the file you chose.",
  size: "The image size doesn’t match the file you chose.",
  output_size:
    "This picture is too large after we prepare it. Choose a smaller one.",
  source: "We received a different file.",
  invalid: "The file may be incomplete or damaged.",
  unsupported: "We can only use JPEG, PNG or WebP pictures.",
  pixels: `This picture has more than ${MEDIA_UPLOAD_MAX_MEGAPIXELS} million pixels.`,
  animated: "We can’t use moving pictures. Choose a still picture.",
  service: null,
  abandoned: "The image won’t be added.",
};

const actions: Partial<Record<RecoveryEntry["status"], string>> = {
  delayed: "Check again",
  retry: "Try again",
  waiting: "Send again",
  added: "Confirm addition",
  conflict: "Keep library details",
};

function DetailText({ details }: { details: MediaDetails }) {
  return (
    <p className="wrap-anywhere">
      {[details.alt, details.credit, details.folder]
        .filter(Boolean)
        .join(" · ")}
    </p>
  );
}

export function UploadRecovery({
  item,
  retainedFile,
  active,
  busy,
  continueUpload,
  stop,
  check,
}: {
  item: RecoveryEntry;
  retainedFile?: File | null;
  busy: boolean;
  active: boolean;
  continueUpload: (details: MediaDetails, file: File | null) => void;
  stop: () => void;
  check: () => void;
}) {
  const label = useId();
  const fileId = useId();
  const [chosen, setChosen] = useState<File | null>(null);
  const [alt, setAlt] = useState("");
  const [askedToStop, setAskedToStop] = useState(false);
  const file = chosen ?? retainedFile ?? null;
  const waiting = item.status === "waiting";
  const stopped = item.status === "deleted" && item.reason !== "abandoned";

  const canContinue =
    waiting || item.next === "finish" || item.next === "library";

  const canStop = !!item.operationId && (waiting || item.status === "uploaded");
  const confirm = askedToStop && canStop;

  const title = stopped ? "This image was deleted" : states[item.status];

  const input = useRef<HTMLInputElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const stopButton = useRef<HTMLButtonElement>(null);
  const proceed = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const card = useRef<HTMLElement>(null);

  const previous = useRef({
    confirm,
    status: item.status,
    retainedFile,
    active: !!retainedFile,
  });

  useLayoutEffect(() => {
    const focused = document.activeElement;

    const isBusyElsewhere =
      focused?.matches("a, button, input") === true &&
      card.current?.contains(focused) !== true;

    if (
      (previous.current.active && !busy) ||
      (previous.current.status !== item.status && !isBusyElsewhere) ||
      (previous.current.retainedFile && !retainedFile)
    ) {
      (input.current ?? proceed.current ?? heading.current)?.focus();
    } else if (previous.current.confirm !== confirm) {
      (confirm ? keep : stopButton).current?.focus();
    }

    previous.current = { confirm, status: item.status, retainedFile, active };
  }, [active, busy, confirm, item.status, retainedFile]);

  const details = item.details ?? {
    alt: alt.trim(),
    credit: null,
    folder: null,
  };

  return (
    <section
      ref={card}
      aria-labelledby={label}
      className="flex min-w-0 flex-col gap-2 rounded-lg border p-3 text-sm"
    >
      <div role="status">
        <h3 id={label} ref={heading} tabIndex={-1} className="font-medium">
          {item.status === "preparing" && item.since
            ? preparingSince(item.since)
            : title}
        </h3>
      </div>
      {item.details ? <DetailText details={item.details} /> : null}
      {item.status === "conflict" && item.saved ? (
        <>
          <p>In the library</p>
          <DetailText details={item.saved} />
          <p>Nothing was replaced.</p>
        </>
      ) : null}
      <p className="text-muted-foreground">
        {new Date(item.startedAt).toLocaleString()} ·{" "}
        {item.mimeType.slice(6).toUpperCase()} · {imageSize(item.byteSize)}
      </p>
      {item.reason && reasons[item.reason] ? (
        <p>{reasons[item.reason]}</p>
      ) : null}
      {item.status === "retry" ? (
        <p>
          Your picture is still here. You can try again without sending it
          again.
        </p>
      ) : null}
      {item.status === "support" ? (
        <p className="wrap-anywhere">
          We need to help. Contact support and give them this reference.{" "}
          {item.assetId}
        </p>
      ) : null}
      {item.status === "preparing" ? (
        <p>We’re making the sizes for your website. You can come back later.</p>
      ) : null}
      {waiting ? (
        <>
          <p>
            Sending starts again from the beginning. You’ll keep the same image
            in the library.
          </p>
          {retainedFile ? null : (
            <>
              <Label htmlFor={fileId}>Choose the original image</Label>
              <Input
                id={fileId}
                ref={input}
                disabled={busy}
                type="file"
                accept={MEDIA_UPLOAD_TYPES.join(",")}
                onChange={(event) =>
                  setChosen(event.currentTarget.files?.[0] ?? null)
                }
              />
            </>
          )}
        </>
      ) : null}
      {canStop && item.resumeUntil ? (
        <p>Continue by {new Date(item.resumeUntil).toLocaleString()}.</p>
      ) : null}
      {item.status === "ready" && !item.details ? (
        <>
          <Label htmlFor={fileId}>Alt text for this image</Label>
          <Input
            id={fileId}
            ref={input}
            disabled={busy}
            value={alt}
            maxLength={budgetLimit("picture.textCharacters")}
            onChange={(event) => setAlt(event.currentTarget.value)}
          />
        </>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {canContinue && !confirm ? (
          <Button
            type="button"
            disabled={busy || !details.alt || (waiting && !file)}
            ref={proceed}
            aria-describedby={label}
            onClick={() => continueUpload(details, file)}
          >
            {actions[item.status] ?? "Finish adding"}
          </Button>
        ) : null}
        {item.status === "unknown" || item.status === "preparing" ? (
          <Button type="button" ref={proceed} disabled={busy} onClick={check}>
            Check again
          </Button>
        ) : null}
        {canStop && !confirm ? (
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            ref={stopButton}
            onClick={() => setAskedToStop(true)}
          >
            Stop upload
          </Button>
        ) : null}
        {confirm ? (
          <>
            <p>
              Stop this upload? You’ll need to start over to add this image.
            </p>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              ref={keep}
              onClick={() => setAskedToStop(false)}
            >
              Keep upload
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={busy}
              onClick={stop}
            >
              Yes, stop upload
            </Button>
          </>
        ) : null}
      </div>
    </section>
  );
}
