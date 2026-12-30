import { assert, describe, expect, it } from "vitest";

import { dispatchRecoveryScan } from "../../../../../packages/api/src/workflows/functions/dispatch-recovery-scan";
import { duplicateScan } from "../../../../../packages/api/src/workflows/functions/duplicate-scan";
import { fileCleanup } from "../../../../../packages/api/src/workflows/functions/file-cleanup";
import { givingContractCheck } from "../../../../../packages/api/src/workflows/functions/giving-contract-check";
import { importSchedule } from "../../../../../packages/api/src/workflows/functions/import-schedule";
import { mailSchedule } from "../../../../../packages/api/src/workflows/functions/mail-schedule";
import { mediaPurge } from "../../../../../packages/api/src/workflows/functions/media-purge";
import { moneySchedule } from "../../../../../packages/api/src/workflows/functions/money-schedule";
import { receiptFileSchedule } from "../../../../../packages/api/src/workflows/functions/receipt-file-schedule";
import { settlementSchedule } from "../../../../../packages/api/src/workflows/functions/settlement-schedule";

const INNGEST_FREE_MONTHLY_EXECUTIONS = 50_000;
const MINUTES_IN_31_DAYS = 31 * 24 * 60;

type CronTrigger = { cron: string };

function getSingleCronTrigger(
  triggers: readonly unknown[] | undefined,
): string {
  const crons = (triggers ?? []).filter(
    (trigger): trigger is CronTrigger =>
      typeof trigger === "object" &&
      trigger !== null &&
      "cron" in trigger &&
      typeof trigger.cron === "string",
  );

  expect(crons).toHaveLength(1);

  const cron1 = crons[0];
  assert.isDefined(cron1);

  return cron1.cron;
}

function runsPer31Days(cron: string): number {
  const everyNMinutes = /^\*\/(\d+) \* \* \* \*$/.exec(cron);

  if (everyNMinutes) {
    const minutes = Number(everyNMinutes[1]);
    assert.isAbove(minutes, 0);

    return Math.floor(MINUTES_IN_31_DAYS / minutes);
  }

  const hourly = /^\d+ \* \* \* \*$/.exec(cron);

  if (hourly) {
    return 31 * 24;
  }

  const daily = /^\d+ \d+ \* \* \*$/.exec(cron);

  if (daily) {
    return 31;
  }

  throw new Error(`Unsupported recovery cron expression in test: ${cron}`);
}

describe("workflow recovery cron cadence (free-tier execution budget)", () => {
  const scans = [
    {
      name: "crm-duplicate-scan",
      fn: duplicateScan,
      expectedCron: "23 3 * * *",
      stepsPerRun: 0,
    },
    {
      name: "import-schedule",
      fn: importSchedule,
      expectedCron: "*/10 * * * *",
      stepsPerRun: 0,
    },
    {
      name: "workflow-dispatch-recovery-scan",
      fn: dispatchRecoveryScan,
      expectedCron: "*/30 * * * *",
      stepsPerRun: 1,
    },
    {
      name: "money-schedule",
      fn: moneySchedule,
      expectedCron: "*/30 * * * *",
      stepsPerRun: 0,
    },
    {
      name: "mail-schedule",
      fn: mailSchedule,
      expectedCron: "*/30 * * * *",
      stepsPerRun: 0,
    },
    {
      name: "media-purge",
      fn: mediaPurge,
      expectedCron: "0 4 * * *",
      stepsPerRun: 0,
    },
    {
      name: "receipt-file-schedule",
      fn: receiptFileSchedule,
      expectedCron: "*/30 * * * *",
      stepsPerRun: 0,
    },
    {
      name: "file-cleanup",
      fn: fileCleanup,
      expectedCron: "*/30 * * * *",
      stepsPerRun: 0,
    },
    {
      name: "settlement-schedule",
      fn: settlementSchedule,
      expectedCron: "43 * * * *",
      stepsPerRun: 0,
    },
    {
      name: "giving-contract-check",
      fn: givingContractCheck,
      expectedCron: "17 * * * *",
      stepsPerRun: 0,
    },
  ] as const;

  it("runs imports every ten minutes and preserves the other schedules", () => {
    for (const scan of scans) {
      const cron = getSingleCronTrigger(scan.fn.opts.triggers);
      expect(cron, scan.name).toBe(scan.expectedCron);
    }
  });

  it("keeps the 31-day baseline with duplicate searches off at 14,942 executions, below the free-plan cap", () => {
    let totalExecutions = 0;

    for (const scan of scans) {
      const cron = getSingleCronTrigger(scan.fn.opts.triggers);

      totalExecutions += runsPer31Days(cron) * (scan.stepsPerRun + 1);
    }

    expect(totalExecutions).toBe(14_942);
    expect(totalExecutions).toBeLessThanOrEqual(15_000);
    expect(totalExecutions).toBeLessThan(INNGEST_FREE_MONTHLY_EXECUTIONS);
  });
});
