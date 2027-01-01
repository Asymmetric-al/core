// @vitest-environment jsdom
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import SubmittedExpensesPage from "../../../../../apps/admin/app/(app)/field-accounts/expenses/page-client";
import type { SubmittedExpense } from "@asym/api/field-accounts/expenses/claim-answer";
import {
  roof,
  original,
  correction,
  page,
  decided,
  recorded,
  show,
  item,
  open,
  world,
  freshSubmittedExpensesPage,
} from "./submitted-expenses-harness";

freshSubmittedExpensesPage();

describe("the decision about a submitted expense", () => {
  it("approve 137.42 after saying what that means, and say what is owed", async () => {
    world.write = (command) => {
      world.answer = () => page([decided(roof, "approved")]);

      return recorded(command);
    };

    show(<SubmittedExpensesPage />);
    const dialog = await open("Approve");
    expect(
      dialog.getByRole("heading", { name: "Approve $137.42 for Ana Ruiz?" }),
    ).toBeTruthy();
    expect(
      dialog.getByText(
        "Quiet Org Inc. then owes Ana Ruiz $137.42. You can’t take this back here. No money moves, and no support balance changes.",
      ),
    ).toBeTruthy();
    expect(dialog.queryByRole("textbox")).toBeNull();
    expect(world.commands).toEqual([]);

    fireEvent.click(dialog.getByRole("button", { name: "Approve" }));
    await expect(
      screen.findByText("Approved: Corner Hardware."),
    ).resolves.toBeTruthy();
    expect(world.commands).toEqual([
      {
        submissionId: roof.submissionId,
        disposition: "approved",
        commandId: world.commands[0]?.commandId,
      },
    ]);

    const expense = await item("Corner Hardware");
    await expect(
      expense.findByText("Quiet Org Inc. owes Ana Ruiz $137.42."),
    ).resolves.toBeTruthy();
    expect(expense.getByText(/^You approved this/u)).toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(document.activeElement).toBe(
        screen.getByRole("listitem", { name: "Corner Hardware" }),
      );
    });
  });

  it("ask or decline with words the claimant reads, never without", async () => {
    show(<SubmittedExpensesPage />);
    const asking = await open("Ask for information");
    expect(asking.getByText("Ana Ruiz reads this.")).toBeTruthy();
    fireEvent.click(
      asking.getByRole("button", { name: "Ask for information" }),
    );
    await expect(
      asking.findByText("Write what you need to know."),
    ).resolves.toBeTruthy();

    const note = asking.getByRole("textbox", {
      name: "What do you need to know?",
    });

    expect(document.activeElement).toBe(note);
    expect(world.commands).toEqual([]);

    world.write = (command) => {
      world.answer = () =>
        page([decided(roof, "needs_information", "Which shop?")]);

      return recorded(command);
    };

    fireEvent.change(note, { target: { value: "  Which\n shop? " } });
    fireEvent.click(
      asking.getByRole("button", { name: "Ask for information" }),
    );
    await expect(
      screen.findByText(
        "Asked about Corner Hardware. They can answer and send it again.",
      ),
    ).resolves.toBeTruthy();
    expect(world.commands).toMatchObject([
      { disposition: "needs_information", note: "Which shop?" },
    ]);

    const expense = await item("Corner Hardware");
    await expect(expense.findByText("Which shop?")).resolves.toBeTruthy();
    expect(expense.queryByText(/ owes /u)).toBeNull();
  });

  it("record what our card paid only as an amount within the expense, and only once it is posted", async () => {
    show(<SubmittedExpensesPage />);
    const dialog = await open("Paid by our card");
    expect(
      dialog.getByRole("heading", {
        name: "How much of $137.42 did our card pay?",
      }),
    ).toBeTruthy();
    expect(
      dialog.getByText(
        "Quiet Org Inc. then never owes Ana Ruiz that part. If some is left, they’re asked to send only what they paid.",
      ),
    ).toBeTruthy();

    const amount = dialog.getByRole("textbox", {
      name: "Amount our card paid, in USD",
    });

    const posted = dialog.getByRole("checkbox", {
      name: "I checked that the card payment is posted, not only pending",
    });

    const record = () =>
      fireEvent.click(dialog.getByRole("button", { name: "Record it" }));

    for (const text of ["", "0", "137.43", "36.001", "a lot"]) {
      fireEvent.change(amount, { target: { value: text } });
      record();
      await expect(
        dialog.findByText(
          "Enter what our card paid, up to $137.42, without a currency sign.",
        ),
        text,
      ).resolves.toBeTruthy();
      expect(document.activeElement, text).toBe(amount);
    }

    fireEvent.change(amount, { target: { value: "36.01" } });
    record();
    await expect(
      dialog.findByText(
        "Tick this once it’s posted. A pending payment can still change.",
      ),
    ).resolves.toBeTruthy();
    expect(document.activeElement).toBe(posted);
    expect(world.commands).toEqual([]);

    world.write = (command) => {
      world.answer = () =>
        page([
          decided(
            roof,
            "needs_information",
            "The organization paid USD 36.01 by card. Please submit only what you paid.",
          ),
        ]);

      return recorded(command);
    };

    fireEvent.click(posted);
    record();
    await expect(
      screen.findByText(
        "Recorded: our card paid $36.01 for Corner Hardware. Ana Ruiz can send the rest.",
      ),
    ).resolves.toBeTruthy();
    expect(world.commands).toEqual([
      {
        submissionId: roof.submissionId,
        claimId: roof.claimId,
        version: 1,
        paidBy: "organization_card",
        status: "posted",
        currency: "usd",
        amountMinor: 3601,
        commandId: world.commands[0]?.commandId,
      },
    ]);

    const expense = await item("Corner Hardware");
    await expect(
      expense.findByText(/^The organization paid USD 36\.01 by card\./u),
    ).resolves.toBeTruthy();
    expect(expense.queryByText(/ owes /u)).toBeNull();
  });

  it.each([
    [
      "137.42",
      "Recorded: our card paid $137.42 for Corner Hardware. Nothing is owed for it.",
    ],
    [
      "36.01",
      "Recorded: our card paid $36.01 for Corner Hardware. Ana Ruiz can’t answer now, so the expense is declined.",
    ],
  ])(
    "say what follows when our card paid %s and the expense is declined",
    async (amount, words) => {
      world.write = (command) =>
        recorded({ ...command, disposition: "rejected" });

      show(<SubmittedExpensesPage />);
      const dialog = await open("Paid by our card");
      fireEvent.change(dialog.getByRole("textbox"), {
        target: { value: amount },
      });
      fireEvent.click(dialog.getByRole("checkbox"));
      fireEvent.click(dialog.getByRole("button", { name: "Record it" }));
      await expect(screen.findByText(words)).resolves.toBeTruthy();
    },
  );

  it("show why the version before wasn't approved and what is left, and ask for a further part alone", async () => {
    const next: SubmittedExpense = {
      ...correction,
      amountMinor: 10_141,
      cardLimitMinor: 10_141,
      previousDecision: {
        disposition: "needs_information",
        note: "The organization paid USD 36.01 by card. Please submit only what you paid.",
        decidedAt: "2027-03-10T15:02:00Z",
        cardPaidMinor: 3601,
      },
    };

    show(<SubmittedExpensesPage />);
    const first = await open("Paid by our card");
    fireEvent.change(first.getByRole("textbox"), {
      target: { value: "36.01" },
    });
    fireEvent.click(first.getByRole("checkbox"));
    fireEvent.click(first.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

    world.answer = () => page([next]);
    await world.client.invalidateQueries();

    const expense = await item("Corner Hardware");
    await expect(
      expense.findByText(/^Information was asked for/u),
    ).resolves.toBeTruthy();
    expect(
      expense.getByText(
        "The organization paid USD 36.01 by card. Please submit only what you paid.",
      ),
    ).toBeTruthy();
    expect(
      expense.getByText(
        "Our card paid part of this before. At most $101.41 can still be approved.",
      ),
    ).toBeTruthy();

    const dialog = await open("Paid by our card");
    expect(
      dialog.getByText(
        "Enter only a further part. What was recorded before is already taken off.",
      ),
    ).toBeTruthy();
    expect(dialog.getByRole("textbox")).toHaveProperty("value", "");
    expect(dialog.getByRole("checkbox").getAttribute("aria-checked")).toBe(
      "false",
    );
    fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));

    world.answer = () => page([decided(next, "approved")]);
    await world.client.invalidateQueries();
    await expect(
      expense.findByText("Quiet Org Inc. owes Ana Ruiz $101.41."),
    ).resolves.toBeTruthy();
    expect(expense.queryByText(/can still be approved/u)).toBeNull();
  });

  it("show the words of an older decision as words, and take no card payment from them", async () => {
    world.answer = () =>
      page([
        {
          ...correction,
          cardLimitMinor: null,
          previousDecision: {
            disposition: "rejected",
            note: "Our card paid 36.01 of this.",
            decidedAt: "2027-03-10T15:02:00Z",
            cardPaidMinor: null,
          },
        },
      ]);
    show(<SubmittedExpensesPage />);

    const expense = await item("Corner Hardware");
    expect(expense.getByText(/^It was declined/u)).toBeTruthy();
    expect(expense.getByText("Our card paid 36.01 of this.")).toBeTruthy();
    expect(expense.queryByText(/can still be approved/u)).toBeNull();
    const dialog = await open("Paid by our card");
    expect(dialog.queryByText(/further part/u)).toBeNull();
  });

  it("send the same card payment again after a lost answer", async () => {
    let fails = true;

    world.write = (command) => {
      if (fails) {
        fails = false;
        throw new TypeError("offline");
      }

      return recorded(command);
    };

    show(<SubmittedExpensesPage />);
    const dialog = await open("Paid by our card");
    const amount = dialog.getByRole("textbox");
    fireEvent.change(amount, { target: { value: "36.01" } });
    fireEvent.click(dialog.getByRole("checkbox"));
    fireEvent.click(dialog.getByRole("button", { name: "Record it" }));
    const alert = await dialog.findByRole("alert");
    expect(alert.textContent).toContain("it won’t be saved twice");
    expect(amount).toHaveProperty("value", "36.01");
    fireEvent.click(dialog.getByRole("button", { name: "Record it" }));
    await screen.findByText(/^Recorded: our card paid \$36\.01/u);
    expect(world.commands).toHaveLength(2);
    expect(world.commands[1]).toEqual(world.commands[0]);
  });

  it("send the same command again after a lost answer, and keep the words", async () => {
    let fails = true;

    world.write = (command) => {
      if (fails) {
        fails = false;
        throw new TypeError("offline");
      }

      return recorded(command);
    };

    show(<SubmittedExpensesPage />);
    const dialog = await open("Decline");

    const note = dialog.getByRole("textbox", {
      name: "Why do you decline it?",
    });

    fireEvent.change(note, { target: { value: "Bought for the home." } });
    fireEvent.click(dialog.getByRole("button", { name: "Decline" }));

    const alert = await dialog.findByRole("alert");
    expect(alert.textContent).toContain("it won’t be saved twice");
    expect(note).toHaveProperty("value", "Bought for the home.");
    fireEvent.click(dialog.getByRole("button", { name: "Decline" }));
    await expect(
      screen.findByText("Declined: Corner Hardware. They can read why."),
    ).resolves.toBeTruthy();
    expect(world.commands).toHaveLength(2);
    expect(world.commands[1]).toEqual(world.commands[0]);
  });

  it("say what was saved when only the answer got lost", async () => {
    world.write = () => {
      world.answer = () =>
        page([decided(roof, "rejected", "Bought for the home.")]);
      throw new TypeError("offline");
    };

    show(<SubmittedExpensesPage />);
    const dialog = await open("Decline");
    fireEvent.change(dialog.getByRole("textbox"), {
      target: { value: "Bought for the home." },
    });
    fireEvent.click(dialog.getByRole("button", { name: "Decline" }));

    const now = await dialog.findByRole("group", { name: "What it says now" });
    expect(now.textContent).toMatch(/^You declined this/u);
    await waitFor(() => expect(document.activeElement).toBe(now));
    expect(dialog.queryByRole("button", { name: "Decline" })).toBeNull();
    await waitFor(() =>
      expect(dialog.getByRole("button", { name: "Close" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    fireEvent.click(dialog.getByRole("button", { name: "Close" }));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("listitem", { name: "Corner Hardware" }),
      ),
    );
    expect(world.commands).toHaveLength(1);
  });

  it("keep the dialog and its words when the claimant changes the expense meanwhile, and decide about nothing else", async () => {
    show(<SubmittedExpensesPage />);
    const dialog = await open("Decline");
    fireEvent.change(dialog.getByRole("textbox"), {
      target: { value: "Bought for the home." },
    });

    world.answer = () =>
      page([
        {
          ...roof,
          submissionId: "s3333333-3333-4333-8333-333333333333",
          version: 2,
          amountMinor: 20_000,
          replacesEarlier: true,
          previousSubmission: {
            version: 1,
            amountMinor: 13_742,
            currency: "usd",
            exponent: 2,
          },
        },
      ]);
    await world.client.invalidateQueries();

    await expect(
      dialog.findByText(/^Ana Ruiz changed this expense and sent it again\./u),
    ).resolves.toBeTruthy();
    expect(
      dialog.getByRole("heading", { name: "Decline $137.42 for Ana Ruiz?" }),
    ).toBeTruthy();
    expect(dialog.getByRole("textbox")).toHaveProperty(
      "value",
      "Bought for the home.",
    );
    expect(dialog.queryByRole("button", { name: "Decline" })).toBeNull();
    fireEvent.click(dialog.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(world.commands).toEqual([]);

    const next = await open("Decline");
    expect(
      next.getByRole("heading", { name: "Decline $200.00 for Ana Ruiz?" }),
    ).toBeTruthy();
    expect(next.getByRole("textbox")).toHaveProperty(
      "value",
      "Bought for the home.",
    );
  });

  it("recheck an open decision on return to the tab and keep the note through a failed read", async () => {
    world.answer = () => page([original]);
    show(<SubmittedExpensesPage />);
    const dialog = await open("Ask for information");
    const note = dialog.getByRole("textbox");
    fireEvent.change(note, { target: { value: "Which roof?" } });

    const reading = Promise.withResolvers<Response>();
    world.answer = () => reading.promise;
    fireEvent(window, new Event("visibilitychange"));
    await dialog.findByText("Checking for changes…");
    expect(dialog.queryByText(/\$173\.42/u)).toBeNull();
    expect(
      dialog.queryByRole("button", { name: "Ask for information" }),
    ).toBeNull();
    fireEvent.submit(note);

    reading.resolve(new Response("", { status: 503 }));
    await dialog.findByText(/Use Refresh/u);
    expect(dialog.getByRole("textbox")).toHaveProperty("value", "Which roof?");
    expect(
      dialog.queryByRole("button", { name: "Ask for information" }),
    ).toBeNull();
    fireEvent.submit(note);
    fireEvent.click(dialog.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(world.commands).toEqual([]);

    world.answer = () => page([correction]);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    const next = await open("Ask for information");
    expect(next.getByRole("heading").textContent).toContain("$137.42");
    expect(next.getByRole("textbox")).toHaveProperty("value", "Which roof?");
  });

  it("restore focus to the same decision when a refresh replaces the dialog opener", async () => {
    show(<SubmittedExpensesPage />);
    const dialog = await open("Decline");
    const reading = Promise.withResolvers<Response>();
    world.answer = () => reading.promise;
    fireEvent(window, new Event("visibilitychange"));
    await dialog.findByText("Checking for changes…");
    reading.resolve(page([roof]));
    await dialog.findByRole("button", { name: "Decline" });
    fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Decline" }),
      );
    });
  });

  it("announce every decision, also two alike in a row", async () => {
    const both = [
      roof,
      {
        ...roof,
        claimId: "c4444444-4444-4444-8444-444444444444",
        submissionId: "s4444444-4444-4444-8444-444444444444",
      },
    ];

    world.answer = () => page(both);

    world.write = (command) => {
      const at = both.findIndex(
        ({ submissionId }) => submissionId === command.submissionId,
      );

      both[at] = decided(both[at] ?? roof, "approved");

      return recorded(command);
    };

    show(<SubmittedExpensesPage />);
    const said: Node[] = [];

    for (const left of [1, 0]) {
      const [approve] = await screen.findAllByRole("button", {
        name: "Approve",
      });

      if (approve) {
        fireEvent.click(approve);
      }

      const dialog = within(await screen.findByRole("alertdialog"));
      fireEvent.click(dialog.getByRole("button", { name: "Approve" }));
      await waitFor(() =>
        expect(
          screen.queryAllByRole("button", { name: "Approve" }),
        ).toHaveLength(left),
      );
      said.push(await screen.findByText("Approved: Corner Hardware."));
    }

    expect(world.commands).toHaveLength(2);
    expect(said[0]).not.toBe(said[1]);
    expect(said[0]?.isConnected).toBe(false);
  });

  it("say why nothing was saved when somebody was faster, beside what it says now", async () => {
    world.write = () => {
      world.answer = () =>
        page([
          {
            ...decided(roof, "rejected", "Bought for the home."),
            reviewer: { ...roof.reviewer, isYou: false },
          },
        ]);

      return Response.json(
        {
          code: "stale",
          error: "Somebody already decided about this expense.",
        },
        { status: 409 },
      );
    };

    show(<SubmittedExpensesPage />);
    const dialog = await open("Approve");
    fireEvent.click(dialog.getByRole("button", { name: "Approve" }));
    await expect(
      dialog.findByText("Somebody already decided about this expense."),
    ).resolves.toBeTruthy();
    expect(dialog.getByText(/^Rita Chen declined this/u)).toBeTruthy();
    expect(dialog.queryByRole("button", { name: "Approve" })).toBeNull();
    fireEvent.click(dialog.getByRole("button", { name: "Close" }));

    const expense = await item("Corner Hardware");
    await expect(
      expense.findByText(/^Rita Chen declined this/u),
    ).resolves.toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(screen.queryByText(/^Approved/u)).toBeNull();
  });

  it("keep the words after a refusal that leaves the decision open", async () => {
    world.write = () =>
      Response.json(
        { code: "cannot_answer", error: "They can’t answer now." },
        { status: 409 },
      );

    show(<SubmittedExpensesPage />);
    const dialog = await open("Ask for information");
    const note = dialog.getByRole("textbox");
    fireEvent.change(note, { target: { value: "Which shop?" } });
    fireEvent.click(
      dialog.getByRole("button", { name: "Ask for information" }),
    );
    await expect(
      dialog.findByText("They can’t answer now."),
    ).resolves.toBeTruthy();
    expect(note).toHaveProperty("value", "Which shop?");
    fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    const declining = await open("Decline");
    expect(declining.getByRole("textbox")).toHaveProperty("value", "");
  });
});
