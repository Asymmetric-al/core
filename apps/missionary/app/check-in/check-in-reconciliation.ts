interface Receipt {
  readonly revision: string;
  readonly operationId: string;
  readonly canConfirm: () => boolean;
  readonly cleared: boolean;
}

export type Problem =
  | { readonly kind: "conflict"; readonly receipt?: Receipt }
  | { readonly kind: "refused"; readonly reason: string }
  | { readonly kind: "not_offered" }
  | { readonly kind: "unreachable" };

export interface Writing {
  readonly text: string;
  readonly base: { revision: string } | { reservationId: string } | Receipt;
  readonly startedAtRead: ReadVersion | null;
  readonly operationId: string;
  readonly sessionEnded: () => boolean;
  readonly runSave: (start: () => Promise<Attempt>) => Promise<Attempt>;
  readonly unansweredIds: readonly string[];
  readonly problem: Problem | null;
}

export type Attempt = "saved" | "again" | "stop";

export interface ReadVersion {
  readonly count: number;
}

export type ReadResult =
  | "compatible"
  | "unavailable"
  | "withdrawn"
  | "competing";

export const commandFor = ({ text, base, operationId }: Writing) =>
  "revision" in base
    ? { text, expectedRevision: base.revision, operationId }
    : { text: "", expectedRevision: null, operationId: base.reservationId };

const endsProblem = (next: string, problem: Problem | null) =>
  problem?.kind === "refused" ||
  (problem?.kind === "not_offered" && next === "");

type Edit =
  | { kind: "discard" }
  | { kind: "retain"; value: Writing; dirty: boolean }
  | {
      kind: "write";
      value: Pick<Writing, "base" | "text" | "problem" | "unansweredIds">;
    };

export function reconcileEdit(
  now: Writing | null,
  next: string,
  base: Writing["base"],
  submitted: boolean,
  blankRevision: string | undefined,
): Edit {
  const standing = now?.problem ?? null;

  if (next === "" && standing?.kind !== "conflict") {
    if ("reservationId" in base) {
      return now && submitted
        ? {
            kind: "retain",
            value: { ...now, text: "", problem: null },
            dirty: false,
          }
        : { kind: "discard" };
    }

    if (!submitted && standing === null) {
      if (base.revision === blankRevision) {
        return { kind: "discard" };
      }

      if (now && "cleared" in base && base.cleared) {
        return {
          kind: "retain",
          value: {
            ...now,
            text: "",
            problem: { kind: "conflict", receipt: base },
          },
          dirty: true,
        };
      }
    }
  }

  return {
    kind: "write",
    value: {
      text: next,
      base,
      unansweredIds: next === "" ? [] : (now?.unansweredIds ?? []),
      problem: endsProblem(next, standing) ? null : standing,
    },
  };
}

type Reply =
  | { kind: "conflict"; problem: Problem }
  | {
      kind: "apply";
      receipt: Receipt | undefined;
      completedClear: Writing | null;
      updateCache: boolean;
    };

export function reconcileReply(
  pending: Writing | null,
  saved: Receipt | undefined,
  read: ReadResult,
  verifying: boolean,
): Reply {
  const completedClear =
    saved?.cleared && pending?.text === "" ? pending : null;

  const queued =
    saved && pending?.operationId !== saved.operationId && !completedClear;

  const needsRead = read === "unavailable" || verifying;
  const receipt = needsRead && read !== "withdrawn" ? saved : undefined;

  if (
    (read === "withdrawn" && !(queued && pending?.text === "")) ||
    (needsRead && !queued)
  ) {
    return { kind: "conflict", problem: { kind: "conflict", receipt } };
  }

  return {
    kind: "apply",
    receipt,
    completedClear,
    updateCache: !needsRead && (!queued || saved.cleared),
  };
}

type UnfinishedSave =
  | { kind: "ready"; revision: string }
  | { kind: "conflict"; operationId: string | null; revision: string | null }
  | Exclude<Problem, { kind: "conflict" }>;

type Recovery =
  | { kind: "discard" }
  | { kind: "stop" }
  | { kind: "retry" }
  | {
      kind: "rebase";
      revision: string | null;
      unansweredIds: readonly string[];
      retry: boolean;
    }
  | { kind: "problem"; problem: Problem; unansweredIds: readonly string[] };

export function recoverSave(
  now: Writing,
  command: ReturnType<typeof commandFor>,
  outcome: UnfinishedSave,
  storable: boolean,
): Recovery {
  if (outcome.kind === "not_offered" && now.text === "") {
    return command.text === "" ? { kind: "discard" } : { kind: "retry" };
  }

  if (outcome.kind === "ready") {
    if (
      !("reservationId" in now.base) ||
      now.base.reservationId !== command.operationId ||
      now.text === "" ||
      !storable
    ) {
      return { kind: "stop" };
    }

    return {
      kind: "rebase",
      revision: outcome.revision,
      unansweredIds: now.unansweredIds,
      retry: true,
    };
  }

  if (
    outcome.kind === "conflict" &&
    now.text !== "" &&
    outcome.operationId !== null &&
    outcome.operationId !== command.operationId &&
    now.unansweredIds.includes(outcome.operationId)
  ) {
    return {
      kind: "rebase",
      revision: outcome.revision,
      unansweredIds: [],
      retry: storable,
    };
  }

  const unanswered =
    outcome.kind === "unreachable" &&
    command.expectedRevision !== null &&
    (now.text !== "" || command.text === "") &&
    !now.unansweredIds.includes(command.operationId);

  return {
    kind: "problem",
    problem: outcome.kind === "conflict" ? { kind: "conflict" } : outcome,
    unansweredIds: unanswered
      ? [...now.unansweredIds, command.operationId]
      : now.unansweredIds,
  };
}
