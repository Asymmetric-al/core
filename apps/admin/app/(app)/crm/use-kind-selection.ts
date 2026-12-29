"use client";

import { useSetCrmPartyKind } from "@asym/database/hooks";
import type { PartyListQuery } from "@asym/database/hooks";
import { PARTY_KIND_LIMIT } from "@asym/database/types";
import type {
  PartyKindResult,
  PartyListRow,
  PartyKindRequest,
} from "@asym/database/types";
import { readErrorStatus } from "@asym/database/load-failure";
import { useMC } from "@asym/lib/mission-control/context";
import type {
  DataGridRow,
  RowSelectionState,
} from "@asym/ui/components/data-grid-panel";
import { functionalUpdate } from "@asym/ui/components/shadcn/data-table/tanstack";
import type { Updater } from "@asym/ui/components/shadcn/data-table/tanstack";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { runDetached } from "../_lib/route-guards";
import type { PartyListState } from "./list-address";

export type Choice = "person" | PartyListRow["orgType"];

const terms: Record<NonNullable<Choice>, [string, string]> = {
  person: ["a person", "people"],
  church: ["a church", "churches"],
  agency: ["an agency", "agencies"],
  school: ["a school", "schools"],
  foundation: ["a foundation", "foundations"],
  business: ["a business", "businesses"],
  partner: ["a partner", "partners"],
  daf_sponsor: ["a donor-advised fund sponsor", "donor-advised fund sponsors"],
};

export function describeKind(choice: Choice, count: number) {
  const names =
    choice === null ? ["an organization", "organizations"] : terms[choice];

  return names[count === 1 ? 0 : 1];
}

export interface Question {
  choice: Choice;
  rows: PartyListRow[];
}

interface Feedback {
  summary: string;
  refused: { id: string; name: string; reason: string }[];
  refreshable?: boolean;
}

interface Selection {
  key: string;
  selected: RowSelectionState;
  question?: Question;
  pending?: boolean;
  feedback?: Feedback;
  focusResult?: boolean;
}

function announceAway(result: Feedback, failed = false) {
  if (failed) {
    toast.error(result.summary);

    return;
  }

  if (result.refused.length) {
    const extra = result.refused.length - 3;

    const details = result.refused
      .slice(0, 3)
      .map(({ name, reason }) => `${name} — ${reason}`)
      .join(" ");

    toast.warning(result.summary, {
      description: extra > 0 ? `${details} (+${extra} more)` : details,
    });

    return;
  }

  toast.success(result.summary);
}

function explanation(
  code: Extract<PartyKindResult, { outcome: "refused" }>["code"],
  row: PartyListRow,
) {
  if (code === "not_found") {
    return {
      reason: "This record is no longer available. Refresh the list.",
      refreshable: true,
    };
  }

  if (code === "record_closed") {
    return {
      reason: "This record is closed, so it can't be marked here.",
      refreshable: false,
    };
  }

  return row.isWorker
    ? {
        reason: "This is a worker, so it can only be a person.",
        refreshable: false,
      }
    : {
        reason:
          "This record was already marked as something else. Refresh the list to see it.",
        refreshable: true,
      };
}

function failureFeedback(error: Error | null, count: number): Feedback {
  const status = readErrorStatus(error);

  if (status === 401) {
    return {
      summary: "Your session has ended. Sign in again, then try once more.",
      refused: [],
    };
  }

  if (status === 403) {
    return {
      summary: "You no longer have access to these records.",
      refused: [],
    };
  }

  if (status === 404) {
    return {
      summary:
        count === 1
          ? "This record couldn't be found. Refresh the list."
          : "These records couldn't be found. Refresh the list.",
      refused: [],
      refreshable: true,
    };
  }

  if (status === 410) {
    return {
      summary:
        count === 1
          ? "This record is no longer available. Refresh the list."
          : "These records are no longer available. Refresh the list.",
      refused: [],
      refreshable: true,
    };
  }

  return {
    summary:
      "We couldn’t confirm what was saved. Check the records or try again.",
    refused: [],
  };
}

function summarize(
  { choice, rows }: Question,
  records: PartyKindResult[],
): Feedback {
  const changed = records.filter((r) => r.outcome === "changed").length;
  const same = records.filter((r) => r.outcome === "unchanged").length;
  let refreshable = false;

  const refused = records.flatMap((r, i) => {
    const row = rows[i];

    if (r.outcome !== "refused" || !row) {
      return [];
    }

    const detail = explanation(r.code, row);

    if (detail.refreshable) {
      refreshable = true;
    }

    return [
      {
        id: r.partyId,
        name: row.displayName,
        reason: detail.reason,
      },
    ];
  });

  const summary = [];

  if (changed) {
    summary.push(
      `${changed} ${changed === 1 ? "record is" : "records are"} ${describeKind(choice, changed)} now.`,
    );
  }

  if (same) {
    if (choice === "person") {
      summary.push(
        same === 1
          ? "1 record was already a person."
          : `${same} records were already people.`,
      );
    } else {
      summary.push(
        same === 1
          ? "1 record was already an organization. Its type was not changed."
          : `${same} records were already organizations. Their types were not changed.`,
      );
    }
  }

  if (refused.length) {
    summary.push(
      `${refused.length} ${refused.length === 1 ? "record needs" : "records need"} attention.`,
    );
  }

  return { summary: summary.join(" "), refused, refreshable };
}

function request({ choice, rows }: Question): PartyKindRequest {
  const partyIds = rows.map((row) => row.id);

  if (choice === "person") {
    return { partyIds, kind: "person" };
  }

  return choice === null
    ? { partyIds, kind: "org" }
    : { partyIds, kind: "org", orgType: choice };
}

export function useKindSelection(
  state: PartyListState,
  start: string | null,
  rows: PartyListRow[],
) {
  const { hasCapability } = useMC();
  const { filters, scope } = state;

  const enabled =
    hasCapability("admin.crm.manage") &&
    scope === "all" &&
    "and" in filters &&
    filters.and.some(
      (entry) =>
        "field" in entry &&
        entry.field === "kind" &&
        entry.op === "in" &&
        entry.value.length === 1 &&
        entry.value[0] === null,
    );

  const query: PartyListQuery = {
    scope: state.scope,
    search: state.search,
    filters: state.filters,
    sort: state.sort,
    after: start,
  };

  const key = enabled ? JSON.stringify(query) : "";
  const [selection, setSelection] = useState<Selection>({ key, selected: {} });
  const mutation = useSetCrmPartyKind();
  const mounted = useRef(true);
  const activeQuestion = useRef<Question | undefined>(undefined);
  const sent = useRef<Question | null>(null);

  useEffect(() => {
    mounted.current = true;

    return () => {
      mounted.current = false;
    };
  }, []);

  const selectable = new Set(
    rows.flatMap((row) => (row.kind === null ? [row.id] : [])),
  );

  const base = key === selection.key ? selection : { key, selected: {} };

  const pruned = Object.keys(base.selected).some((id) => !selectable.has(id))
    ? Object.fromEntries(
        Object.entries(base.selected).filter(([id]) => selectable.has(id)),
      )
    : base.selected;

  const listChanged = Boolean(
    base.question &&
    !base.pending &&
    base.question.rows.some((row) => !selectable.has(row.id)),
  );

  const feedback = listChanged
    ? {
        summary: "The list changed before you confirmed. Nothing was marked.",
        refused: [],
      }
    : base.feedback;

  if (key !== selection.key || pruned !== selection.selected || listChanged) {
    setSelection(
      listChanged
        ? {
            ...base,
            selected: pruned,
            question: undefined,
            pending: false,
            feedback,
            focusResult: true,
          }
        : { ...base, selected: pruned },
    );
  }

  const question = listChanged ? undefined : base.question;
  const selected = pruned;
  const chosen = rows.filter((row) => row.kind === null && selected[row.id]);

  const leading = rows
    .filter((row) => row.kind === null)
    .slice(0, PARTY_KIND_LIMIT);

  const firstChecked =
    leading.length > 0 &&
    chosen.length === leading.length &&
    leading.every((row) => selected[row.id]);

  const full = chosen.length === PARTY_KIND_LIMIT;
  const pending = Boolean(base.pending && question);
  const focusResult = listChanged ? true : Boolean(base.focusResult);

  const first = {
    checked: firstChecked,
    partial: chosen.length > 0 && !firstChecked,
    toggle: () => {
      setSelection({
        ...base,
        key,
        selected: firstChecked
          ? {}
          : Object.fromEntries(leading.map((row) => [row.id, true])),
        focusResult: false,
      });
    },
  };

  useLayoutEffect(() => {
    activeQuestion.current = question;
  }, [question]);

  const canSelect = ({ original: row }: DataGridRow<PartyListRow>) =>
    row.kind === null && (!full || Boolean(selected[row.id]));

  function select(update: Updater<RowSelectionState>) {
    const next = functionalUpdate(update, selected);

    const kept = chosen.filter((row) => next[row.id]);

    const added = rows.filter(
      (row) => row.kind === null && next[row.id] && !selected[row.id],
    );

    const ids = [...kept, ...added].slice(0, PARTY_KIND_LIMIT);

    setSelection({
      ...base,
      key,
      selected: Object.fromEntries(ids.map((row) => [row.id, true])),
      focusResult: false,
    });
  }

  function ask(choice: Choice, row?: PartyListRow) {
    const targets = row
      ? rows.filter((entry) => entry.id === row.id && entry.kind === null)
      : chosen;

    if (!targets.length) {
      return;
    }

    setSelection({
      ...base,
      selected,
      question: { choice, rows: targets },
      focusResult: false,
    });
  }

  function finish(submitted: Question, result: Feedback) {
    setSelection((current) => {
      if (current.question !== submitted) {
        return current;
      }

      const submittedIds = new Set(submitted.rows.map((row) => row.id));
      const refusedIds = new Set(result.refused.map(({ id }) => id));

      const next = Object.fromEntries(
        Object.entries(current.selected).filter(
          ([id]) => !submittedIds.has(id) || refusedIds.has(id),
        ),
      );

      return {
        key: current.key,
        selected: next,
        feedback: result,
        focusResult: true,
      };
    });
  }

  function confirm() {
    if (!question || sent.current === question) {
      return;
    }

    const submitted = question;
    sent.current = submitted;
    setSelection((current) =>
      current.question === submitted
        ? { ...current, feedback: undefined, pending: true, focusResult: false }
        : current,
    );

    async function send() {
      try {
        const { records } = await mutation.mutateAsync({
          input: request(submitted),
          query,
        });

        const result = summarize(submitted, records);
        const here = mounted.current && activeQuestion.current === submitted;
        finish(submitted, result);

        if (!here) {
          announceAway(result);
        }
      } catch (error) {
        const result = failureFeedback(
          error instanceof Error ? error : null,
          submitted.rows.length,
        );

        const here = mounted.current && activeQuestion.current === submitted;

        setSelection((current) =>
          current.question === submitted
            ? {
                ...current,
                question: undefined,
                pending: false,
                feedback: result,
                focusResult: true,
              }
            : current,
        );

        if (!here) {
          announceAway(result, true);
        }
      } finally {
        if (sent.current === submitted) {
          sent.current = null;
        }
      }
    }

    runDetached(send());
  }

  return {
    enabled,
    selected,
    select,
    first,
    canSelect,
    ask,
    confirm,
    question,
    feedback,
    focusResult,
    full,
    count: chosen.length,
    pending,
    cancel: () =>
      setSelection({
        ...base,
        question: undefined,
        pending: false,
        focusResult: false,
      }),
  };
}

export type KindSelection = ReturnType<typeof useKindSelection>;
