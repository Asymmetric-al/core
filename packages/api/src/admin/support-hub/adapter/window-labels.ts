import { readAllPages } from "../../../shared/read-all-pages";

import type { SupportLabel } from "@asym/database/collections/support-hub.schema";
import type { Tables } from "@asym/database/types";

type Assignment = Pick<
  Tables<"support_conversation_labels">,
  "conversation_id" | "label_id"
>;

interface AssignmentPage {
  from: number;
  to: number;
  ids?: readonly string[];
  probe?: boolean;
}

const ID_FILTER_BUDGET = 6000;
const ENCODED_COMMA_LENGTH = 3;
const CONCURRENT_BATCHES = 3;
const ASSIGNMENT_PAGE_SIZE = 1000;

function conversationBatches(rows: readonly { id: string }[]) {
  const batches: string[][] = [];
  let batch: string[] = [];
  let length = 0;

  for (const { id } of rows) {
    if (!/^[\w-]+$/.test(id) || id.length > ID_FILTER_BUDGET) {
      return null;
    }

    if (length + id.length > ID_FILTER_BUDGET) {
      batches.push(batch);
      batch = [];
      length = 0;
    }

    batch.push(id);
    length += id.length + ENCODED_COMMA_LENGTH;
  }

  if (batch.length > 0) {
    batches.push(batch);
  }

  return batches;
}

export async function readWindowAssignments(
  rows: readonly { id: string }[],
  read: (page: AssignmentPage) => Promise<Assignment[]>,
) {
  const batches = conversationBatches(rows);

  const allPages = (ids?: readonly string[], offset = 0) =>
    readAllPages(
      async (from, to) => ({
        data: await read({ from: from + offset, to: to + offset, ids }),
        error: null,
      }),
      ASSIGNMENT_PAGE_SIZE,
    );

  if (!batches) {
    return await allPages();
  }

  const prefix: Assignment[] = [];

  for (let i = 0; i < 2; i += 1) {
    const page = await read({
      from: prefix.length,
      to: prefix.length + ASSIGNMENT_PAGE_SIZE - 1,
    });

    if (page.length === 0) {
      return prefix;
    }

    prefix.push(...page);
  }

  const crossover = batches.length * prefix.length;
  const probe = await read({ from: crossover, to: crossover, probe: true });

  if (probe.length === 0) {
    return [...prefix, ...(await allPages(undefined, prefix.length))];
  }

  const assignments: Assignment[][] = [];

  for (let i = 0; i < batches.length; i += CONCURRENT_BATCHES) {
    const pages = await Promise.all(
      batches.slice(i, i + CONCURRENT_BATCHES).map((ids) => allPages(ids)),
    );

    assignments.push(...pages);
  }

  return assignments.flat();
}

export function windowLabelsById(
  assignments: readonly Assignment[],
  labels: ReadonlyMap<string, SupportLabel>,
) {
  const byConversation = new Map<string, SupportLabel[]>();

  for (const { conversation_id: id, label_id: labelId } of assignments) {
    const label = labels.get(labelId);

    if (label) {
      const current = byConversation.get(id) ?? [];

      if (!current.includes(label)) {
        current.push(label);
        byConversation.set(id, current);
      }
    }
  }

  return byConversation;
}
