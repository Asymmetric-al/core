"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import { Input } from "@asym/ui/components/shadcn/input";
import { Label } from "@asym/ui/components/shadcn/label";
import { useEffect, useId, useRef, useState } from "react";

import { imageSize, MEDIA_UPLOAD_TYPES } from "./media-upload";

import type { MediaDetails, RecoveryEntry } from "./media-upload";

const states = {
  waiting: "Waiting for your image",
  uploaded: "Your image arrived",
  ready: "Ready to add to the library",
  added: "Added to the library",
  conflict: "The library has different details",
  contained: "This image is unavailable",
  deleted: "This upload was stopped",
  expired: "The 24 hours for sending this image have passed",
  unknown: "We can’t check this upload right now.",
  failed: "We couldn’t use this image",
};

const reasons = {
  type: "The image type doesn’t match the file you chose.",
  size: "The image size doesn’t match the file you chose.",
  source: "We received a different file.",
  invalid:
    "Choose a still JPEG, PNG or WebP image up to 15 MB and 25 megapixels.",
  abandoned: "The image won’t be added.",
};

function actionLabel(status: RecoveryEntry["status"]) {
  if (status === "waiting") {
    return "Send again";
  }

  if (status === "added") {
    return "Confirm addition";
  }

  return status === "conflict" ? "Keep library details" : "Finish adding";
}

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
  busy,
  continueUpload,
  stop,
  check,
}: {
  item: RecoveryEntry;
  retainedFile?: File | null;
  busy: boolean;
  continueUpload: (details: MediaDetails, file: File | null) => void;
  stop: () => void;
  check: () => void;
}) {
  const label = useId();
  const fileId = useId();
  const [chosen, setChosen] = useState<File | null>(null);
  const [alt, setAlt] = useState("");
  const [confirm, setConfirm] = useState(false);
  const file = chosen ?? retainedFile ?? null;
  const waiting = item.status === "waiting";
  const stopped = item.status === "deleted" && item.reason !== "abandoned";

  const canContinue =
    waiting || item.status === "uploaded" || item.next === "library";

  const canStop = !!item.operationId && (waiting || item.status === "uploaded");
  const title = stopped ? "This image was deleted" : states[item.status];

  const input = useRef<HTMLInputElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const stopButton = useRef<HTMLButtonElement>(null);
  const proceed = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const previous = useRef({ confirm, status: item.status, retainedFile });

  useEffect(() => {
    if (
      previous.current.status !== item.status ||
      (previous.current.retainedFile && !retainedFile)
    ) {
      (input.current ?? proceed.current ?? heading.current)?.focus();
    } else if (previous.current.confirm !== confirm) {
      (confirm ? keep : stopButton).current?.focus();
    }

    previous.current = { confirm, status: item.status, retainedFile };
  }, [confirm, item.status, retainedFile]);

  const details = item.details ?? {
    alt: alt.trim(),
    credit: null,
    folder: null,
  };

  return (
    <section
      aria-labelledby={label}
      className="flex min-w-0 flex-col gap-2 rounded-lg border p-3 text-sm"
    >
      <div role="status">
        <h3 id={label} ref={heading} tabIndex={-1} className="font-medium">
          {title}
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
      {item.reason ? <p>{reasons[item.reason]}</p> : null}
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
            maxLength={500}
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
            {actionLabel(item.status)}
          </Button>
        ) : null}
        {item.status === "unknown" ? (
          <Button type="button" disabled={busy} onClick={check}>
            Check again
          </Button>
        ) : null}
        {canStop && !confirm ? (
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            ref={stopButton}
            onClick={() => setConfirm(true)}
          >
            Stop upload
          </Button>
        ) : null}
        {confirm && canStop ? (
          <>
            <p>
              Stop this upload? You’ll need to start over to add this image.
            </p>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              ref={keep}
              onClick={() => setConfirm(false)}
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
