"use client";

import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@asym/ui/components/shadcn/alert-dialog";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@asym/ui/components/shadcn/dialog";
import { Input } from "@asym/ui/components/shadcn/input";
import { Label } from "@asym/ui/components/shadcn/label";
import { Spinner } from "@asym/ui/components/shadcn/spinner";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import { useRefusalFocus } from "@asym/ui/hooks";
import { ShieldAlert, Trash2, Upload } from "lucide-react";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
} from "react";

import { runDetached } from "../../../../lib/detached";
import { isString } from "../../../../lib/value-guards";
import {
  abandonUpload,
  finishUpload,
  forgetUpload,
  readUploads,
  rememberUpload,
  containMediaFile,
  deleteMediaFile,
  mediaAddress,
  mediaDetailsErrors,
  MEDIA_UPLOAD_MAX_MEGAPIXELS,
  MEDIA_UPLOAD_MAX_SIZE,
  MEDIA_UPLOAD_TYPES,
  registerUploadedMedia,
  uploadMediaFile,
} from "./media-upload";

import { UploadRecovery } from "./upload-recovery";

import type { JsonBodyObject } from "../../../../lib/value-guards";
import type {
  MediaDeleteFailure,
  MediaDeleteOutcome,
  MediaDetails,
  MediaUploadOutcome,
  RecoveryEntry,
} from "./media-upload";
import type { SubmitEvent } from "react";

export function mediaThumbnail(doc: JsonBodyObject): string | null {
  return isString(doc.id) ? mediaAddress(doc.id, "w320") : null;
}

type Pending = {
  operationId: string | null;
  assetId: string;
  details: MediaDetails;
  message: string;
  inLibrary?: boolean;
};

type Field = "file" | "alt" | "credit" | "folder";

const FIELDS: Field[] = ["file", "alt", "credit", "folder"];

const NOT_UPLOADED = "We couldn’t confirm the upload. Check again.";

const FIRST_TRY_ARRIVED =
  "This upload already started with other details. Your changes are still in the form. Choose Upload to add them as a new image. To finish the first one instead, choose Cancel and open this window again.";

const isResult = (entry: RecoveryEntry) =>
  entry.next === "choose" || entry.next === "support";

const trimmedOrNull = (value: string) => {
  const text = value.trim();

  return text || null;
};

async function settled(
  outcome: () => Promise<MediaUploadOutcome>,
  pending: Pending | null,
): Promise<MediaUploadOutcome> {
  try {
    return await outcome();
  } catch {
    return pending
      ? {
          ok: false,
          stage: "register",
          assetId: pending.assetId,
          message: "We could not confirm the library entry. Try again.",
        }
      : { ok: false, stage: "start", message: NOT_UPLOADED };
  }
}

export function MediaUploadButton({
  onUploaded,
  upload = uploadMediaFile,
  read = readUploads,
  register = registerUploadedMedia,
}: {
  upload?: typeof uploadMediaFile;
  read?: typeof readUploads;
  register?: typeof registerUploadedMedia;
  onUploaded: (id: string) => void;
}) {
  const fileId = useId();

  const ids = {
    file: fileId,
    alt: useId(),
    credit: useId(),
    folder: useId(),
  };

  const errorIds = {
    file: useId(),
    alt: useId(),
    credit: useId(),
    folder: useId(),
  };

  const [open, setOpen] = useState(false);
  const [operation, setOperation] = useState<string | null>(null);
  const busy = operation !== null;
  const [uploadAnother, setUploadAnother] = useState(false);

  const [fieldErrors, setFieldErrors] = useState<
    Partial<Record<Field, string>>
  >({});

  const [failure, setFailure] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending[]>([]);
  const [file, setFile] = useState<File | null>(null);
  const [alt, setAlt] = useState("");
  const [credit, setCredit] = useState("");
  const [folder, setFolder] = useState("");

  const [entries, setEntries] = useState<RecoveryEntry[]>([]);
  const [unavailable, setUnavailable] = useState(false);
  const [progress, setProgress] = useState("");
  const announce = useStatusAnnouncer();
  const [key, setKey] = useState<string | null>(null);

  const [sent, setSent] = useState<{
    operationId: string;
    file: File | null;
  } | null>(null);

  const controller = useRef<AbortController | null>(null);
  const revision = useRef(0);
  const knownOlderImages = useRef(new Set<string>());
  const dismissed = useRef(new Set<string>());

  const refresh = useCallback(
    async (waiting: Pending[] = [], asked?: string) => {
      if (controller.current) {
        return;
      }

      const version = ++revision.current;

      try {
        const uploads = await read(waiting, knownOlderImages.current);

        if (revision.current === version) {
          const find = (assetId: string) =>
            uploads.find((entry) => entry.assetId === assetId);

          const isGone = (item: Pending) =>
            (item.inLibrary === true || item.operationId !== null) &&
            !find(item.assetId);

          const gone = waiting.find(
            (item) => item.assetId === asked && isGone(item),
          );

          if (gone) {
            setFailure(gone.message);
          }

          setEntries(
            uploads.filter(
              (entry) =>
                !isResult(entry) || !dismissed.current.has(entry.assetId),
            ),
          );
          setUnavailable(false);
          setPending((items) =>
            items.flatMap((item) => {
              const entry = find(item.assetId);

              if (
                isGone(item) ||
                entry?.registered ||
                entry?.next === "none" ||
                (entry && isResult(entry))
              ) {
                return [];
              }

              return entry?.saved ? [{ ...item, inLibrary: true }] : [item];
            }),
          );
        }
      } catch {
        if (revision.current === version) {
          setUnavailable(true);
          setEntries([]);
        }
      }
    },
    [read],
  );

  const recheck = useEffectEvent(() => runDetached(refresh(pending)));

  useEffect(() => {
    const cancel = () => {
      revision.current++;
      controller.current?.abort();
    };

    const check = () => recheck();

    const beforeOpening = revision.current;

    const initial = window.setTimeout(() => {
      if (revision.current === beforeOpening) {
        check();
      }
    }, 0);

    window.addEventListener("online", check);
    window.addEventListener("focus", check);

    return () => {
      window.clearTimeout(initial);
      cancel();
      window.removeEventListener("online", check);
      window.removeEventListener("focus", check);
    };
  }, []);

  useEffect(() => {
    if (progress) {
      announce(progress);
    }
  }, [announce, progress]);

  useEffect(() => {
    const watching =
      open && !busy && entries.some((item) => item.status === "preparing");

    const timer = watching
      ? window.setTimeout(() => recheck(), 3000)
      : undefined;

    return () => window.clearTimeout(timer);
  }, [open, busy, entries]);

  const offline = pending.filter(
    (item) =>
      !item.inLibrary &&
      !entries.some((entry) => entry.assetId === item.assetId),
  );

  const emptyForm = () => {
    setKey(null);
    setUploadAnother(false);
    setFieldErrors({});
    setFile(null);
    setAlt("");
    setCredit("");
    setFolder("");
  };

  const own = busy
    ? undefined
    : entries.find((entry) => entry.operationId === key);

  const isChangedSince = (declared: MediaDetails) =>
    declared.alt !== alt.trim() ||
    declared.credit !== trimmedOrNull(credit) ||
    declared.folder !== trimmedOrNull(folder);

  if (key !== null && own) {
    setSent({ operationId: key, file });

    if (isResult(own) || (own.next === "none" && own.status !== "added")) {
      setKey(null);
    } else if (own.details && isChangedSince(own.details)) {
      setKey(null);
      setFailure(FIRST_TRY_ARRIVED);
    } else {
      emptyForm();
    }
  }

  const isFilling = file !== null || [alt, credit, folder].some(Boolean);

  const showsForm = uploadAnother || isFilling;

  const problem =
    failure ??
    pending.find(
      (item) =>
        !showsForm && entries.some((entry) => entry.assetId === item.assetId),
    )?.message;

  const continuing = entries.filter((entry) => !isResult(entry));
  const choose = entries.some((item) => item.next === "choose");

  const unfinished =
    offline.length + continuing.filter((entry) => entry.next !== "none").length;

  const showPending =
    operation !== "upload" &&
    (offline.length > 0 || continuing.length > 0) &&
    !showsForm;

  const refusal = useRefusalFocus<HTMLDivElement>(
    problem ?? offline[0]?.message ?? null,
    busy,
  );

  const dismissResults = () => {
    const finished = entries.filter(
      (item) =>
        isResult(item) ||
        (showPending && item.status === "added" && item.next === "none"),
    );

    if (finished.length === 0) {
      return;
    }

    revision.current++;

    for (const item of finished) {
      dismissed.current.add(item.assetId);
      forgetUpload(item.operationId);
    }

    setEntries((items) => items.filter((item) => !finished.includes(item)));
  };

  useEffect(() => {
    if (uploadAnother) {
      document.querySelector<HTMLElement>(`[id="${fileId}"]`)?.focus();
    }
  }, [uploadAnother, fileId]);

  const reset = () => {
    emptyForm();
    setSent(null);
    setFailure(null);
  };

  const finish = (
    outcome: MediaUploadOutcome,
    details: MediaDetails,
    operationId: string | null,
  ) => {
    const paused = controller.current?.signal.aborted;
    controller.current = null;
    setProgress("");
    setOperation(null);

    if (outcome.ok) {
      setPending((items) =>
        items.filter((item) => item.assetId !== outcome.id),
      );
      revision.current++;
      setEntries((items) =>
        items.filter((item) => item.assetId !== outcome.id),
      );
      forgetUpload(operationId);
      runDetached(
        refresh(pending.filter((item) => item.assetId !== outcome.id)),
      );
      announce("Image added to the library.");
      reset();
      setOpen(false);
      onUploaded(outcome.id);

      return;
    }

    const { assetId, message } = outcome;
    setUploadAnother(false);

    if (outcome.checkStatus) {
      setFailure(null);
      runDetached(refresh(pending));

      return;
    }

    if (outcome.stage === "register" && assetId) {
      reset();

      const inLibrary =
        entries.some(
          (entry) => entry.assetId === assetId && entry.saved !== undefined,
        ) ||
        pending.some(
          (item) => item.assetId === assetId && item.inLibrary === true,
        );

      const waiting = [
        { operationId, assetId, details, message, inLibrary },
        ...pending.filter((item) => item.assetId !== assetId),
      ];

      setPending(waiting);
      runDetached(refresh(waiting, assetId));

      return;
    }

    if (
      outcome.stage === "start" &&
      !paused &&
      sent?.operationId === operationId
    ) {
      setSent(null);
    }

    runDetached(refresh(pending));
    setFailure(
      paused
        ? "Sending paused. Check your uploads before continuing."
        : message,
    );
  };

  const submit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (busy || showPending || controller.current) {
      return;
    }

    const details: MediaDetails = {
      alt: alt.trim(),
      credit: trimmedOrNull(credit),
      folder: trimmedOrNull(folder),
    };

    const errors: Partial<Record<Field, string>> = {
      ...mediaDetailsErrors(details),
    };

    if (!file) {
      errors.file = "Choose an image to upload.";
    }

    setFieldErrors(errors);
    setFailure(null);
    const firstInvalid = FIELDS.find((field) => errors[field]);

    if (!file || firstInvalid) {
      if (firstInvalid) {
        document
          .querySelector<HTMLElement>(`[id="${ids[firstInvalid]}"]`)
          ?.focus();
      }

      return;
    }

    setOperation("upload");
    const operationId = key ?? crypto.randomUUID();
    setKey(operationId);
    const active = new AbortController();
    revision.current++;
    controller.current = active;

    const options = {
      operationId,
      signal: active.signal,
      stage: setProgress,
    };

    finish(
      await settled(() => upload(file, details, options), null),
      details,
      operationId,
    );
  };

  const resume = async (
    entry: RecoveryEntry,
    details: MediaDetails,
    selected: File | null,
  ) => {
    if (busy || controller.current) {
      return;
    }

    setOperation(entry.assetId);
    setFailure(null);
    const active = new AbortController();
    revision.current++;
    controller.current = active;

    const options = {
      operationId: entry.operationId ?? entry.assetId,
      signal: active.signal,
      stage: setProgress,
    };

    if (entry.operationId) {
      rememberUpload(entry.operationId);
    }

    const send = async () => {
      if (entry.next === "library") {
        setProgress("Adding the image to the library…");

        return entry.status === "conflict"
          ? await register(entry.assetId, details, entry.saved)
          : await register(entry.assetId, details);
      }

      if (entry.next === "finish") {
        return await finishUpload(entry.assetId, details, options);
      }

      if (!selected || !entry.operationId) {
        throw new Error("Choose the original image.");
      }

      return await upload(selected, details, options);
    };

    finish(await settled(send, null), details, entry.operationId);
  };

  const abandon = async (entry: RecoveryEntry) => {
    if (!entry.operationId || busy) {
      return;
    }

    setOperation(entry.assetId);
    setFailure(null);

    try {
      const state = await abandonUpload(entry.operationId);
      announce(
        state === "deleted"
          ? "Upload stopped."
          : "The upload changed. Check its status.",
      );
    } catch {
      setFailure(
        "We couldn’t confirm whether the upload stopped. Check again.",
      );
    }

    await refresh(pending);
    setOperation(null);
  };

  const retry = async (item: Pending) => {
    if (busy) {
      return;
    }

    revision.current++;
    controller.current = new AbortController();
    setOperation(item.assetId);

    if (item.operationId) {
      rememberUpload(item.operationId);
    }

    finish(
      await settled(() => register(item.assetId, item.details), item),
      item.details,
      item.operationId,
    );
  };

  const fieldProps = (field: Field) => ({
    id: ids[field],
    name: field,
    disabled: busy,
    "aria-invalid": fieldErrors[field] ? true : undefined,
    "aria-describedby": fieldErrors[field] ? errorIds[field] : undefined,
  });

  const fieldError = (field: Field) =>
    fieldErrors[field] ? (
      <p id={errorIds[field]} className="text-sm text-destructive">
        {fieldErrors[field]}
      </p>
    ) : null;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) {
          return;
        }

        if (next) {
          runDetached(refresh(pending));
        } else {
          dismissResults();
          reset();
        }

        setOpen(next);
      }}
    >
      <DialogTrigger
        render={
          <Button size="sm">
            <Upload aria-hidden="true" />
            Upload image
            {unfinished ? ` (${unfinished} unfinished)` : ""}
            {!unfinished && entries.length > 0 ? " · Recent uploads" : ""}
          </Button>
        }
      />
      <DialogContent scrollable>
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            runDetached(submit(event));
          }}
          className="flex min-w-0 flex-col gap-4"
        >
          <DialogHeader>
            <DialogTitle>Upload image</DialogTitle>
            <DialogDescription>
              {showPending
                ? "Your recent uploads. You can return here to finish adding an image."
                : `A JPEG, PNG or WebP image up to ${MEDIA_UPLOAD_MAX_SIZE} and ${MEDIA_UPLOAD_MAX_MEGAPIXELS} megapixels. Visitors can see it once a page that uses it is published.`}
            </DialogDescription>
          </DialogHeader>
          {progress ? <p className="text-sm">{progress}</p> : null}
          {unavailable ? (
            <Alert role="status">
              <AlertDescription>
                <p>We can’t check your uploads right now.</p>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => runDetached(refresh(pending))}
                >
                  Check again
                </Button>
              </AlertDescription>
            </Alert>
          ) : null}
          {problem ? (
            <Alert ref={refusal} variant="destructive" tabIndex={-1}>
              <AlertTitle>Check your upload</AlertTitle>
              <AlertDescription>
                <p className="wrap-anywhere">{problem}</p>
              </AlertDescription>
            </Alert>
          ) : null}
          {showPending ? (
            offline.map((item, index) => (
              <Alert
                key={item.assetId}
                ref={!problem && index === 0 ? refusal : undefined}
                variant="destructive"
                tabIndex={index === 0 ? -1 : undefined}
              >
                <AlertTitle>Finish adding this stored image</AlertTitle>
                <AlertDescription>
                  <p className="wrap-anywhere" id={item.assetId}>
                    {item.details.alt}
                  </p>
                  <p>{item.message}</p>
                  <Button
                    type="button"
                    disabled={busy}
                    aria-describedby={item.assetId}
                    onClick={() => runDetached(retry(item))}
                  >
                    {operation === item.assetId ? (
                      <Spinner aria-hidden="true" />
                    ) : null}
                    {operation === item.assetId ? "Adding…" : "Try again"}
                  </Button>
                </AlertDescription>
              </Alert>
            ))
          ) : (
            <>
              <div className="flex flex-col gap-2">
                <Label htmlFor={ids.file}>Image file</Label>
                <Input
                  {...fieldProps("file")}
                  type="file"
                  accept={MEDIA_UPLOAD_TYPES.join(",")}
                  onChange={(event) => {
                    setKey(null);
                    setFile(event.currentTarget.files?.[0] ?? null);
                  }}
                />
                {fieldError("file")}
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor={ids.alt}>Alt text</Label>
                <Input
                  {...fieldProps("alt")}
                  value={alt}
                  onChange={(event) => setAlt(event.currentTarget.value)}
                />
                {fieldError("alt")}
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor={ids.credit}>Credit</Label>
                <Input
                  {...fieldProps("credit")}
                  value={credit}
                  onChange={(event) => setCredit(event.currentTarget.value)}
                />
                {fieldError("credit")}
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor={ids.folder}>Folder</Label>
                <Input
                  {...fieldProps("folder")}
                  value={folder}
                  onChange={(event) => setFolder(event.currentTarget.value)}
                />
                {fieldError("folder")}
              </div>
            </>
          )}
          {entries
            .filter((item) => showPending || isResult(item))
            .map((item) => (
              <UploadRecovery
                key={item.assetId}
                item={item}
                busy={busy}
                active={operation === item.assetId}
                retainedFile={
                  sent && item.operationId === sent.operationId
                    ? sent.file
                    : null
                }
                continueUpload={(details, selected) =>
                  runDetached(resume(item, details, selected))
                }
                stop={() => runDetached(abandon(item))}
                check={() => runDetached(refresh(pending))}
              />
            ))}
          <DialogFooter>
            {busy && progress === "Sending the image…" ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => controller.current?.abort()}
              >
                Pause sending
              </Button>
            ) : null}
            <DialogClose
              disabled={busy}
              render={<Button type="button" variant="outline" />}
            >
              Cancel
            </DialogClose>
            {showPending || choose ? (
              <Button
                type="button"
                disabled={busy}
                key="another"
                variant={!showPending || unfinished ? "outline" : "default"}
                onClick={() => {
                  dismissResults();

                  if (!showPending) {
                    document
                      .querySelector<HTMLElement>(`[id="${fileId}"]`)
                      ?.focus();

                    return;
                  }

                  reset();
                  setUploadAnother(true);
                }}
              >
                {choose ? "Choose another picture" : "Upload another image"}
              </Button>
            ) : null}
            {showPending ? null : (
              <Button type="submit" disabled={busy}>
                {busy ? <Spinner aria-hidden="true" /> : null}
                {busy ? "Uploading…" : "Upload"}
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function MediaDeleteButton({
  id,
  label,
  onDeleted,
  onFileDeleted,
  fileDeleted = false,
  isHeld = false,
  remove = deleteMediaFile,
}: {
  remove?: typeof deleteMediaFile;
  id: string;
  label: string;
  onDeleted: () => void;
  onFileDeleted?: () => void;
  fileDeleted?: boolean;
  isHeld?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<MediaDeleteFailure | null>(null);

  const refusal = useRefusalFocus<HTMLDivElement>(
    failure?.message ?? null,
    busy,
  );

  if (isHeld && open && !busy && !failure) {
    setOpen(false);
  }

  const confirm = async () => {
    setBusy(true);
    setFailure(null);

    const outcome = await remove(id).catch((): MediaDeleteOutcome => ({
      ok: false,
      message: "The delete stopped before it could be confirmed. Try again.",
    }));

    setBusy(false);

    if (outcome.ok) {
      setOpen(false);
      onDeleted();

      return;
    }

    setFailure(outcome);

    if (outcome.fileDeleted) {
      onFileDeleted?.();
    }
  };

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (busy) {
          return;
        }

        if (!next) {
          setFailure(null);
        }

        setOpen(next);
      }}
    >
      <AlertDialogTrigger
        render={
          <Button
            variant="destructive"
            size="sm"
            disabled={isHeld}
            focusableWhenDisabled
          >
            <Trash2 aria-hidden="true" />
            {fileDeleted ? "Finish deletion" : "Delete image"}
          </Button>
        }
      />
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {fileDeleted ? "Finish deleting this image?" : "Delete this image?"}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {fileDeleted
              ? `The file is already deleted. Remove “${label}” from the media library.`
              : `Deleting “${label}” removes it from the media library. If a live page uses it, remove it from the page and republish or withdraw the page first.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {failure ? (
          <Alert ref={refusal} variant="destructive" tabIndex={-1}>
            <AlertTitle>
              {failure.isUnknown
                ? "We couldn’t confirm the deletion"
                : "Image deletion could not finish"}
            </AlertTitle>
            <AlertDescription>{failure.message}</AlertDescription>
          </Alert>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <Button
            variant="destructive"
            disabled={busy || isHeld}
            onClick={() => {
              runDetached(confirm());
            }}
          >
            {busy ? <Spinner aria-hidden="true" /> : null}
            {busy ? "Deleting…" : "Delete"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function MediaContainButton({
  id,
  label,
  onContained,
}: {
  id: string;
  label: string;
  onContained: () => void;
}) {
  const reasonId = useId();
  const reasonErrorId = useId();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const refusal = useRefusalFocus<HTMLDivElement>(failure, busy);

  const reset = () => {
    setReason("");
    setReasonError(null);
    setFailure(null);
  };

  const submit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (busy) {
      return;
    }

    const trimmed = reason.trim();

    if (!trimmed) {
      setReasonError("Enter a reason for containing this image.");

      return;
    }

    setBusy(true);
    setReasonError(null);
    setFailure(null);

    const outcome = await containMediaFile(id, trimmed).catch(() => ({
      ok: false as const,
      message: "Containment stopped before it could be confirmed. Try again.",
    }));

    setBusy(false);

    if (outcome.ok) {
      reset();
      setOpen(false);
      onContained();

      return;
    }

    setFailure(outcome.message);
  };

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (busy) {
          return;
        }

        if (!next) {
          reset();
        }

        setOpen(next);
      }}
    >
      <AlertDialogTrigger
        render={
          <Button variant="outline" size="sm">
            <ShieldAlert aria-hidden="true" />
            Contain image
          </Button>
        }
      />
      <AlertDialogContent>
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            runDetached(submit(event));
          }}
          className="flex flex-col gap-4"
        >
          <AlertDialogHeader>
            <AlertDialogTitle>Contain this image?</AlertDialogTitle>
            <AlertDialogDescription>
              “{label}” stays in the library, but no one can view the image
              after containment. Published pages stay live without it. Remove
              the image before republishing those pages.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="flex flex-col gap-2">
            <Label htmlFor={reasonId}>Reason</Label>
            <Textarea
              id={reasonId}
              value={reason}
              maxLength={budgetLimit("picture.reasonCharacters")}
              disabled={busy}
              aria-invalid={reasonError ? true : undefined}
              aria-describedby={reasonError ? reasonErrorId : undefined}
              onChange={(event) => {
                setReason(event.target.value);

                if (reasonError) {
                  setReasonError(null);
                }
              }}
            />
            {reasonError ? (
              <p id={reasonErrorId} className="text-sm text-destructive">
                {reasonError}
              </p>
            ) : null}
          </div>
          {failure ? (
            <Alert ref={refusal} variant="destructive" tabIndex={-1}>
              <AlertTitle>Image containment could not finish</AlertTitle>
              <AlertDescription>{failure}</AlertDescription>
            </Alert>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <Button type="submit" variant="destructive" disabled={busy}>
              {busy ? <Spinner aria-hidden="true" /> : null}
              {busy ? "Containing…" : "Contain now"}
            </Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}
