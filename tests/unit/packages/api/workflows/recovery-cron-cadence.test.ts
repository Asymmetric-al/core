import { describe, expect, it } from "vitest";

import { dispatchRecoveryScan } from "../../../../../packages/api/src/workflows/functions/dispatch-recovery-scan";
import { mailSchedule } from "../../../../../packages/api/src/workflows/functions/mail-schedule";
import { mediaPurge } from "../../../../../packages/api/src/workflows/functions/media-purge";
import { moneySchedule } from "../../../../../packages/api/src/workflows/functions/money-schedule";

const INNGEST_FREE_MONTHLY_EXECUTIONS = 50_000;
const MINUTES_IN_31_DAYS = 31 * 24 * 60;

type CronTrigger = { cron: string };

function getSingleCronTrigger(
  triggers: ReadonlyArray<unknown> | undefined,
): string {
  const crons = (triggers ?? []).filter(
    (trigger): trigger is CronTrigger =>
      typeof trigger === "object" &&
      trigger !== null &&
      "cron" in trigger &&
      typeof (trigger as { cron?: unknown }).cron === "string",
  );
  expect(crons).toHaveLength(1);
  return crons[0]!.cron;
}

function runsPer31Days(cron: string): number {
  const everyNMinutes = /^\*\/(\d+) \* \* \* \*$/.exec(cron);
  if (everyNMinutes) {
    const minutes = Number(everyNMinutes[1]);
    expect(minutes).toBeGreaterThan(0);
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
  ] as const;

  it("uses the pinned cadence on every scheduled function (30-minute recovery/money/mail scans and daily media purge)", () => {
    for (const scan of scans) {
      const cron = getSingleCronTrigger(scan.fn.opts.triggers);
      expect(cron, scan.name).toBe(scan.expectedCron);
    }
  });

  it("keeps the combined 31-day scheduled baseline well below Inngest's 50,000 free-plan cap (5,983 executions with daily media-purge)", () => {
    const totalExecutions = scans.reduce((sum, scan) => {
      const cron = getSingleCronTrigger(scan.fn.opts.triggers);
      return sum + runsPer31Days(cron) * (scan.stepsPerRun + 1);
    }, 0);

    expect(totalExecutions).toBe(5_983);
    expect(totalExecutions).toBeLessThanOrEqual(15_000);
    expect(totalExecutions).toBeLessThan(INNGEST_FREE_MONTHLY_EXECUTIONS);
  });
});
