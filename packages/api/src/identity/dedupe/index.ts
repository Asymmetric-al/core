import { serverEnv } from "@asym/env";
import { z } from "zod";

import { staffRefusalError } from "../staff-refusal";
import { ApiHttpError } from "../../shared/api-http-error";

export const scanEnabled = () =>
  String(serverEnv.CRM_DUPLICATE_SCAN_ENABLED) === "true";

const count = z.int().nonnegative();

const answer = z.union([
  z.strictObject({ busy: z.literal(true) }),
  z.strictObject({
    filed: z.strictObject({ high: count, possible: count, low: count }),
    more: z.boolean(),
    crowded: count,
  }),
]);

type Batch = z.infer<typeof answer>;

type Reply = { data: unknown; error: { code?: string; hint?: string } | null };

export type Search = (id: string, limit: number) => Promise<Reply>;

const workerBatch = z.union([
  answer,
  z.strictObject({ failed: z.literal(true) }),
]);

type StepResult = z.infer<typeof workerBatch> | { scan_id: string }[];

export type Step = (
  name: string,
  work: () => Promise<StepResult>,
) => Promise<StepResult>;

type Human = { tenantId: string; next: Search };

type Worker = { scanId: string; position: number; next: Search; step: Step };

type Progress = Extract<Batch, { more: boolean }> & {
  busy?: true;
  failed?: true;
};

async function readBatch(
  request: Search,
  id: string,
  limit: number,
): Promise<Batch> {
  const { data, error } = await request(id, limit);

  if (error?.code === "42501") {
    throw staffRefusalError(error) ?? new ApiHttpError(403, "Search refused.");
  }

  const reply = answer.safeParse(data);

  if (error || !reply.success) {
    throw new Error("duplicate_scan_unavailable");
  }

  return reply.data;
}

export function scan(target: Human): Promise<Batch>;
export function scan(target: Worker): Promise<Progress>;
export async function scan(target: Human | Worker): Promise<Batch | Progress> {
  if ("tenantId" in target) {
    return await readBatch(target.next, target.tenantId, 25);
  }

  const filed = { high: 0, possible: 0, low: 0 };
  let crowded = 0;

  for (let i = 0; i < 20; i += 1) {
    const batch = workerBatch.parse(
      await target.step(`search-${target.position}-batch-${i}`, () =>
        readBatch(target.next, target.scanId, 100).catch(() => ({
          failed: true as const,
        })),
      ),
    );

    if ("busy" in batch || "failed" in batch) {
      return { ...batch, filed, crowded, more: true };
    }

    filed.high += batch.filed.high;
    filed.possible += batch.filed.possible;
    filed.low += batch.filed.low;
    crowded = batch.crowded;

    if (
      !batch.more ||
      batch.filed.high + batch.filed.possible + batch.filed.low === 0
    ) {
      return { filed, crowded, more: batch.more };
    }
  }

  return { filed, crowded, more: true };
}

export interface ScanStore {
  due: (limit: number) => Promise<Reply>;
  next: Search;
}

const anchors = z.array(z.strictObject({ scan_id: z.guid() })).max(40);

export async function scanDue(step: Step, store: ScanStore) {
  const ids = anchors.parse(
    await step("due-searches", async () => {
      const { data, error } = await store.due(40).catch(() => {
        throw new Error("duplicate_scan_unavailable");
      });

      const found = anchors.safeParse(data);

      if (error || !found.success) {
        throw new Error("duplicate_scan_unavailable");
      }

      return found.data;
    }),
  );

  const failed: string[] = [];

  const totals = {
    failed: 0,
    finished: 0,
    busy: 0,
    remaining: 0,
    filed: 0,
    crowded: 0,
  };

  for (const [position, row] of ids.entries()) {
    const result = await scan({
      scanId: row.scan_id,
      position,
      next: store.next,
      step,
    });

    totals.filed +=
      result.filed.high + result.filed.possible + result.filed.low;
    totals.crowded += result.crowded;

    if (result.failed) {
      failed.push(row.scan_id);
    } else if (result.busy) {
      totals.busy += 1;
    } else if (result.more) {
      totals.remaining += 1;
    } else {
      totals.finished += 1;
    }
  }

  if (failed.length > 0) {
    throw new Error(`duplicate_scan_failed: ${failed.join(",")}`);
  }

  return totals;
}
