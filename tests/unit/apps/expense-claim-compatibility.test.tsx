// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { assert, describe, expect, it } from "vitest";

import { SubmittedExpenseItem } from "../../../apps/admin/app/(app)/field-accounts/expenses/submitted-expense";
import { ExpenseCheck } from "../../../apps/missionary/app/expenses/expense-check";
import { ExpenseList } from "../../../apps/missionary/app/expenses/expense-list";
import {
  ownExpensesAnswerSchema,
  ownExpensesSchema,
  submittedExpensesAnswerSchema,
  submittedExpensesSchema,
} from "../../../packages/api/src/field-accounts/expenses/claim-answer";
import { QueryClientProvider } from "../../../packages/database/node_modules/@tanstack/react-query/build/modern/index.js";
import { getQueryClient } from "../../../packages/database/providers/query-client";

const page = { hasMore: false, observedAt: "2026-12-27T09:00:00Z" };

function unexpectedAction(): void {
  throw new Error("Reading expenses must not change a claim.");
}

const claim = {
  claimId: "claim",
  version: 3,
  label: "North clinic",
  legalEntityName: "Sending organization",
  incurredOn: "2026-12-21",
  merchant: "Rail",
  businessPurpose: "Travel to the clinic",
  currency: "usd",
  exponent: 2,
  amountMinor: 13_742,
};

const sent = {
  version: 1,
  sentAt: "2026-12-22T09:00:00Z",
  decision: {
    disposition: "needs_information",
    note: "How much was the return ticket?",
    decidedAt: "2026-12-23T09:00:00Z",
    owedMinor: null,
  },
};

const submitted = {
  ...claim,
  submissionId: "replacement",
  claimant: "Ana Ruiz",
  relationship: "unresolved",
  sentAt: "2026-12-24T09:00:00Z",
  replacesEarlier: true,
  changedSince: false,
  reviewer: { isYou: true, name: "Rita Chen", canReview: true },
  decision: null,
};

function ownPage(submission: unknown) {
  return {
    ...page,
    state: "found",
    choices: [],
    expenses: [
      {
        ...claim,
        supportAssignmentId: "work",
        legalEntityId: "entity",
        dayIsCovered: true,
        sent: submission,
      },
    ],
  };
}

function showOwn(submission: unknown) {
  const answer = ownExpensesAnswerSchema.parse(ownPage(submission));
  assert(answer.state === "found");
  const [expense] = answer.expenses;
  assert(expense);
  expect(expense.sent).toStrictEqual(submission);

  const { rerender } = render(
    <ExpenseList
      expenses={answer.expenses}
      openAssignments={new Set(["work"])}
      isPending={false}
      onChange={unexpectedAction}
      onCheck={unexpectedAction}
      onPutAway={unexpectedAction}
    />,
  );

  return { expense, rerender };
}

describe("expense pages from before submission amounts were included", () => {
  it("accepts the older pages only on the client and keeps current history intact on both sides", () => {
    expect(ownExpensesSchema.safeParse(ownPage(sent)).success).toBe(false);
    expect(
      submittedExpensesSchema.safeParse({ ...page, expenses: [submitted] })
        .success,
    ).toBe(false);

    const previousSubmission = {
      version: 1,
      amountMinor: 17_342,
      currency: "usd",
      exponent: 2,
    };

    const own = ownPage({
      version: 3,
      sentAt: submitted.sentAt,
      amountMinor: 13_742,
      currency: "usd",
      exponent: 2,
      decision: null,
      previousSubmission,
    });

    const staff = {
      ...page,
      expenses: [
        {
          ...submitted,
          previousSubmission,
          previousDecision: null,
          cardLimitMinor: null,
        },
      ],
    };

    const current = {
      ...own,
      expenses: own.expenses.map((one) => ({ ...one, cardLimitMinor: null })),
    };

    expect(ownExpensesSchema.safeParse(own).success).toBe(false);
    expect(
      ownExpensesAnswerSchema.parse(ownExpensesSchema.parse(current)),
    ).toStrictEqual(current);
    expect(
      submittedExpensesAnswerSchema.parse(submittedExpensesSchema.parse(staff)),
    ).toStrictEqual(staff);
  });

  it("keeps the dated review on the earlier version without attributing the new amount to it", () => {
    const { expense, rerender } = showOwn(sent);

    expect(screen.getByText("Unsent $137.42")).toBeTruthy();
    expect(screen.getByText(/^Last sent on/u)).toBeTruthy();
    expect(screen.getByText(sent.decision.note)).toBeTruthy();
    expect(
      screen.getAllByRole("time").map((time) => time.getAttribute("datetime")),
    ).toEqual([claim.incurredOn, sent.sentAt, sent.decision.decidedAt]);
    expect(screen.getByText(/can’t see your changes yet/u)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Check and send" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Put away" })).toBeNull();
    expect(screen.getAllByText(/\$/u)).toHaveLength(1);

    rerender(
      <ExpenseCheck
        expense={expense}
        isPending={false}
        isSending={false}
        onChange={unexpectedAction}
        onSend={unexpectedAction}
        onLeave={unexpectedAction}
      />,
    );
    expect(
      screen.getByText("Amount to send").nextElementSibling?.textContent,
    ).toBe("$137.42");
    expect(screen.queryByText("Last amount sent")).toBeNull();
    expect(screen.getAllByText(/\$/u)).toHaveLength(1);
  });

  it("keeps an unanswered current submission distinct from a draft and an approval", () => {
    showOwn({ version: claim.version, sentAt: sent.sentAt, decision: null });

    expect(screen.getByText(/^Sent/u)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Change" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Check and send" })).toBeNull();
    expect(
      screen.queryByText(/unsent|resubmitted|approved|owes you/iu),
    ).toBeNull();
  });

  it("keeps an approved current version read-only without assuming it was resubmitted", () => {
    showOwn({
      version: claim.version,
      sentAt: sent.sentAt,
      decision: {
        disposition: "approved",
        decidedAt: sent.decision.decidedAt,
        note: null,
        owedMinor: 13_742,
      },
    });

    expect(screen.getByText(/^Sent/u)).toBeTruthy();
    expect(screen.getByText(/owes you \$137\.42/u)).toBeTruthy();
    expect(
      screen.queryByText(/unsent|resubmitted|previously submitted/iu),
    ).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it.each([
    { version: 4 },
    { sentAt: null },
    { decision: undefined },
    { amountMinor: 17_342 },
    { currency: "usd" },
    { exponent: 2 },
    { previousSubmission: null },
    { amountMinor: 17_342, currency: "usd", exponent: 2 },
  ])("rejects an incomplete or impossible submission %j", (fields) => {
    expect(
      ownExpensesAnswerSchema.safeParse(ownPage({ ...sent, ...fields }))
        .success,
    ).toBe(false);
  });

  it.each([
    [false, false, "$137.42", 1],
    [true, false, "Resubmitted $137.42", 1],
    [true, true, "Last submitted $137.42", 0],
  ] as const)(
    "shows staff the submitted version when replacesEarlier is %s and changedSince is %s",
    (replacesEarlier, changedSince, amount, approvals) => {
      const submission = { ...submitted, replacesEarlier, changedSince };

      const answer = submittedExpensesAnswerSchema.parse({
        ...page,
        expenses: [submission],
      });

      const [expense] = answer.expenses;
      assert(expense);
      expect(expense).toStrictEqual(submission);
      render(
        <QueryClientProvider client={getQueryClient()}>
          <SubmittedExpenseItem
            expense={expense}
            onDecided={unexpectedAction}
          />
        </QueryClientProvider>,
      );
      expect(screen.getByText(amount)).toBeTruthy();
      expect(
        screen.queryAllByText("This replaces what they sent before."),
      ).toHaveLength(replacesEarlier ? 1 : 0);
      expect(screen.queryByText(/Previously submitted/u)).toBeNull();
      expect(screen.queryAllByRole("button", { name: "Approve" })).toHaveLength(
        approvals,
      );
    },
  );

  it.each([
    { previousSubmission: { version: 1, currency: "usd" } },
    { replacesEarlier: undefined },
    { changedSince: undefined },
    { decision: undefined },
  ])("rejects malformed staff data %j", (fields) => {
    expect(
      submittedExpensesAnswerSchema.safeParse({
        ...page,
        expenses: [{ ...submitted, ...fields }],
      }).success,
    ).toBe(false);
  });
});
