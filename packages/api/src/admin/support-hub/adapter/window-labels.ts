import { readAllPages } from "../../../shared/read-all-pages";

import type { Tables } from "@asym/database/types";

export type LabelAssignment = Pick<
  Tables<"support_conversation_labels">,
  "conversation_id" | "label_id"
>;

export interface AssignmentPage {
  from: number;
  to: number;
  ids?: readonly string[];
  count?: boolean;
  probe?: boolean;
  since?: string;
}

type ReadAssignments = (page: AssignmentPage) => Promise<{
  data: (LabelAssignment & { created_at?: string })[];
  count: number | null;
}>;

const ID_FILTER_BUDGET = 6000;
const ENCODED_COMMA_LENGTH = 3;
const CONCURRENT_BATCHES = 3;
const ASSIGNMENT_PAGE_SIZE = 1000;
const MIN_ASSIGNMENT_BYTES = '{"conversation_id":"","label_id":""}'.length;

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

function batchesSaveReadsAndBytes(
  batches: readonly string[][],
  labelCount: number,
  pageSize: number,
  total: number,
) {
  const remaining = total - pageSize;
  let batchPages = 0;
  let batchRows = 0;

  for (const ids of batches) {
    const rows = ids.length * labelCount;
    batchPages += Math.ceil(rows / pageSize) + 1;
    batchRows += rows;
  }

  return (
    batchPages < Math.ceil(remaining / pageSize) &&
    batchPages * ID_FILTER_BUDGET <
      (remaining - batchRows) * MIN_ASSIGNMENT_BYTES
  );
}

function readAssignmentPages(
  read: ReadAssignments,
  offset: number,
  ids?: readonly string[],
) {
  let since: string | undefined;
  let skipped = 0;

  return readAllPages(async (from, to) => {
    const { data } = await read({
      from: offset + from - skipped,
      to: offset + to - skipped,
      ids,
      since,
    });

    const last = data.at(-1)?.created_at;

    if (!ids && last && data[0]?.created_at !== last) {
      const firstAtTime = data.findIndex((row) => row.created_at === last);
      skipped = offset + from + firstAtTime;
      since = last;
    }

    return { data, error: null };
  }, ASSIGNMENT_PAGE_SIZE);
}

export async function readWindowAssignments(
  rows: readonly { id: string }[],
  read: ReadAssignments,
  labelsAllowBatches: (
    fits: (labelCount: number) => boolean,
  ) => Promise<boolean>,
) {
  const { data: prefix, count } = await read({
    from: 0,
    to: ASSIGNMENT_PAGE_SIZE - 1,
    count: true,
  });

  if (prefix.length === 0) {
    return prefix;
  }

  const tenantAssignments = async () => [
    ...prefix,
    ...(await readAssignmentPages(read, prefix.length)),
  ];

  if (
    count === null ||
    !Number.isSafeInteger(count) ||
    count <= rows.length + prefix.length
  ) {
    return await tenantAssignments();
  }

  const batches = conversationBatches(rows);

  if (!batches) {
    return await tenantAssignments();
  }

  const fits = (labelCount: number) =>
    batchesSaveReadsAndBytes(batches, labelCount, prefix.length, count);

  if (!fits(0) || !(await labelsAllowBatches(fits))) {
    return await tenantAssignments();
  }

  const assignments: LabelAssignment[][] = [];

  for (let i = 0; i < batches.length; i += CONCURRENT_BATCHES) {
    const pages = await Promise.all(
      batches
        .slice(i, i + CONCURRENT_BATCHES)
        .map((ids) => readAssignmentPages(read, 0, ids)),
    );

    assignments.push(...pages);
  }

  const growth = await read({ from: count, to: count, probe: true });

  if (growth.data.length > 0) {
    assignments.push(await readAssignmentPages(read, count));
  }

  return assignments.flat();
}
