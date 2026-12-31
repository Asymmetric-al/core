import { NextRequest } from "next/server";
import { assert, expect } from "vitest";

import {
  reportAnswerSchema,
  reportGapsAnswerSchema,
} from "../../../../packages/api/src/admin/accounting/reports-answer";
import type { HeldFigure } from "../../../../packages/api/src/admin/accounting/reports-answer";
import { LAST_MONTH } from "../issue-3702/accounting-reports-book";
import { CORE } from "./core-on-the-stack";
import type { OpenCore } from "./core-on-the-stack";

function comparePart(a: string | null, b: string | null) {
  if (a === b) {
    return 0;
  }

  return a !== null && (b === null || a < b) ? -1 : 1;
}

export function figuresInAgentOrder(figures: readonly HeldFigure[]) {
  return figures.toSorted(
    (a, b) =>
      comparePart(a.accountId, b.accountId) ||
      comparePart(a.fundId, b.fundId) ||
      comparePart(a.donorRestriction, b.donorRestriction) ||
      comparePart(a.expenseFunction, b.expenseFunction),
  );
}

export async function humanFacts({ world, session }: OpenCore) {
  const reports =
    await import("../../../../packages/api/src/admin/accounting/reports");

  const request = (path: string) =>
    new NextRequest(
      `${CORE}/api/admin/accounting/reports${path}?lastMonth=${LAST_MONTH}`,
      {
        headers: {
          authorization: `Bearer ${session}`,
          "x-asym-role-class": "staff",
          "x-asym-tenant": world.tenant,
          "x-asym-assignment": world.anna.assignment,
        },
      },
    );

  const response = await reports.GET(request(""));
  expect(response.status).toBe(200);
  const body: unknown = await response.json();
  const answer = reportAnswerSchema.parse(body);
  expect(body).toStrictEqual(answer);
  assert(answer.state === "found");

  const missing = await reports.GAPS(request("/gaps"));
  expect(missing.status).toBe(200);
  const details: unknown = await missing.json();
  const { gaps } = reportGapsAnswerSchema.parse(details);
  expect(details).toStrictEqual({ gaps });

  const { report } = answer;

  const figures = figuresInAgentOrder(report.figures);

  return { report: { ...report, figures }, gaps };
}

function unnamed<T extends { name: string | null }>({
  name: _name,
  ...rest
}: T) {
  return rest;
}

export function reportForAgent({
  report,
}: Awaited<ReturnType<typeof humanFacts>>) {
  return {
    answer: {
      state: "found",
      report: {
        ...report,
        accounts: report.accounts.map(unnamed),
        funds: report.funds.map(unnamed),
        designations: report.designations.map(unnamed),
      },
    },
  };
}
