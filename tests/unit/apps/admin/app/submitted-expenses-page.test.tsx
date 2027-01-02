// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import SubmittedExpensesPage from "../../../../../apps/admin/app/(app)/field-accounts/expenses/page-client";
import FieldAccountsPage from "../../../../../apps/admin/app/(app)/field-accounts/page-client";
import { onlineManager } from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import {
  ROUTE,
  roof,
  original,
  correction,
  bus,
  page,
  absent,
  decided,
  recorded,
  show,
  item,
  names,
  open,
  world,
  freshSubmittedExpensesPage,
} from "./submitted-expenses-harness";

freshSubmittedExpensesPage();

describe("the submitted expenses", () => {
  it("say who paid what, when, for which work, and who reviews it", async () => {
    show(<SubmittedExpensesPage />);

    const expense = await item("Corner Hardware");
    expect(expense.getByText("$137.42")).toBeTruthy();
    expect(expense.getByText("Tools for the clinic roof")).toBeTruthy();
    expect(expense.getByText("Ana Ruiz")).toBeTruthy();
    expect(expense.getByText("March 9, 2027")).toBeTruthy();
    expect(expense.getByText("Clinic support · Quiet Org Inc.")).toBeTruthy();
    expect(
      expense.getByText("Their working relationship isn’t recorded."),
    ).toBeTruthy();
    expect(expense.getByText("You review this.")).toBeTruthy();
    expect(expense.queryByText(/before\.$|haven’t sent/u)).toBeNull();
  });

  it("say when one replaced another, when it changed since, and when its reviewer is gone", async () => {
    world.answer = () => page([bus]);
    show(<SubmittedExpensesPage />);

    const expense = await item("Night Bus");
    expect(
      expense.getByText("This replaces what they sent before."),
    ).toBeTruthy();
    expect(
      expense.getByText(
        "They changed it after that, and haven’t sent the change yet.",
      ),
    ).toBeTruthy();
    expect(
      expense.getByText(
        /^Omar Diaz was asked to review this, and can’t any more\. Ask Ana Ruiz to change it and send it again\./u,
      ),
    ).toBeTruthy();
  });

  it("offer a decision to the person they were sent to, about the newest version, once", async () => {
    show(<SubmittedExpensesPage />);
    await item("Corner Hardware");
    expect(names()).toEqual([
      "Refresh",
      "Approve",
      "Ask for information",
      "Decline",
      "Paid by our card",
    ]);

    for (const [index, expense] of [
      { ...roof, changedSince: true },
      { ...roof, reviewer: { ...roof.reviewer, isYou: false } },
      { ...roof, reviewer: { ...roof.reviewer, canReview: false } },
      decided(roof, "approved"),
      decided(roof, "rejected", "Bought for the home."),
    ].entries()) {
      cleanup();
      world.client.clear();
      world.answer = () => page([expense]);
      show(<SubmittedExpensesPage />);
      await item("Corner Hardware");
      expect(names(), String(index)).toEqual(["Refresh"]);
    }
  });

  it("keep the draft private and allow one decision on the resubmitted amount only", async () => {
    world.answer = () => page([original]);
    show(<SubmittedExpensesPage />);

    const expense = await item("Corner Hardware");
    const pending = await open("Approve");
    world.answer = () => page([{ ...original, changedSince: true }]);
    await world.client.invalidateQueries();
    await expect(
      pending.findByText(/haven’t sent the change yet/u),
    ).resolves.toBeTruthy();
    expect(pending.queryByRole("button", { name: "Approve" })).toBeNull();
    expect(pending.queryByText(/\$137\.42|owes/u)).toBeNull();
    fireEvent.click(pending.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(world.commands).toEqual([]);
    expect(expense.getByText("Last submitted $173.42")).toBeTruthy();
    expect(expense.getByText(/haven’t sent the change yet/u)).toBeTruthy();
    expect(
      expense.queryByText(/\$137\.42|owes|previously submitted/iu),
    ).toBeNull();
    expect(expense.queryByRole("button")).toBeNull();

    world.answer = () => page([correction]);
    await world.client.invalidateQueries();
    await expect(
      expense.findByText("Resubmitted $137.42"),
    ).resolves.toBeTruthy();
    expect(expense.getByText("Previously submitted $173.42.")).toBeTruthy();
    expect(expense.queryByText(/haven’t sent|owes/u)).toBeNull();

    const dialog = await open("Approve");
    expect(
      dialog.getByRole("heading", { name: "Approve $137.42 for Ana Ruiz?" }),
    ).toBeTruthy();
    expect(dialog.queryByText(/\$173\.42/u)).toBeNull();

    world.write = (command) => {
      world.answer = () => page([decided(correction, "approved")]);

      return recorded(command, correction);
    };

    fireEvent.click(dialog.getByRole("button", { name: "Approve" }));
    await expect(
      expense.findByText("Quiet Org Inc. owes Ana Ruiz $137.42."),
    ).resolves.toBeTruthy();
    expect(expense.getByText("Previously submitted $173.42.")).toBeTruthy();
    expect(expense.queryByText(/owes .*\$173\.42/u)).toBeNull();
    expect(expense.queryByRole("button")).toBeNull();
    expect(world.commands).toMatchObject([
      { submissionId: correction.submissionId, disposition: "approved" },
    ]);
  });

  it.each([
    [
      "ready",
      0,
      0,
      "Quiet Org Inc. owes Ana Ruiz $137.42. Finance hasn’t handed it over yet.",
    ],
    [
      "waiting",
      0,
      0,
      "Quiet Org Inc. owes Ana Ruiz $137.42. Finance is processing it.",
    ],
    [
      "partly_paid",
      10_000,
      0,
      "Quiet Org Inc. owes Ana Ruiz $137.42. Partially paid: finance recorded $100.00.",
    ],
    [
      "returned",
      0,
      0,
      "Quiet Org Inc. owes Ana Ruiz $137.42. Finance is resolving a returned payment.",
    ],
    ["recorded", 13_742, 0, "Payment recorded by finance: $137.42."],
    [
      "overpaid",
      13_742,
      3600,
      "Payment recorded by finance: $173.42. That is $36.00 more than what was owed.",
    ],
  ] as const)(
    "say where an approved amount stands when it is %s",
    async (stage, coveredMinor, overpaidMinor, words) => {
      const { decision, ...rest } = decided(roof, "approved");
      world.answer = () =>
        page([
          {
            ...rest,
            decision: decision && {
              ...decision,
              reimbursement: {
                stage,
                coveredMinor,
                overpaidMinor,
                paidOn: null,
              },
            },
          },
        ]);
      show(<SubmittedExpensesPage />);

      const expense = await item("Corner Hardware");
      expect(expense.getByText(words)).toBeTruthy();
      expect(document.body.textContent).not.toMatch(/doesn’t show whether/u);
    },
  );

  it("recheck a resubmitted expense before showing more and focus the first added expense", async () => {
    world.answer = () => page([original], true);
    show(<SubmittedExpensesPage />);
    await screen.findByText("$173.42");

    world.answer = (before) =>
      before ? page([bus]) : page([correction], true);
    fireEvent.click(screen.getByRole("button", { name: "Show more expenses" }));

    const added = await screen.findByRole("listitem", { name: "Night Bus" });
    await waitFor(() => expect(document.activeElement).toBe(added));
    expect(screen.queryByText("$173.42")).toBeNull();
    expect(screen.getByText("Resubmitted $137.42")).toBeTruthy();
    expect(world.asked).toEqual([
      ROUTE,
      ROUTE,
      `${ROUTE}?before=${correction.submissionId}`,
    ]);
    expect(
      screen.queryByRole("button", { name: "Show more expenses" }),
    ).toBeNull();
    const dialog = await open("Approve");
    expect(
      dialog.getByRole("heading", { name: "Approve $137.42 for Ana Ruiz?" }),
    ).toBeTruthy();

    world.write = (command) => {
      world.answer = (before) =>
        before ? page([bus]) : page([decided(correction, "approved")], true);

      return recorded(command, correction);
    };

    fireEvent.click(dialog.getByRole("button", { name: "Approve" }));
    await screen.findByText("Quiet Org Inc. owes Ana Ruiz $137.42.");
    expect(world.commands).toMatchObject([
      { submissionId: correction.submissionId, disposition: "approved" },
    ]);
  });

  it("stop showing more when the reviewer leaves during the check", async () => {
    world.answer = () => page([original], true);
    const view = show(<SubmittedExpensesPage />);
    await screen.findByText("$173.42");

    const reading = Promise.withResolvers<Response>();
    let request: RequestInit["signal"];
    world.answer = (_before, signal) => {
      request = signal;

      return reading.promise;
    };

    fireEvent.click(screen.getByRole("button", { name: "Show more expenses" }));
    await screen.findByText("Checking for changes…");
    view.unmount();
    expect(request).toHaveProperty("aborted", true);
    await act(async () => {
      reading.resolve(page([correction], true));
      await reading.promise;
    });
    expect(world.asked).toEqual([ROUTE, ROUTE]);
  });

  it.each(["Refresh", "Show more expenses"])(
    "withdraw decisions during %s until every loaded page has refreshed, including after an interruption",
    async (action) => {
      world.answer = (before) =>
        before ? page([bus], true) : page([original], true);
      show(<SubmittedExpensesPage />);
      fireEvent.click(
        await screen.findByRole("button", { name: "Show more expenses" }),
      );
      await item("Night Bus");
      expect(screen.getByText("$173.42")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Approve" })).toBeTruthy();

      const lastPage = Promise.withResolvers<Response>();
      world.answer = (before) =>
        before ? lastPage.promise : page([correction], true);
      const refresh = screen.getByRole("button", { name: "Refresh" });
      fireEvent.click(screen.getByRole("button", { name: action }));
      await waitFor(() =>
        expect(world.asked.at(-1)).toBe(
          `${ROUTE}?before=${correction.submissionId}`,
        ),
      );
      await waitFor(() => expect(names()).toEqual(["Refresh"]));
      expect(refresh.getAttribute("aria-disabled")).toBe("true");
      expect(screen.queryByText("$173.42")).toBeNull();

      lastPage.resolve(new Response("", { status: 503 }));
      await screen.findByText("Couldn’t refresh the expenses");
      expect(world.asked.at(-1)).toBe(
        `${ROUTE}?before=${correction.submissionId}`,
      );
      expect(names()).toEqual(["Refresh"]);
      expect(screen.queryByText("$173.42")).toBeNull();
      expect(world.commands).toEqual([]);

      world.answer = (before) =>
        before ? page([bus]) : page([correction], true);
      fireEvent.click(refresh);
      await screen.findByText("Resubmitted $137.42");
      expect(screen.getByText("Previously submitted $173.42.")).toBeTruthy();
      expect(screen.getByText("Night Bus")).toBeTruthy();
      expect(names()).toEqual([
        "Refresh",
        "Approve",
        "Ask for information",
        "Decline",
        "Paid by our card",
      ]);
      const dialog = await open("Approve");
      expect(
        dialog.getByRole("heading", { name: "Approve $137.42 for Ana Ruiz?" }),
      ).toBeTruthy();
    },
  );

  it.each(["Refresh", "Show more expenses"])(
    "wait for %s to resume and stop at the corrected last page",
    async (action) => {
      world.answer = () => page([original], true);
      show(<SubmittedExpensesPage />);
      await screen.findByText("$173.42");
      onlineManager.setOnline(false);
      world.answer = () => page([correction]);
      fireEvent.click(screen.getByRole("button", { name: action }));
      await screen.findByText(/Waiting for a connection/u);
      expect(names()).toEqual(["Refresh"]);
      expect(screen.queryByText("$173.42")).toBeNull();

      onlineManager.setOnline(true);
      await screen.findByText("Resubmitted $137.42");
      expect(screen.getByRole("button", { name: "Approve" })).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: "Show more expenses" }),
      ).toBeNull();
      expect(world.asked).toEqual([ROUTE, ROUTE]);
    },
  );

  it("keep the checked rows usable when only the next page fails", async () => {
    world.answer = () => page([original], true);
    show(<SubmittedExpensesPage />);
    await screen.findByText("$173.42");

    world.answer = (before) =>
      before ? new Response("", { status: 503 }) : page([correction], true);
    fireEvent.click(screen.getByRole("button", { name: "Show more expenses" }));
    await screen.findByText("The next expenses couldn’t load");
    expect(screen.getByText("Resubmitted $137.42")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Show more expenses" }),
    ).toBeTruthy();
    const dialog = await open("Approve");
    expect(dialog.getByRole("heading").textContent).toContain("$137.42");
  });

  it("say that nobody sent one, or that they couldn't be read", async () => {
    world.answer = () => page([]);
    show(<SubmittedExpensesPage />);
    await expect(
      screen.findByText("Nobody has sent one yet."),
    ).resolves.toBeTruthy();
    world.answer = () => new Response("", { status: 500 });
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await expect(
      screen.findByText("Couldn’t refresh the expenses"),
    ).resolves.toBeTruthy();
    expect(screen.queryByText("Nobody has sent one yet.")).toBeNull();
    cleanup();
    world.client.clear();
    show(<SubmittedExpensesPage />);
    await expect(
      screen.findByText("The expenses couldn’t load"),
    ).resolves.toBeTruthy();
  });

  it("answer as an unknown address, and ask for nothing, without the right", () => {
    vi.spyOn(console, "error").mockReturnValue();
    expect(() =>
      show(<SubmittedExpensesPage />, ["field_accounts.view"]),
    ).toThrow(
      expect.objectContaining({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" }),
    );
    expect(world.asked).toEqual([]);
  });
});

describe("the way there from Field Accounts", () => {
  it("checks the submission again before offering a decision just after visiting Field Accounts", async () => {
    world.answer = () => page([original]);
    const doorway = show(<FieldAccountsPage />);
    await screen.findByRole("link", { name: "See submitted expenses" });
    doorway.unmount();

    const reading = Promise.withResolvers<Response>();
    world.answer = () => reading.promise;
    show(<SubmittedExpensesPage />);

    expect(screen.queryByText("$173.42")).toBeNull();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    expect(screen.getByText("Loading the expenses")).toBeTruthy();

    reading.resolve(page([correction]));
    const expense = await item("Corner Hardware");
    expect(expense.getByText("Resubmitted $137.42")).toBeTruthy();
    expect(expense.getByText("Previously submitted $173.42.")).toBeTruthy();
    const dialog = await open("Approve");
    expect(
      dialog.getByRole("heading", { name: "Approve $137.42 for Ana Ruiz?" }),
    ).toBeTruthy();
    expect(dialog.queryByText(/\$173\.42/u)).toBeNull();
    expect(world.asked.filter((url) => url === ROUTE)).toHaveLength(2);
  });

  it("is there for a reviewer whose organization uses expenses", async () => {
    show(<FieldAccountsPage />);

    const link = await screen.findByRole("link", {
      name: "See submitted expenses",
    });

    expect(link.getAttribute("href")).toContain("/field-accounts/expenses");
  });

  it("removes the link if the program is no longer available on return", async () => {
    show(<FieldAccountsPage />);
    await screen.findByRole("link", { name: "See submitted expenses" });
    world.answer = absent;
    fireEvent(window, new Event("visibilitychange"));
    await waitFor(() =>
      expect(document.body.textContent).not.toMatch(/expens/iu),
    );
  });

  it("isn't there without a program, and isn't asked for without the right", async () => {
    world.answer = absent;
    show(<FieldAccountsPage />);
    await waitFor(() => expect(world.asked).toContain(ROUTE));
    await waitFor(() => expect(world.client.isFetching()).toBe(0));
    await expect(
      screen.findByRole("heading", { name: /haven’t started yet/u }),
    ).resolves.toBeTruthy();
    expect(document.body.textContent).not.toMatch(/expens/iu);
    cleanup();
    world.client.clear();
    world.asked = [];
    show(<FieldAccountsPage />, ["field_accounts.view"]);
    await expect(
      screen.findByRole("heading", { name: /haven’t started yet/u }),
    ).resolves.toBeTruthy();
    expect(world.asked).not.toContain(ROUTE);
  });
});
