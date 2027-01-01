import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { useEffect, useSyncExternalStore } from "react";
import { z } from "zod";

import {
  SAVED_DOCUMENT_GONE,
  SAVE_KEY_USED,
  WEB_STUDIO_RECEIPT_CHECKED_HEADER,
} from "../../../cms/save-key";
import { isWebStudioRefusal } from "../../../cms/auth/web-studio-refusal";
import {
  hasOpenText,
  hasPersonActedSince,
  isTextUnsent,
} from "./web-studio-open-text";

import type { WebStudioRefusal } from "../../../cms/auth/web-studio-refusal";
import type { JsonBodyObject } from "../../../../lib/value-guards";

export type SaveFailureCause = "connection" | "server";

export type SaveStopReason =
  | SaveFailureCause
  | "fields"
  | WebStudioRefusal
  | "access"
  | "locked"
  | "moved"
  | "missing"
  | "refused"
  | "session"
  | "stale"
  | "too_large";

export type SaveOutcome =
  | { readonly kind: "none" }
  | { readonly kind: "saved" }
  | { readonly kind: "invalid" }
  | { readonly kind: "paused"; readonly cause: SaveFailureCause }
  | { readonly kind: "retrying"; readonly cause: SaveFailureCause }
  | { readonly kind: "ended"; readonly noticed: boolean }
  | {
      readonly kind: "stopped";
      readonly noticed: boolean;
      readonly reason: SaveStopReason;
    };

export type MenuRestoreResult =
  | "restored"
  | {
      version: string;
      title: string;
      message: string | null;
      reloadFrom?: string;
      uncertain: boolean;
    };

export type SaveResult = {
  readonly menuRestore?: MenuRestoreResult;
  readonly acknowledged?: boolean;
  readonly explicit?: boolean;
  readonly isUnknown: boolean;
  readonly outcome: SaveOutcome;
  readonly retryAfterMs: number;
};

type SaveRetry = {
  readonly at: number;
  readonly isAsked: boolean;
  readonly notBefore: number;
};

export type SaveStatus = {
  readonly menuRestore?: MenuRestoreResult | null;
  readonly attempt: number;
  readonly corrections: number;
  readonly decidedBy: number;
  readonly failures: number;
  readonly lastExplicit: number;
  readonly hasUnconfirmedSave: boolean;
  readonly hasUnsentText: boolean;
  readonly inFlight: ReadonlyMap<number, string | null>;
  readonly isOutcomeUnknown: boolean;
  readonly outcome: SaveOutcome;
  readonly retry: SaveRetry;
  readonly sentText: string | null;
  readonly spoken: "failing" | "nothing" | "recovered" | "stopped";
  readonly startedAt: number;
};

const BACKOFF_MS = [5000, 10_000, 20_000, 40_000, 60_000] as const;
const JITTER = 0.2;
const LONGEST_WAIT_MS = budgetLimit("save.retryTime");
const MOST_CORRECTIONS = budgetLimit("save.corrections");

const NO_RETRY: SaveRetry = { at: 0, isAsked: false, notBefore: 0 };

const NEVER_SAVED: SaveStatus = {
  attempt: 0,
  corrections: 0,
  decidedBy: 0,
  lastExplicit: 0,
  failures: 0,
  hasUnconfirmedSave: false,
  hasUnsentText: false,
  inFlight: new Map(),
  isOutcomeUnknown: false,
  outcome: { kind: "none" },
  retry: NO_RETRY,
  sentText: null,
  spoken: "nothing",
  startedAt: 0,
};

const statuses = new Map<string, SaveStatus>();
const openEditors = new Map<string, number>();
const listeners = new Set<() => void>();
let lastAttempt = 0;

function publish(key: string, next: SaveStatus | null) {
  if (next) {
    statuses.set(key, next);
  } else {
    statuses.delete(key);
  }

  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

export function showMenuRestore(
  key: string,
  result: MenuRestoreResult | null,
  loadedAt?: string | null,
) {
  const current = statuses.get(key);

  if (!current) {
    return;
  }

  const menuRestore =
    result !== null &&
    result !== "restored" &&
    result.reloadFrom &&
    loadedAt &&
    Date.parse(loadedAt) > Date.parse(result.reloadFrom)
      ? { ...result, message: null, reloadFrom: undefined }
      : result;

  if (current.menuRestore !== menuRestore) {
    publish(key, { ...current, menuRestore });
  }
}

export function readSaveStatus(key: string): SaveStatus | null {
  return statuses.get(key) ?? null;
}

const retrying = (cause: SaveFailureCause): SaveOutcome => ({
  cause,
  kind: "retrying",
});

const decided = (
  outcome: SaveOutcome,
  { isUnknown = false, retryAfterMs = 0 } = {},
): SaveResult => ({ isUnknown, outcome, retryAfterMs });

export const LOST_ANSWER = decided(retrying("connection"), { isUnknown: true });

export const MOVED_SAVE = decided({
  kind: "stopped",
  noticed: true,
  reason: "moved",
});

export const STALE_SAVE = decided({
  kind: "stopped",
  noticed: true,
  reason: "stale",
});

export const ENDED_SCOPE = decided({ kind: "ended", noticed: true });

export const MISSED_SESSION = decided({
  kind: "stopped",
  noticed: false,
  reason: "session",
});

const isFinal = ({ kind }: SaveOutcome): boolean =>
  kind === "ended" || kind === "stopped";

export function readFinalRefusal(key: string): SaveResult | null {
  const outcome = statuses.get(key)?.outcome;

  return outcome && isFinal(outcome) ? decided(outcome) : null;
}

const RETRIED_CLIENT_STATUSES = new Set([408, 425, 429]);

const STOP_REASONS = new Map<number, SaveStopReason>([
  [403, "access"],
  [404, "missing"],
  [410, "missing"],
  [413, "too_large"],
  [423, "locked"],
]);

export function saveStopReason(status: number): SaveStopReason {
  return STOP_REASONS.get(status) ?? "refused";
}

export const fieldRefusalSchema = z
  .object({
    errors: z.array(
      z.object({
        data: z
          .object({
            errors: z.array(z.looseObject({ path: z.string().min(1) })),
          })
          .nullable()
          .catch(null),
      }),
    ),
  })
  .refine(({ errors }) =>
    errors.some(({ data }) => data !== null && data.errors.length > 0),
  );

const receiptRefusal = z.object({
  errors: z
    .array(
      z.object({
        data: z.object({
          code: z.enum([
            SAVE_KEY_USED.data.code,
            SAVED_DOCUMENT_GONE.data.code,
            "stale_document",
          ]),
        }),
      }),
    )
    .min(1),
});

export function settlesRepeatedSave(
  response: Response,
  body: JsonBodyObject | null,
) {
  return (
    response.status === 413 ||
    response.headers.get(WEB_STUDIO_RECEIPT_CHECKED_HEADER) === "1" ||
    receiptRefusal.safeParse(body).success ||
    (response.status === 400 && fieldRefusalSchema.safeParse(body).success)
  );
}

function readRetryAfter(header: string | null): number {
  if (!header) {
    return 0;
  }

  const seconds = Number(header);

  const wait = Number.isNaN(seconds)
    ? Date.parse(header) - Date.now()
    : seconds * 1000;

  return Number.isNaN(wait) ? 0 : Math.min(Math.max(wait, 0), LONGEST_WAIT_MS);
}

export function saveRetryDelay(status: number, headers: Headers) {
  if (status >= 500 || RETRIED_CLIENT_STATUSES.has(status)) {
    return readRetryAfter(headers.get("retry-after"));
  }

  return null;
}

export function readSaveResult(
  { headers, ok, status }: Response,
  namesAField: boolean,
  refusal: string | null,
): SaveResult {
  if (ok) {
    return decided({ kind: "saved" });
  }

  const retryAfterMs = saveRetryDelay(status, headers);

  if (retryAfterMs !== null) {
    return decided(retrying("server"), {
      isUnknown: status >= 500,
      retryAfterMs,
    });
  }

  if (status === 400 && namesAField) {
    return decided({ kind: "invalid" });
  }

  const noticed = isWebStudioRefusal(refusal);

  if (status === 401) {
    return decided({ kind: "ended", noticed });
  }

  return decided({
    kind: "stopped",
    noticed,
    reason: noticed ? refusal : saveStopReason(status),
  });
}

export function startSave(key: string, sentText: string | null): number {
  lastAttempt += 1;
  const current = statuses.get(key);

  if (current) {
    publish(key, {
      ...current,
      attempt: lastAttempt,
      inFlight: new Map([...current.inFlight, [lastAttempt, sentText]]),
      sentText,
      startedAt: Date.now(),
    });
  }

  return lastAttempt;
}

function retryAfterFailure(
  failures: number,
  retryAfterMs: number,
  askedBefore: number,
): SaveRetry {
  const now = Date.now();
  const notBefore = retryAfterMs > 0 ? now + retryAfterMs : askedBefore;
  const step = BACKOFF_MS[Math.min(failures, BACKOFF_MS.length) - 1] ?? 0;
  const wait = Math.round(step * (1 - JITTER + Math.random() * 2 * JITTER));

  return {
    at: Math.max(now + wait, notBefore),
    isAsked: false,
    notBefore,
  };
}

const SPOKEN_AFTER: Record<
  Exclude<SaveOutcome["kind"], "saved">,
  SaveStatus["spoken"] | null
> = {
  ended: "stopped",
  invalid: "failing",
  none: null,
  paused: "stopped",
  retrying: "failing",
  stopped: "stopped",
};

function spokenAfter(
  { kind }: SaveOutcome,
  spoken: SaveStatus["spoken"],
): SaveStatus["spoken"] {
  if (kind === "saved") {
    return spoken === "failing" || spoken === "stopped"
      ? "recovered"
      : "nothing";
  }

  return SPOKEN_AFTER[kind] ?? spoken;
}

function decide(
  current: SaveStatus,
  attempt: number,
  {
    acknowledged,
    explicit,
    isUnknown,
    outcome: answered,
    retryAfterMs,
  }: SaveResult,
  canPause: boolean,
): SaveStatus {
  let outcome = answered;

  if (
    isFinal(current.outcome) &&
    (answered.kind === "retrying" || answered.kind === "invalid")
  ) {
    outcome = {
      kind: "stopped",
      noticed: false,
      reason: answered.kind === "invalid" ? "fields" : answered.cause,
    };
  }

  const failures = outcome.kind === "retrying" ? current.failures + 1 : 0;

  const retry =
    outcome.kind === "retrying"
      ? retryAfterFailure(failures, retryAfterMs, current.retry.notBefore)
      : NO_RETRY;

  if (canPause && outcome.kind === "retrying" && failures > BACKOFF_MS.length) {
    outcome = { kind: "paused", cause: outcome.cause };
  }

  return {
    ...current,
    ...(answered.kind === "saved" && { menuRestore: null }),
    decidedBy: attempt,
    lastExplicit: explicit ? attempt : current.lastExplicit,
    failures,
    isOutcomeUnknown:
      answered.kind !== "saved" &&
      answered.kind !== "invalid" &&
      !acknowledged &&
      (isUnknown || current.isOutcomeUnknown),
    outcome,
    retry,
    spoken:
      explicit && outcome.kind === "saved"
        ? "recovered"
        : spokenAfter(outcome, current.spoken),
  };
}

function checkText(
  key: string,
  settled: SaveStatus,
  acceptedText: string | null,
  spokenBefore: SaveStatus["spoken"],
): SaveStatus {
  if (settled.outcome.kind !== "saved") {
    return {
      ...settled,
      hasUnsentText: settled.hasUnsentText && settled.inFlight.size > 0,
    };
  }

  const hasUnsentText = isTextUnsent(key, acceptedText);

  if (settled.inFlight.size > 0) {
    return { ...settled, hasUnsentText, spoken: spokenBefore };
  }

  if (!hasUnsentText) {
    return { ...settled, corrections: 0, hasUnsentText };
  }

  const corrections = hasPersonActedSince(settled.startedAt)
    ? 1
    : settled.corrections + 1;

  return corrections > MOST_CORRECTIONS
    ? { ...settled, hasUnsentText: false }
    : { ...settled, corrections, hasUnsentText, spoken: spokenBefore };
}

export function settleSave(
  key: string,
  attempt: number,
  result: SaveResult,
  sentText: string | null = null,
  hasUnconfirmedSave?: boolean,
): void {
  const current = statuses.get(key);

  if (!current) {
    return;
  }

  const inFlight = new Map(current.inFlight);
  const acceptedText = inFlight.get(attempt) ?? sentText;
  inFlight.delete(attempt);

  const settled = {
    ...(attempt < current.decidedBy
      ? current
      : decide(current, attempt, result, hasOpenText(key))),
    ...(attempt > current.attempt && { attempt, sentText }),
    hasUnconfirmedSave: hasUnconfirmedSave ?? current.hasUnconfirmedSave,
    inFlight,
  };

  publish(
    key,
    attempt < current.decidedBy
      ? settled
      : checkText(key, settled, acceptedText, current.spoken),
  );
}

export function dismissRestoreRefusal(key: string, attempt: number) {
  const current = statuses.get(key);

  if (!current) {
    return;
  }

  const inFlight = new Map(current.inFlight);
  inFlight.delete(attempt);

  const prior = current.hasUnconfirmedSave
    ? { ...NEVER_SAVED, attempt: current.attempt, decidedBy: attempt }
    : current;

  publish(key, { ...prior, inFlight });
}

export function settleEarlierSave(key: string): void {
  const current = statuses.get(key);

  if (current) {
    publish(key, {
      ...current,
      failures: 0,
      hasUnconfirmedSave: false,
      isOutcomeUnknown: false,
      outcome: { kind: "none" },
    });
  }
}

export const isSavePaused = ({ outcome, retry }: SaveStatus): boolean =>
  outcome.kind === "paused" && !retry.isAsked;

export function holdSave(key: string, attempt: number): boolean {
  const current = statuses.get(key);

  if (!current || (!isSavePaused(current) && Date.now() >= current.retry.at)) {
    return false;
  }

  const inFlight = new Map(current.inFlight);
  inFlight.delete(attempt);
  publish(key, {
    ...current,
    hasUnsentText: current.hasUnsentText && inFlight.size > 0,
    inFlight,
  });

  return true;
}

export function askForMissedText(key: string): void {
  const current = statuses.get(key);

  if (
    current?.inFlight.size === 0 &&
    (current.sentText === null || isTextUnsent(key, current.sentText))
  ) {
    publish(key, { ...current, hasUnsentText: true });
  }
}

export function refuseSave(key: string, result: SaveResult): void {
  settleSave(key, startSave(key, null), result);
}

export function resetSaveStatus(key: string, hasUnconfirmedSave = false): void {
  const current = statuses.get(key);

  if (current) {
    publish(key, {
      ...NEVER_SAVED,
      menuRestore:
        current.menuRestore === "restored" ? null : current.menuRestore,
      attempt: current.attempt,
      decidedBy: current.decidedBy,
      hasUnconfirmedSave,
      inFlight: current.inFlight,
      isOutcomeUnknown: hasUnconfirmedSave,
      outcome: hasUnconfirmedSave ? LOST_ANSWER.outcome : NEVER_SAVED.outcome,
    });
  }
}

function moveRetry(
  key: string,
  from: "paused" | "retrying",
  move: (retry: SaveRetry) => SaveRetry,
) {
  const current = statuses.get(key);

  if (current?.outcome.kind === from) {
    publish(key, { ...current, retry: move(current.retry) });
  }
}

const askedNow = (retry: SaveRetry): SaveRetry => ({
  ...retry,
  at: Date.now(),
  isAsked: true,
});

const soonestAllowed = (retry: SaveRetry): SaveRetry => ({
  ...retry,
  at: Math.max(Date.now(), retry.notBefore),
});

export function askForRetry(key: string): void {
  moveRetry(key, "paused", askedNow);
  moveRetry(key, "retrying", askedNow);
}

export function hurryRetry(key: string): void {
  moveRetry(key, "retrying", soonestAllowed);
}

export function resumeRetry(key: string, earliest = Date.now()): void {
  hurryRetry(key);
  moveRetry(key, "paused", (retry) => ({
    ...retry,
    at: Math.max(earliest, retry.notBefore),
    isAsked: true,
  }));
}

export function isAnswerMissing(status: SaveStatus | null): boolean {
  return status?.hasUnconfirmedSave ?? false;
}

export function isSaveUnsettled(status: SaveStatus | null): boolean {
  return (status?.inFlight.size ?? 0) > 0 || isAnswerMissing(status);
}

export function useUnconfirmedSave(key?: string) {
  return useSyncExternalStore(
    subscribe,
    () =>
      key
        ? isAnswerMissing(readSaveStatus(key))
        : [...statuses.values()].some(isAnswerMissing),
    () => false,
  );
}

export function useSaveStatus(key: string | null): SaveStatus | null {
  return useSyncExternalStore(
    subscribe,
    () => (key ? readSaveStatus(key) : null),
    () => null,
  );
}

export function useOpenSaveStatus(key: string | null): SaveStatus | null {
  useEffect(() => {
    if (!key) {
      return () => undefined;
    }

    openEditors.set(key, (openEditors.get(key) ?? 0) + 1);

    if (!statuses.has(key)) {
      publish(key, NEVER_SAVED);
    }

    return () => {
      const others = (openEditors.get(key) ?? 1) - 1;

      if (others > 0) {
        openEditors.set(key, others);

        return;
      }

      openEditors.delete(key);
      publish(key, null);
    };
  }, [key]);

  return useSaveStatus(key);
}
