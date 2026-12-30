"use client";

import {
  CHECK_IN_MAX_CHARACTERS,
  canBeStored,
  countCharacters,
} from "@asym/api/check-in/answer";
import { watchWaitingChange } from "@asym/database/session-hold";
import { createDraftResource, useRetainedDraft } from "@asym/ui/hooks";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useRef } from "react";

import {
  CHECK_IN_KEY,
  checkInEntry,
  checkInRevision,
  saveCheckIn,
} from "@/components/check-in-data";

import type {
  CheckInAnswer,
  CheckInDraft,
  CheckInSave,
  CheckInSaved,
  OfferedCheckIn,
} from "@asym/api/check-in/answer";
import type { QueryState } from "@tanstack/react-query";

const SAVE_AFTER_MS = 3000;
const TRY_AGAIN_AFTER_MS = 15_000;
const NEAR_LIMIT = 400;
const AT_LIMIT = 100;

const LIMIT = CHECK_IN_MAX_CHARACTERS.toLocaleString("en-US");

const KEEP_OPEN = "Keep this tab open. We couldn’t confirm the save.";

const RETRY_CLEAR =
  "We couldn’t confirm deletion. Keep this tab open. We’ll try again.";

interface Receipt {
  readonly revision: string;
  readonly operationId: string;
  readonly canConfirm: () => boolean;
  readonly cleared: boolean;
}

type Problem =
  | { readonly kind: "conflict"; readonly receipt?: Receipt }
  | { readonly kind: "refused"; readonly reason: string }
  | { readonly kind: "not_offered" }
  | { readonly kind: "unreachable" };

const SESSION_ENDED: Problem = {
  kind: "refused",
  reason: "Your session ended. Check your changes and try again.",
};

interface Writing {
  readonly text: string;
  readonly base: { revision: string } | { reservationId: string } | Receipt;
  readonly startedAtRead: ReturnType<typeof readVersion>;
  readonly operationId: string;
  readonly sessionEnded: () => boolean;
  readonly runSave: ReturnType<typeof sharePendingSave>;
  readonly unansweredIds: readonly string[];
  readonly problem: Problem | null;
}

type Attempt = "saved" | "again" | "stop";

export type CheckInStatus =
  | { readonly kind: "nothing_saved" | "saving" }
  | { readonly kind: "saved"; readonly draft: CheckInDraft }
  | {
      readonly kind: "not_saved" | "unconfirmed";
      readonly reason: string;
      readonly canTryAgain: boolean;
    };

const writingResource = createDraftResource<Writing>("missionary-check-in");
const submittedBases = new WeakMap<Writing["base"], string>();
const reads = new WeakMap<CheckInAnswer, { readonly count: number }>();

function readVersion(query: QueryState<CheckInAnswer> | undefined) {
  if (!query?.data) {
    return null;
  }

  const previous = reads.get(query.data);

  if (previous?.count === query.dataUpdateCount) {
    return previous;
  }

  const version = { count: query.dataUpdateCount };
  reads.set(query.data, version);

  return version;
}

const writingClosed = (answer: CheckInAnswer | undefined) =>
  answer?.state === "not_offered" || answer?.readOnly === true;

function hasLocalText(value: Writing | null): value is Writing {
  return (
    value !== null &&
    value.text !== "" &&
    (value.problem?.kind === "unreachable" ||
      (value.problem === null &&
        submittedBases.get(value.base) !== value.operationId))
  );
}

function sharePendingSave() {
  let pending: Promise<Attempt> | null = null;

  return (start: () => Promise<Attempt>) => {
    pending ??= start().finally(() => {
      pending = null;
    });

    return pending;
  };
}

function compareRead(
  before: QueryState<CheckInAnswer> | undefined,
  latest: QueryState<CheckInAnswer>,
  expected: string | null,
  answer: CheckInSaved | { revision: string },
): "compatible" | "unavailable" | "withdrawn" | "competing" {
  if (
    latest.data === before?.data &&
    latest.error === before?.error &&
    latest.dataUpdateCount === before?.dataUpdateCount &&
    latest.errorUpdateCount === before?.errorUpdateCount
  ) {
    return "compatible";
  }

  if (latest.data?.state === "not_offered") {
    return "withdrawn";
  }

  if (latest.status === "error") {
    return "unavailable";
  }

  if (!latest.data) {
    return "compatible";
  }

  const current = checkInRevision(latest.data);

  const received =
    "revision" in answer ? answer.revision : checkInRevision(answer);

  return current === expected || current === received
    ? "compatible"
    : "competing";
}

function baseFor(saved: CheckInSaved | null): Writing["base"] {
  const revision = checkInRevision(saved);

  return revision ? { revision } : { reservationId: crypto.randomUUID() };
}

const commandFor = ({ text, base, operationId }: Writing): CheckInSave =>
  "revision" in base
    ? { text, expectedRevision: base.revision, operationId }
    : { text: "", expectedRevision: null, operationId: base.reservationId };

let openPages = 0;

const isAway = () => openPages === 0 || document.visibilityState === "hidden";

const pause = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

const fits = (text: string) =>
  countCharacters(text) <= CHECK_IN_MAX_CHARACTERS && canBeStored(text);

const canSend = (writing: Writing | null): writing is Writing =>
  writing !== null &&
  (writing.problem === null || writing.problem.kind === "unreachable") &&
  fits(writing.text);

function afterSave(value: Writing, base: Writing["base"]): Writing {
  return {
    ...value,
    base,
    runSave: sharePendingSave(),
    unansweredIds: [],
    problem: null,
  };
}

export function useCheckInDraft() {
  const retained = useRetainedDraft(writingResource);

  return { ...retained, value: retained.dirty ? retained.value : null };
}

const offered = ({
  keptDays,
  draft,
  blankRevision,
}: CheckInSaved): OfferedCheckIn => ({
  state: "offered",
  keptDays,
  draft,
  blankRevision,
});

const endsProblem = (next: string, problem: Problem | null) =>
  problem?.kind === "refused" ||
  (problem?.kind === "not_offered" && next === "");

function reasonFor(problem: Problem): string {
  if (problem.kind === "conflict") {
    return "Choose which text to keep.";
  }

  if (problem.kind === "refused") {
    return problem.reason;
  }

  return problem.kind === "not_offered"
    ? "Check-ins aren’t available any more. Copy your text if you want to keep it."
    : KEEP_OPEN;
}

function limitNotice(length: number): string {
  const left = CHECK_IN_MAX_CHARACTERS - length;

  if (left < 0) {
    return `Not saved. This is over the limit of ${LIMIT} characters.`;
  }

  if (left <= AT_LIMIT) {
    return `${AT_LIMIT} or fewer characters left.`;
  }

  return left <= NEAR_LIMIT ? `${NEAR_LIMIT} or fewer characters left.` : "";
}

export function useCheckInWriting(
  saved: OfferedCheckIn | null,
  readFailed: boolean,
  say: { status: (message: string) => void; limit: (message: string) => void },
) {
  const client = useQueryClient();
  const refreshing = useIsFetching({ queryKey: CHECK_IN_KEY }) > 0;
  const retained = useCheckInDraft();
  const composing = useRef(false);

  const draft = saved?.draft;
  const writing = retained.value;
  const text = writing?.text ?? draft?.text ?? "";
  const length = countCharacters(text);
  const tooMany = Math.max(length - CHECK_IN_MAX_CHARACTERS, 0);
  const storable = fits(text);
  const problem = writing?.problem ?? null;

  const receipt = problem?.kind === "conflict" ? problem.receipt : null;

  const hasCurrentAnswer = () => {
    const query = client.getQueryState<CheckInAnswer>(CHECK_IN_KEY);

    return (
      !readFailed &&
      query?.status === "success" &&
      query.fetchStatus === "idle" &&
      (saved ? query.data === saved : query.data?.state === "not_offered")
    );
  };

  const awaitingRead =
    problem?.kind === "conflict" && (refreshing || !hasCurrentAnswer());

  const confirmed =
    !awaitingRead && receipt && checkInRevision(saved) === receipt.revision;

  const { read, update, discard } = retained;

  const closed =
    saved?.readOnly ||
    (!saved && !readFailed) ||
    problem?.kind === "not_offered";

  useEffect(() => {
    if (
      closed &&
      hasLocalText(writing) &&
      read() === writing &&
      writingClosed(client.getQueryData<CheckInAnswer>(CHECK_IN_KEY))
    ) {
      update({ ...writing, problem: { kind: "not_offered" } });
    }
  }, [client, closed, read, update, writing]);

  useEffect(() => {
    if (awaitingRead || !receipt || !writing || read() !== writing) {
      return;
    }

    if (!receipt.canConfirm()) {
      update({ ...writing, problem: SESSION_ENDED });
    } else if (!confirmed) {
      update({ ...writing, problem: { kind: "conflict" } });
    } else if (
      writing.operationId === receipt.operationId ||
      (!draft && writing.text === "")
    ) {
      discard();
      say.status(draft ? "Draft saved." : "Your check-in is deleted.");
    } else {
      update(afterSave(writing, { revision: receipt.revision }));
    }
  }, [
    awaitingRead,
    confirmed,
    discard,
    draft,
    read,
    receipt,
    say,
    update,
    writing,
  ]);

  const currentRead = () =>
    readVersion(client.getQueryState<CheckInAnswer>(CHECK_IN_KEY));

  const write = (next: string) => {
    if (!retained.readDirty() && retained.read() && checkInRevision(saved)) {
      retained.discard();
    }

    const pending = retained.read();

    const now =
      pending &&
      pending === writing &&
      receipt?.canConfirm() &&
      (awaitingRead || confirmed)
        ? afterSave(pending, receipt)
        : pending;

    const standing = now?.problem ?? null;
    const base = now?.base ?? baseFor(saved);

    if (
      next === "" &&
      standing?.kind !== "conflict" &&
      ("reservationId" in base ||
        (base.revision === saved?.blankRevision &&
          !submittedBases.has(base) &&
          standing === null))
    ) {
      if (now && "reservationId" in base && submittedBases.has(base)) {
        retained.update({ ...now, text: "", problem: null }, { dirty: false });
      } else {
        retained.discard();
      }
    } else if (
      next === "" &&
      now &&
      "cleared" in base &&
      base.cleared &&
      !submittedBases.has(base) &&
      standing === null
    ) {
      retained.update({
        ...now,
        text: "",
        problem: { kind: "conflict", receipt: base },
      });
    } else {
      retained.update({
        text: next,
        base,
        startedAtRead: now ? now.startedAtRead : currentRead(),
        operationId: crypto.randomUUID(),
        sessionEnded: watchWaitingChange(),
        runSave: now?.runSave ?? sharePendingSave(),
        unansweredIds: next === "" ? [] : (now?.unansweredIds ?? []),
        problem: endsProblem(next, standing) ? null : standing,
      });
    }

    if (!composing.current) {
      say.limit(limitNotice(countCharacters(next)));
    }
  };

  const withdrawDraft = async (
    canUpdate: () => boolean,
    refusal?: { command: CheckInSave; previous: CheckInAnswer | undefined },
  ) => {
    const query = client.getQueryState<CheckInAnswer>(CHECK_IN_KEY);
    await client.cancelQueries({ queryKey: CHECK_IN_KEY });

    if (!canUpdate()) {
      return;
    }

    const cached = client.getQueryData<CheckInAnswer>(CHECK_IN_KEY);

    if (cached?.state === "offered") {
      const retainedCopy =
        refusal &&
        refusal.command.text !== "" &&
        cached.readOnly &&
        cached.draft &&
        cached.draft.revision !== refusal.command.expectedRevision &&
        (refusal.previous?.state !== "offered" ||
          cached.draft.revision !== checkInRevision(refusal.previous));

      if (!retainedCopy) {
        client.setQueryData<CheckInAnswer>(CHECK_IN_KEY, {
          state: "not_offered",
        });
      }
    }

    if (
      refusal ||
      query?.fetchStatus !== "idle" ||
      (cached?.state === "offered" && cached.draft)
    ) {
      client
        .invalidateQueries({ queryKey: CHECK_IN_KEY })
        .catch(() => undefined);
    }
  };

  const afterClear = async (
    blankRevision: string | undefined,
    canUpdate: () => boolean,
  ) => {
    await client.cancelQueries({ queryKey: checkInEntry.queryKey });

    if (!canUpdate()) {
      return;
    }

    const before = client.getQueryState<CheckInAnswer>(CHECK_IN_KEY);
    const origin = readVersion(before);
    const queuedBase = retained.read()?.base;

    const entry = await client
      .query({ ...checkInEntry, staleTime: 0 })
      .catch(() => null);

    if (!canUpdate()) {
      return;
    }

    const withdrawn =
      entry?.state === "not_offered" || (!entry && saved?.readOnly);

    if (!withdrawn) {
      if (!entry) {
        await client.invalidateQueries({ queryKey: CHECK_IN_KEY });
      }

      return;
    }

    const latest = client.getQueryState<CheckInAnswer>(CHECK_IN_KEY);
    const pending = retained.read();

    if (
      hasLocalText(pending) &&
      "revision" in pending.base &&
      pending.base.revision === blankRevision &&
      (pending.base === queuedBase || pending.startedAtRead === origin)
    ) {
      retained.update({ ...pending, problem: { kind: "not_offered" } });
    }

    const offeredNow = latest?.data?.state === "offered" ? latest.data : null;
    const changed = readVersion(latest) !== origin;

    const superseded = offeredNow?.draft
      ? changed && before?.fetchStatus === "idle"
      : changed || offeredNow?.blankRevision !== blankRevision;

    if (offeredNow && !offeredNow.readOnly && superseded) {
      client
        .invalidateQueries({ queryKey: checkInEntry.queryKey })
        .catch(() => undefined);
      client
        .invalidateQueries({ queryKey: CHECK_IN_KEY })
        .catch(() => undefined);

      return;
    }

    await withdrawDraft(canUpdate);

    if (canUpdate()) {
      client.setQueryData(checkInEntry.queryKey, { state: "not_offered" });
    }
  };

  const attempt = async (automatic: boolean): Promise<Attempt> => {
    const intent = retained.read();
    const before = client.getQueryState<CheckInAnswer>(CHECK_IN_KEY);

    if (
      intent?.text &&
      (intent.problem?.kind === "not_offered" || writingClosed(before?.data))
    ) {
      retained.update({ ...intent, problem: { kind: "not_offered" } });

      return "stop";
    }

    const sent = retained.beginSave({ automatic });

    if (!sent) {
      return "stop";
    }

    if (automatic && sent.value.sessionEnded()) {
      retained.finishSave(sent, false);
      retained.update({ ...sent.value, problem: SESSION_ENDED });

      return "stop";
    }

    const command = commandFor(sent.value);
    const canConfirm = () => sent.canDispatch() && !sent.metSessionEnd();
    submittedBases.set(sent.value.base, command.operationId);
    const outcome = await saveCheckIn(command);

    const cleared = outcome.kind === "saved" && !outcome.draft;

    const canApply = () =>
      canConfirm() &&
      (outcome.kind === "ended" ||
        (retained.readDirty() &&
          (cleared || retained.read()?.problem?.kind !== "not_offered")));

    if (outcome.kind === "not_offered" && canConfirm()) {
      await withdrawDraft(canConfirm, { command, previous: before?.data });

      if (canConfirm()) {
        client
          .invalidateQueries({ queryKey: checkInEntry.queryKey })
          .catch(() => undefined);
      }
    }

    if (!canApply()) {
      retained.finishSave(sent, false);

      return "stop";
    }

    const query = client.getQueryState<CheckInAnswer>(CHECK_IN_KEY);

    const refreshDraft =
      outcome.kind === "saved" || outcome.kind === "conflict";

    const readResult =
      query && (refreshDraft || outcome.kind === "ready")
        ? compareRead(before, query, command.expectedRevision, outcome)
        : "compatible";

    const verify =
      readResult === "competing" ||
      (refreshDraft && query && query.fetchStatus !== "idle");

    if (verify) {
      await client.cancelQueries({ queryKey: CHECK_IN_KEY });

      if (!canApply()) {
        retained.finishSave(sent, false);

        return "stop";
      }

      client
        .refetchQueries({ queryKey: CHECK_IN_KEY, type: "active" })
        .catch(() => undefined);
    }

    const pending = retained.read();

    if (cleared && pending?.problem?.kind === "not_offered") {
      const cached = client.getQueryData<CheckInAnswer>(CHECK_IN_KEY);

      if (
        cached?.state === "offered" &&
        cached.draft?.revision === command.expectedRevision
      ) {
        client.setQueryData<CheckInAnswer>(
          CHECK_IN_KEY,
          cached.readOnly ? { state: "not_offered" } : offered(outcome),
        );
      }

      client
        .invalidateQueries({ queryKey: checkInEntry.queryKey })
        .catch(() => undefined);
      retained.finishSave(sent, false);

      return "stop";
    }

    const alreadyBlank = cleared && pending?.text === "";

    const queued =
      outcome.kind === "saved" &&
      pending?.operationId !== command.operationId &&
      !alreadyBlank;

    const needsRead = readResult === "unavailable" || verify;

    const revision =
      outcome.kind === "saved" && needsRead && readResult !== "withdrawn"
        ? checkInRevision(outcome)
        : null;

    const acknowledgement = revision
      ? { revision, operationId: command.operationId, canConfirm, cleared }
      : undefined;

    if (cleared && readResult !== "withdrawn") {
      afterClear(outcome.blankRevision, canConfirm).catch(() => undefined);
    }

    if (
      (readResult === "withdrawn" && !(queued && pending?.text === "")) ||
      (needsRead && !queued)
    ) {
      retained.finishSave(sent, false);

      if (pending) {
        retained.update({
          ...pending,
          problem: { kind: "conflict", receipt: acknowledgement },
        });
      }

      return "stop";
    }

    if (
      refreshDraft &&
      !needsRead &&
      (outcome.kind === "conflict" ||
        !outcome.draft ||
        retained.read()?.operationId === command.operationId) &&
      query?.fetchStatus === "idle" &&
      query.status !== "pending"
    ) {
      const answer = offered(outcome);
      client.setQueryData<CheckInAnswer>(
        CHECK_IN_KEY,
        query.data?.state === "offered" && query.data.readOnly
          ? { ...answer, readOnly: true }
          : answer,
      );
    } else if (
      refreshDraft &&
      !verify &&
      query?.status === "pending" &&
      query.fetchStatus === "idle"
    ) {
      client
        .refetchQueries({ queryKey: CHECK_IN_KEY, type: "active" })
        .catch(() => undefined);
    }

    if (outcome.kind === "saved") {
      const current = retained.finishSave(sent, true, (value) =>
        afterSave(value, acknowledgement ?? baseFor(outcome)),
      );

      if (!current && alreadyBlank) {
        retained.update(afterSave(pending, baseFor(outcome)), { dirty: false });
      }

      if (current) {
        say.status(
          outcome.draft ? "Draft saved." : "Your check-in is deleted.",
        );
      }

      return "saved";
    }

    retained.finishSave(sent, false);

    if (outcome.kind === "ended") {
      retained.revokeRead();

      return "stop";
    }

    const now = retained.read();

    if (!now) {
      return "stop";
    }

    if (
      outcome.kind === "not_offered" &&
      command.text === "" &&
      now.text === ""
    ) {
      retained.discard();

      return "stop";
    }

    if (
      outcome.kind === "not_offered" &&
      command.text !== "" &&
      now.text === ""
    ) {
      return await attempt(automatic);
    }

    if (outcome.kind === "ready") {
      if (
        !("reservationId" in now.base) ||
        now.base.reservationId !== command.operationId ||
        now.text === "" ||
        !fits(now.text)
      ) {
        return "stop";
      }

      retained.update({
        ...now,
        base: { revision: outcome.revision },
        problem: null,
      });

      return await attempt(automatic);
    }

    if (
      outcome.kind === "conflict" &&
      now.text !== "" &&
      outcome.operationId !== null &&
      outcome.operationId !== command.operationId &&
      now.unansweredIds.includes(outcome.operationId)
    ) {
      retained.update({
        ...now,
        base: baseFor(outcome),
        unansweredIds: [],
        problem: null,
      });

      return fits(now.text) ? await attempt(automatic) : "stop";
    }

    const next: Problem =
      outcome.kind === "conflict" ? { kind: "conflict" } : outcome;

    retained.update({
      ...now,
      sessionEnded: watchWaitingChange(),
      unansweredIds:
        outcome.kind === "unreachable" &&
        command.expectedRevision !== null &&
        (now.text !== "" || command.text === "") &&
        !now.unansweredIds.includes(command.operationId)
          ? [...now.unansweredIds, command.operationId]
          : now.unansweredIds,
      problem: next,
    });

    if (next.kind === "unreachable" && now.text === "") {
      say.status(RETRY_CLEAR);
    } else if (next.kind !== "conflict") {
      say.status(`Not saved. ${reasonFor(next)}`);
    }

    return next.kind === "unreachable" ? "again" : "stop";
  };

  const save = async (automatic = true): Promise<Attempt> => {
    const now = retained.read();

    return now ? await now.runSave(() => attempt(automatic)) : "stop";
  };

  const saveUntilBack = async (): Promise<void> => {
    if (!isAway() || !retained.readDirty() || !canSend(retained.read())) {
      return;
    }

    const result = await save();

    if (result === "stop") {
      return;
    }

    if (result === "again") {
      await pause(TRY_AGAIN_AFTER_MS);
    }

    await saveUntilBack();
  };

  const due =
    retained.dirty &&
    !retained.isSaving &&
    retained.canAutosave &&
    canSend(writing);

  const wait = problem === null ? SAVE_AFTER_MS : TRY_AGAIN_AFTER_MS;

  const startSave = (automatic = true) => {
    save(automatic).catch(() => undefined);
  };

  const saveIfDue = useEffectEvent(() => {
    if (due) {
      startSave();
    }
  });

  const saveWhileAway = useEffectEvent(() => {
    if (retained.canAutosave) {
      saveUntilBack().catch(() => undefined);
    }
  });

  useEffect(() => {
    if (!due) {
      return () => undefined;
    }

    const timer = setTimeout(() => saveIfDue(), wait);

    return () => clearTimeout(timer);
  }, [due, wait]);

  useEffect(() => {
    const onVisibilityChange = () => saveWhileAway();

    openPages += 1;
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      openPages -= 1;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      saveWhileAway();
    };
  }, []);

  const statusOf = (): CheckInStatus => {
    if (!writing) {
      return draft ? { kind: "saved", draft } : { kind: "nothing_saved" };
    }

    if (closed && !storable) {
      return {
        kind: "not_saved",
        reason: reasonFor({ kind: "not_offered" }),
        canTryAgain: false,
      };
    }

    if (tooMany > 0) {
      return {
        kind: "not_saved",
        reason: `This is ${tooMany.toLocaleString("en-US")} ${tooMany === 1 ? "character" : "characters"} over the limit of ${LIMIT}. Shorten it to save it.`,
        canTryAgain: false,
      };
    }

    if (!storable) {
      return {
        kind: "not_saved",
        reason: "This text has a character that can’t be saved.",
        canTryAgain: false,
      };
    }

    if (problem?.kind === "unreachable" && text === "") {
      return { kind: "unconfirmed", reason: RETRY_CLEAR, canTryAgain: true };
    }

    if (awaitingRead) {
      return {
        kind: text === "" || receipt ? "unconfirmed" : "not_saved",
        reason: "The saved check-in is unavailable. Keep this tab open.",
        canTryAgain: false,
      };
    }

    if (problem?.kind === "conflict" && text === "") {
      return draft
        ? {
            kind: "unconfirmed",
            reason: "Choose whether to keep or delete the saved check-in.",
            canTryAgain: false,
          }
        : { kind: "nothing_saved" };
    }

    if (problem) {
      return {
        kind: "not_saved",
        reason: reasonFor(
          problem.kind === "conflict" && !saved
            ? { kind: "not_offered" }
            : problem,
        ),
        canTryAgain:
          problem.kind !== "conflict" && problem.kind !== "not_offered",
      };
    }

    return retained.isSaving || retained.canAutosave
      ? { kind: "saving" }
      : {
          kind: "not_saved",
          reason: KEEP_OPEN,
          canTryAgain: true,
        };
  };

  const conflictToResolve = () => {
    const now = retained.read();

    return now?.problem?.kind === "conflict" && hasCurrentAnswer() ? now : null;
  };

  return {
    text,
    length,
    nearLimit: CHECK_IN_MAX_CHARACTERS - length <= NEAR_LIMIT,
    tooMany,
    storable,
    canWrite: retained.canWrite,
    closed,
    canDelete: Boolean(saved?.readOnly && draft && !writing),
    canDiscard:
      closed &&
      writing !== null &&
      text !== "" &&
      problem?.kind !== "conflict" &&
      !retained.isSaving,
    discard: retained.discard,
    isSaving: retained.isSaving,
    status: statusOf(),
    conflict: problem?.kind === "conflict" && !awaitingRead && !confirmed,
    write,
    startComposing: () => {
      composing.current = true;
    },
    endComposing: () => {
      composing.current = false;
      say.limit(limitNotice(countCharacters(retained.read()?.text ?? text)));
    },
    leaveField: () => {
      if (due && problem === null) {
        startSave();
      }
    },
    tryAgain: () => startSave(false),
    keepMine: () => {
      const now = conflictToResolve();

      if (!now || !saved) {
        return;
      }

      retained.update({
        ...now,
        base: baseFor(saved),
        startedAtRead: currentRead(),
        operationId: crypto.randomUUID(),
        sessionEnded: watchWaitingChange(),
        unansweredIds: [],
        problem: null,
      });
      startSave();
    },
    takeOther: () => {
      if (conflictToResolve()) {
        retained.discard();
      }
    },
  };
}
