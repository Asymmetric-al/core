"use client";

import {
  createFileInputController,
  FileInput,
  FileInputDropzone,
  FileInputTrigger,
} from "@ui-sdk/react/file-input";
import {
  ArrowUpFromLineIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  FileIcon,
  UploadIcon,
  UnplugIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { cn } from "@asym/ui/lib/utils";

import { useStatusAnnouncer } from "./status-announcer";
import { runDetached } from "../../lib/detached";
import { Button } from "../shadcn/button";
import { buttonVariants } from "../shadcn/button-variants";
import { FieldError } from "../shadcn/field";
import { Progress } from "../shadcn/progress";

import type { AnnounceStatus } from "./status-announcer";

export type FileTransferProgress = {
  receivedBytes: number;
  totalBytes: number;
};

export type FileTransferPort = {
  transfer: (
    file: File,
    options: {
      signal: AbortSignal;
      onProgress: (progress: FileTransferProgress) => void;
      onConnectionLost: () => void;
    },
  ) => Promise<void>;
};

export type FileTransferWords = {
  progressLabel: string;
  resume: (cause: unknown) => string | null;
  moving: (progress: FileTransferProgress) => string;
  disconnected: (progress: FileTransferProgress) => string;
  reconnected: (progress: FileTransferProgress) => string;
  finished: (progress: FileTransferProgress) => string;
  failed: (cause: unknown) => string;
};

export type FileTransfer = {
  port: FileTransferPort;
  words: FileTransferWords;
};

export type FileRefusal = {
  fileName: string;
  fileSize: number;
  reasons: readonly string[];
};

export type FileDropZoneWords = {
  accepted: string;
  limits: string;
  drop: string;
  choose: string;
  replace: string;
  remove: string;
  chosen: (fileName: string) => string;
  removed: (fileName: string) => string;
  refused: (
    refusals: readonly FileRefusal[],
    isAnotherTaken: boolean,
  ) => string;
};

type TransferStatus = {
  state: "moving" | "disconnected" | "finished" | "failed";
  progress: FileTransferProgress;
  text: string;
  resume: string | null;
};

type Attempt = {
  file: File;
  progress: FileTransferProgress;
  controller: AbortController;
  disconnected: string | null;
};

const STATUS_ICONS = {
  moving: ArrowUpFromLineIcon,
  disconnected: UnplugIcon,
  finished: CircleCheckIcon,
  failed: CircleAlertIcon,
} as const;

const STATUS_ICON_COLORS = {
  moving: "text-info",
  disconnected: "text-warning",
  finished: "text-success",
  failed: "text-destructive",
} as const;

function percentOf({ receivedBytes, totalBytes }: FileTransferProgress) {
  if (totalBytes <= 0) {
    return 0;
  }

  return Math.min(
    100,
    Math.max(0, Math.floor((receivedBytes / totalBytes) * 100) || 0),
  );
}

function useFileTransfer(
  transfer: FileTransfer | undefined,
  announce: AnnounceStatus,
) {
  const [status, setStatus] = useState<TransferStatus | null>(null);
  const latest = useRef(transfer);
  const attempt = useRef<Attempt | null>(null);

  useEffect(() => {
    latest.current = transfer;
  }, [transfer]);

  const run = async (file: File, from: FileTransferProgress) => {
    const current = latest.current;
    announce("");
    attempt.current?.controller.abort();
    attempt.current = null;

    if (!current) {
      return;
    }

    const { port, words } = current;

    const running: Attempt = {
      file,
      progress: from,
      controller: new AbortController(),
      disconnected: null,
    };

    const isCurrent = () =>
      attempt.current === running && !running.controller.signal.aborted;

    const show = (
      state: TransferStatus["state"],
      text: string,
      resume: string | null = null,
    ) => {
      setStatus({ state, progress: running.progress, text, resume });
    };

    attempt.current = running;
    show("moving", words.moving(from));

    try {
      await port.transfer(file, {
        signal: running.controller.signal,
        onProgress: (progress) => {
          if (!isCurrent()) {
            return;
          }

          running.progress = progress;
          show("moving", words.moving(progress));

          if (running.disconnected !== null) {
            running.disconnected = null;
            announce(words.reconnected(progress));
          }
        },
        onConnectionLost: () => {
          if (!isCurrent()) {
            return;
          }

          const text = words.disconnected(running.progress);

          if (running.disconnected === text) {
            return;
          }

          running.disconnected = text;
          show("disconnected", text);
          announce(text);
        },
      });

      if (!isCurrent()) {
        return;
      }

      attempt.current = null;
      const { totalBytes } = running.progress;
      running.progress = { receivedBytes: totalBytes, totalBytes };
      const text = words.finished(running.progress);
      show("finished", text);
      announce(text);
    } catch (error) {
      if (!isCurrent()) {
        return;
      }

      attempt.current = null;
      const text = words.failed(error);
      show("failed", text, words.resume(error));
      announce(text);
    }
  };

  const latestRun = useRef(run);

  useEffect(() => {
    latestRun.current = run;
  });

  useEffect(() => {
    const stopped = attempt.current;

    if (stopped) {
      runDetached(latestRun.current(stopped.file, stopped.progress));
    }

    return () => {
      attempt.current?.controller.abort();
    };
  }, []);

  return {
    status,
    start: (file: File) => {
      runDetached(run(file, { receivedBytes: 0, totalBytes: file.size }));
    },
    resume: (file: File) => {
      if (status) {
        runDetached(run(file, status.progress));
      }
    },
    stop: () => {
      attempt.current?.controller.abort();
      attempt.current = null;
      setStatus(null);
    },
  };
}

function TransferView({
  status,
  words,
  onResume,
}: {
  status: TransferStatus;
  words: FileTransferWords;
  onResume: () => void;
}) {
  const view = useRef<HTMLDivElement>(null);
  const Icon = STATUS_ICONS[status.state];

  return (
    <div
      ref={view}
      role="group"
      aria-label={words.progressLabel}
      tabIndex={-1}
      data-slot="file-drop-zone-transfer"
      data-state={status.state}
      className="flex flex-col gap-2 rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <Progress
        aria-label={words.progressLabel}
        value={status.state === "finished" ? 100 : percentOf(status.progress)}
      />
      <p className="flex min-w-0 items-center gap-2 text-sm">
        <Icon
          aria-hidden="true"
          className={cn("size-4 shrink-0", STATUS_ICON_COLORS[status.state])}
        />
        <span className="min-w-0 wrap-anywhere">{status.text}</span>
      </p>
      {status.resume ? (
        <Button
          type="button"
          variant="outline"
          size="multiline"
          className="self-start"
          onClick={() => {
            view.current?.focus();
            onResume();
          }}
        >
          {status.resume}
        </Button>
      ) : null}
    </div>
  );
}

type FileDropZoneName =
  | { "aria-label": string; "aria-labelledby"?: never }
  | { "aria-label"?: never; "aria-labelledby": string };

export type FileDropZoneProps = FileDropZoneName & {
  words: FileDropZoneWords;
  accept?: readonly string[];
  minSize?: number;
  maxSize?: number;
  name?: string;
  transfer?: FileTransfer;
  onFileChange?: (file: File | null) => void;
  shownFileName?: string;
  className?: string;
};

export function FileDropZone({
  words,
  accept,
  minSize,
  maxSize,
  name,
  transfer,
  onFileChange,
  shownFileName,
  className,
  ...label
}: FileDropZoneProps) {
  const id = useId();
  const [controller] = useState(createFileInputController);
  const trigger = useRef<HTMLButtonElement>(null);
  const announce = useStatusAnnouncer();
  const { status, start, resume, stop } = useFileTransfer(transfer, announce);
  const [file, setFile] = useState<File | null>(null);
  const isTaken = useRef(false);
  const [refusal, setRefusal] = useState({ turn: 0, text: "" });

  const changeFile = (next: File | null) => {
    stop();
    setFile(next);
    setRefusal(({ turn }) => ({ turn, text: "" }));

    if (next) {
      announce(words.chosen(next.name));
      start(next);
    } else if (file) {
      announce(words.removed(file.name));
    }

    onFileChange?.(next);
  };

  return (
    <FileInput
      {...label}
      role="group"
      data-agent-hidden=""
      className={cn("flex w-full min-w-0 flex-col gap-3", className)}
      controller={controller}
      value={file ? [file] : []}
      accept={accept}
      minSize={minSize}
      maxSize={maxSize}
      name={name}
      announcement={() => null}
      onValueChange={([next]) => {
        isTaken.current = next !== undefined;
        queueMicrotask(() => {
          isTaken.current = false;
        });
        changeFile(next ?? null);
      }}
      onReject={(rejected) => {
        const text = words.refused(
          rejected.map(({ file: refused, reasons }) => ({
            fileName: refused.name,
            fileSize: refused.size,
            reasons,
          })),
          isTaken.current,
        );

        setRefusal(({ turn }) => ({ turn: turn + 1, text }));
      }}
    >
      <FileInputDropzone className="flex min-w-0 flex-col items-center gap-2 rounded-lg border border-dashed border-muted-foreground p-6 text-center text-sm data-dragging:border-ring data-dragging:bg-accent">
        <UploadIcon aria-hidden="true" className="size-5" />
        <p>{words.drop}</p>
        <p id={`${id}-accepted`} className="text-muted-foreground">
          {words.accepted}
        </p>
        <p id={`${id}-limits`} className="text-muted-foreground">
          {words.limits}
        </p>
        <FileInputTrigger
          ref={trigger}
          aria-describedby={
            refusal.text
              ? `${id}-accepted ${id}-limits ${id}-refusal`
              : `${id}-accepted ${id}-limits`
          }
          className={cn(
            buttonVariants({ variant: "outline", size: "multiline" }),
            "max-w-full",
          )}
        >
          {file ? words.replace : words.choose}
        </FileInputTrigger>
      </FileInputDropzone>
      <FieldError key={refusal.turn} id={`${id}-refusal`}>
        {refusal.text}
      </FieldError>
      {file ? (
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <p className="flex min-w-0 items-center gap-2 text-sm">
            <FileIcon aria-hidden="true" className="size-4 shrink-0" />
            <span id={`${id}-file`} className="min-w-0 wrap-anywhere">
              {shownFileName ?? file.name}
            </span>
          </p>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-describedby={`${id}-file`}
            onClick={() => {
              trigger.current?.focus();
              controller.clear();
            }}
          >
            {words.remove}
          </Button>
        </div>
      ) : null}
      {file && transfer && status ? (
        <TransferView
          status={status}
          words={transfer.words}
          onResume={() => {
            resume(file);
          }}
        />
      ) : null}
    </FileInput>
  );
}
