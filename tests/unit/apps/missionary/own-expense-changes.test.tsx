// @vitest-environment jsdom

import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { OwnExpense } from "@asym/api/field-accounts/expenses/claim-answer";
import {
  CHOICE,
  STORED,
  SENT,
  RESUBMITTED,
  CORRECTION,
  HIDDEN,
  APPROVED,
  found,
  saved,
  refused,
  mount,
  type,
  press,
  focusSendFor,
  world,
  freshOwnExpensesPage,
} from "./own-expenses-harness";

freshOwnExpensesPage();

describe("changing an expense that exists (AL-1184)", () => {
  it("says so when the expense being changed was put away elsewhere", async () => {
    world.answer = found([STORED]);
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Change" }));
    world.answer = found([]);
    await world.client.invalidateQueries();
    await expect(
      screen.findByText(
        "This expense isn’t in your list any more, so you can’t change it.",
      ),
    ).resolves.toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("heading", { name: "Your expenses" }),
      ),
    );
  });

  it("keeps what was typed when the page is old, shows what is stored, and then replaces it", async () => {
    world.answer = found([STORED]);
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Change" }));
    type("Amount in USD", "140");

    world.answer = {
      ...found([{ ...STORED, version: 2, amountMinor: 13_156 }]),
      hasMore: true,
    };
    await world.client.invalidateQueries();
    await screen.findByRole("button", { name: "Show older expenses" });
    expect(screen.getByLabelText("Amount in USD")).toHaveProperty(
      "value",
      "140",
    );
    expect(world.commands).toEqual([]);

    world.write = () => {
      world.answer = found([{ ...STORED, version: 3, amountMinor: 13_724 }]);

      return refused("stale", "This expense was changed in the meantime.");
    };

    press("Save and check");
    await expect(
      screen.findByText(/It now says: \$137\.24/u),
    ).resolves.toBeTruthy();
    expect(screen.getByLabelText("Amount in USD")).toHaveProperty(
      "value",
      "140",
    );

    world.write = () => {
      world.answer = found([{ ...STORED, version: 4, amountMinor: 14_000 }]);

      return saved("c1", 4);
    };

    press("Save and check");
    await expect(screen.findByText("$140.00")).resolves.toBeTruthy();
    expect(world.commands.map((one) => one.expectedVersion)).toEqual([1, 3]);
    expect(world.commands[0]?.commandId).not.toBe(world.commands[1]?.commandId);
  });

  it("doesn't let a refresh retarget a save retry to another draft", async () => {
    world.answer = found([STORED]);
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Change" }));
    type("Amount in USD", "149.71");
    world.write = () => {
      world.answer = found([{ ...STORED, version: 2, amountMinor: 13_724 }]);

      return refused("stale", "The expense changed.");
    };

    press("Save and check");
    await screen.findByText(/It now says: \$137\.24/u);

    const retry = screen.getByRole("button", { name: "Save and check" });
    retry.focus();
    world.answer = found([{ ...STORED, version: 3, amountMinor: 28_191 }]);
    await world.client.invalidateQueries();
    await screen.findByText(/It now says: \$281\.91/u);
    expect(document.activeElement).toBe(screen.getByRole("alert"));
    fireEvent.click(retry);
    expect(retry.isConnected).toBe(false);
    expect(world.commands).toHaveLength(1);
    expect(screen.getByLabelText("Amount in USD")).toHaveProperty(
      "value",
      "149.71",
    );

    world.write = () => {
      world.answer = found([{ ...STORED, version: 4, amountMinor: 14_971 }]);

      return saved("c1", 4);
    };

    press("Save and check");
    await screen.findByText("$149.71");
    expect(world.commands.map((one) => one.expectedVersion)).toEqual([1, 3]);
  });

  it("doesn't open another revision returned by the refresh after saving", async () => {
    world.answer = found([
      { ...STORED, amountMinor: 17_342, sent: CORRECTION.sent },
    ]);
    world.write = () => {
      world.answer = found([{ ...CORRECTION, amountMinor: 28_191 }]);

      return saved("c1", 2);
    };

    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Change" }));
    type("Amount in USD", "149.71");
    press("Save and check");
    await screen.findByText("Unsent $281.91");
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(screen.getByRole("button", { name: "Check and send" })).toBeTruthy();
    expect(world.commands).toMatchObject([
      {
        action: "save",
        claimId: "c1",
        expectedVersion: 1,
        amountMinor: 14_971,
      },
    ]);
  });

  it("requires a fresh check when a newer version arrives with Send focused", async () => {
    const draft = { ...CORRECTION, version: 2 };
    const send = await focusSendFor(draft);

    world.write = () => saved("c1", 3);
    expect(screen.getByText("$137.42")).toBeTruthy();
    expect(document.activeElement).toBe(send);
    world.answer = found([{ ...draft, version: 3, amountMinor: 28_191 }]);
    await world.client.invalidateQueries();
    await screen.findByText(/\$281\.91/u);
    fireEvent.click(send);
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("heading", { name: "Your expenses" }),
      ),
    );
    expect(world.commands).toEqual([]);
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(screen.getByRole("status").textContent).toMatch(/check.*again/iu);

    press("Check and send");
    expect(screen.getByText("$281.91")).toBeTruthy();
    expect(world.commands).toEqual([]);
    press("Send");
    await waitFor(() =>
      expect(world.commands).toMatchObject([
        { action: "send", claimId: "c1", expectedVersion: 3 },
      ]),
    );
  });

  it("keeps the same check on refresh but never reopens it after the claim disappears", async () => {
    const send = await focusSendFor(STORED);
    world.answer = { ...found([STORED]), hasMore: true };
    await world.client.invalidateQueries();
    await screen.findByRole("button", { name: "Show older expenses" });
    expect(document.activeElement).toBe(send);

    world.answer = found([{ ...STORED, claimId: "c2", merchant: "Night Bus" }]);
    await world.client.invalidateQueries();
    await screen.findByText("Night Bus");
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();

    world.answer = found([STORED]);
    await world.client.invalidateQueries();
    await screen.findByText("Corner Hardware");
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(screen.getByRole("button", { name: "Check and send" })).toBeTruthy();
    expect(world.commands).toEqual([]);
  });

  it("closes the check when only other work remains open", async () => {
    await focusSendFor(STORED);
    world.answer = found([STORED], [{ ...CHOICE, supportAssignmentId: "s2" }]);
    await world.client.invalidateQueries();
    await screen.findByRole("listitem", { name: "Corner Hardware" });
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Change it" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Change" })).toBeNull();
    expect(screen.getByRole("button", { name: "Add an expense" })).toBeTruthy();
    expect(world.commands).toEqual([]);
  });

  it.each([
    ["sent", RESUBMITTED, 1],
    ["approved", APPROVED, 0],
  ] as const)(
    "closes the check when the same version was %s elsewhere",
    async (_state, sent, changes) => {
      await focusSendFor(CORRECTION);
      world.answer = found([{ ...CORRECTION, sent }]);
      await world.client.invalidateQueries();
      await waitFor(() =>
        expect(screen.queryByRole("button", { name: "Send" })).toBeNull(),
      );
      expect(screen.queryByRole("button", { name: "Change it" })).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Check and send" }),
      ).toBeNull();
      expect(screen.getByText("Resubmitted $137.42")).toBeTruthy();
      expect(screen.queryAllByRole("button", { name: "Change" })).toHaveLength(
        changes,
      );
      expect(document.activeElement).toBe(
        screen.getByRole("heading", { name: "Your expenses" }),
      );
      expect(world.commands).toEqual([]);
    },
  );

  it("distinguishes a private correction from the last amount sent before and after resubmission", async () => {
    world.answer = found([CORRECTION]);
    mount();

    const draft = within(
      await screen.findByRole("listitem", { name: "Corner Hardware" }),
    );

    expect(draft.getByText("Unsent $137.42")).toBeTruthy();
    expect(draft.getByText(/^Last sent \$173\.42 on/u)).toBeTruthy();
    expect(draft.queryByText(/previously submitted|owes you/iu)).toBeNull();
    press("Check and send");

    const check = within(
      screen.getByRole("region", { name: "Check it, then send it" }),
    );

    expect(
      check.getByText("Amount to send").nextElementSibling?.textContent,
    ).toBe("$137.42");
    expect(
      check.getByText("Last amount sent").nextElementSibling?.textContent,
    ).toBe("$173.42");
    expect(world.commands).toEqual([]);

    world.write = () => {
      world.answer = found([{ ...CORRECTION, sent: RESUBMITTED }]);

      return saved("c1", 3);
    };

    press("Send");

    const sent = within(
      await screen.findByRole("listitem", { name: "Corner Hardware" }),
    );

    expect(sent.getByText("Resubmitted $137.42")).toBeTruthy();
    expect(sent.getByText("Previously submitted $173.42.")).toBeTruthy();
    expect(sent.queryByText(/unsent|owes you/iu)).toBeNull();
    expect(sent.queryByRole("button", { name: "Check and send" })).toBeNull();
    expect(world.commands).toMatchObject([
      { action: "send", claimId: "c1", expectedVersion: 3 },
    ]);
  });

  it("keeps an unsent correction when access to the previous submission ends", async () => {
    const work = {
      ...CHOICE,
      supportAssignmentId: "s2",
      label: "Work in the south",
    };

    const reassigned = {
      ...CORRECTION,
      supportAssignmentId: work.supportAssignmentId,
      label: work.label,
    };

    world.answer = found([reassigned], [CHOICE, work]);
    mount();
    await screen.findByText(/^Last sent \$173\.42 on/u);
    press("Check and send");
    expect(screen.getByText("$173.42")).toBeTruthy();

    world.answer = found(
      [
        {
          ...reassigned,
          sent: HIDDEN,
        },
      ],
      [work],
    );
    await world.client.invalidateQueries();
    await screen.findByText(/last submission.*unavailable/iu);
    expect(world.requestedViews).toEqual(["history", "history"]);

    const check = within(
      screen.getByRole("region", { name: "Check it, then send it" }),
    );

    expect(
      check.getByText("Amount to send").nextElementSibling?.textContent,
    ).toBe("$137.42");
    expect(
      check.getByText(/finance team can’t see your changes yet/iu),
    ).toBeTruthy();
    expect(check.queryByText(/Last amount sent|\$173\.42/u)).toBeNull();
    expect(check.getByRole("button", { name: "Send" })).toBeTruthy();
    press("Send it later");

    const row = within(
      screen.getByRole("listitem", { name: "Corner Hardware" }),
    );

    expect(row.getByText("Unsent $137.42")).toBeTruthy();
    expect(row.getByText(/last submission.*unavailable/iu)).toBeTruthy();
    expect(
      row.getByText(/finance team can’t see your changes yet/iu),
    ).toBeTruthy();
    expect(row.queryByText(/Last sent|\$173\.42|not sent yet/iu)).toBeNull();
    expect(
      row.getAllByRole("time").map((time) => time.getAttribute("datetime")),
    ).toEqual(["2026-12-26"]);
    expect(row.queryByRole("button", { name: "Put away" })).toBeNull();
    expect(row.getByRole("button", { name: "Change" })).toBeTruthy();
    expect(row.getByRole("button", { name: "Check and send" })).toBeTruthy();
    expect(world.commands).toEqual([]);
  });

  it("closes Change when the submitted version is approved with Save focused", async () => {
    world.answer = found([{ ...CORRECTION, sent: RESUBMITTED }]);
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Change" }));
    type("Amount in USD", "149.71");
    const save = screen.getByRole("button", { name: "Save and check" });
    save.focus();

    world.answer = found([{ ...CORRECTION, sent: APPROVED }]);
    await world.client.invalidateQueries();
    await waitFor(() => expect(save.isConnected).toBe(false));
    fireEvent.click(save);
    expect(world.commands).toEqual([]);
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Your expenses" }),
    );
    expect(screen.getByRole("status").textContent).toMatch(/approved/iu);
    expect(screen.getByText(/owes you \$137\.42/u)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Change" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Save and check" })).toBeNull();
  });

  it("never promises a replacement when approval wins a race with Save", async () => {
    world.answer = found([{ ...CORRECTION, sent: RESUBMITTED }]);
    world.write = () => {
      world.answer = found([{ ...CORRECTION, sent: APPROVED }]);

      return refused("stale", "This expense changed. Try again.");
    };

    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Change" }));
    type("Amount in USD", "149.71");
    press("Save and check");
    const add = await screen.findByRole("button", { name: "Add an expense" });
    await waitFor(() => expect(add).toHaveProperty("disabled", false));
    expect(world.commands).toMatchObject([
      {
        action: "save",
        claimId: "c1",
        expectedVersion: 3,
        amountMinor: 14_971,
      },
    ]);
    expect(document.body.textContent).not.toMatch(
      /takes its place|try again/iu,
    );
    expect(screen.getByText(/owes you \$137\.42/u)).toBeTruthy();
    expect(screen.getByRole("status").textContent).toMatch(/approved/iu);
    expect(screen.queryByRole("button", { name: "Save and check" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Change" })).toBeNull();
    fireEvent.click(add);
    expect(screen.getByLabelText("Amount in USD")).toHaveProperty("value", "");
  });

  describe("when the organization's card paid", () => {
    const PART_NOTE =
      "The organization paid USD 36.01 by card. Please submit only what you paid.";

    const part: OwnExpense = {
      ...STORED,
      cardLimitMinor: 10_141,
      sent: {
        ...SENT,
        decision: {
          disposition: "needs_information",
          note: PART_NOTE,
          decidedAt: "2026-12-27T11:00:00Z",
          owedMinor: null,
          cardPaidMinor: 3601,
        },
      },
    };

    const whole: OwnExpense = {
      ...STORED,
      cardLimitMinor: 0,
      sent: {
        ...SENT,
        decision: {
          disposition: "rejected",
          note: "The organization paid USD 137.42 by card.",
          decidedAt: "2026-12-27T11:00:00Z",
          owedMinor: null,
          cardPaidMinor: 13_742,
        },
      },
    };

    const LEFT =
      "Your organization’s card paid part of this. You can send up to $101.41.";

    const NOTHING_LEFT =
      "Your organization’s card paid for this, so nothing more can be sent. If you paid some of it yourself, ask your finance team.";

    it("says how much is left, and takes no more than that", async () => {
      world.answer = found([part]);
      mount();
      await expect(screen.findByText(PART_NOTE)).resolves.toBeTruthy();
      expect(screen.getByText(LEFT)).toBeTruthy();
      expect(
        screen.getByText("You can change it and send it again."),
      ).toBeTruthy();
      press("Change");
      expect(
        screen.getByText(
          "Enter only what you paid yourself. Your organization’s card paid the rest.",
        ),
      ).toBeTruthy();

      for (const amount of ["137.42", "101.42"]) {
        type("Amount in USD", amount);
        press("Save and check");
        await expect(
          screen.findByText(
            "Your organization’s card paid part of this. Enter 101.41 or less.",
          ),
          amount,
        ).resolves.toBeTruthy();
      }

      expect(world.commands).toEqual([]);

      world.write = () => {
        world.answer = found([{ ...part, version: 2, amountMinor: 10_141 }]);

        return saved("c1", 2);
      };

      type("Amount in USD", "101.41");
      press("Save and check");
      await expect(
        screen.findByRole("button", { name: "Send" }),
      ).resolves.toBeTruthy();
      expect(world.commands).toMatchObject([
        { action: "save", claimId: "c1", amountMinor: 10_141 },
      ]);
    });

    it("doesn't offer to send a change that still claims what the card paid", async () => {
      world.answer = found([{ ...part, version: 2 }]);
      mount();
      await expect(
        screen.findByText(`${LEFT} Change the amount before you send it.`),
      ).resolves.toBeTruthy();
      expect(
        screen.queryByRole("button", { name: "Check and send" }),
      ).toBeNull();
      expect(screen.getByRole("button", { name: "Change" })).toBeTruthy();
    });

    it("withdraws Send from an open check when the card's part is found meanwhile", async () => {
      const draft = { ...part, version: 2 };
      await focusSendFor({
        ...draft,
        cardLimitMinor: null,
        sent: { ...SENT, decision: null },
      });
      world.answer = found([draft]);
      await world.client.invalidateQueries();
      await expect(
        screen.findByText(`${LEFT} Change the amount before you send it.`),
      ).resolves.toBeTruthy();
      expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
      expect(screen.getByRole("button", { name: "Change it" })).toBeTruthy();
    });

    it("says that nothing is left when the card paid all of it, and offers no change", async () => {
      world.answer = found([whole]);
      mount();
      await expect(screen.findByText(NOTHING_LEFT)).resolves.toBeTruthy();
      expect(screen.queryByText(/send it again/u)).toBeNull();
      expect(screen.queryByRole("button", { name: "Change" })).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Check and send" }),
      ).toBeNull();
      expect(
        screen.getByRole("button", { name: "Add an expense" }),
      ).toBeTruthy();
    });

    it("closes an open change once the card turns out to have paid all of it", async () => {
      world.answer = found([{ ...STORED, sent: SENT }]);
      mount();
      fireEvent.click(await screen.findByRole("button", { name: "Change" }));
      type("Amount in USD", "100.00");
      world.answer = found([whole]);
      await world.client.invalidateQueries();
      await waitFor(() =>
        expect(screen.getByRole("status").textContent).toBe(
          "Your organization’s card paid for this expense. You can’t change or send it any more.",
        ),
      );
      expect(screen.queryByLabelText("Amount in USD")).toBeNull();
      expect(world.commands).toEqual([]);
    });
  });

  it("doesn't offer a change of answered work the person can't open any more", async () => {
    world.answer = found(
      [
        {
          ...STORED,
          sent: {
            ...SENT,
            decision: {
              disposition: "needs_information",
              note: "Which shop?",
              decidedAt: "2026-12-27T11:00:00Z",
              owedMinor: null,
            },
          },
        },
      ],
      [],
    );
    mount();
    await expect(
      screen.findByText("It can’t be changed here now. Ask your finance team."),
    ).resolves.toBeTruthy();
    expect(screen.queryByText(/send it again/u)).toBeNull();
    expect(screen.queryByRole("button", { name: "Change" })).toBeNull();
  });

  it("requires a new confirmation when a draft changes with Put away open", async () => {
    world.answer = found([STORED]);
    mount();
    const trigger = await screen.findByRole("button", { name: "Put away" });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await screen.findByRole("alertdialog");
    const confirm = within(dialog).getByRole("button", { name: "Put away" });
    confirm.focus();

    await world.client.invalidateQueries();
    expect(document.activeElement).toBe(confirm);
    world.answer = found([
      { ...STORED, version: 2, merchant: "Second Street" },
    ]);
    await world.client.invalidateQueries();
    await screen.findByText("Second Street");
    await act(async () => {
      fireEvent.click(confirm);
    });
    expect(world.commands).toEqual([]);
    expect(within(dialog).getByText("This expense changed")).toBeTruthy();
    expect(
      within(dialog).queryByRole("button", { name: "Put away" }),
    ).toBeNull();
    const keep = within(dialog).getByRole("button", { name: "Keep it" });
    await waitFor(() => expect(document.activeElement).toBe(keep));
    fireEvent.click(keep);
    await waitFor(() => expect(document.activeElement).toBe(trigger));

    fireEvent.click(trigger);
    const updated = await screen.findByRole("alertdialog");
    fireEvent.click(within(updated).getByRole("button", { name: "Put away" }));
    await waitFor(() =>
      expect(world.commands).toMatchObject([
        { action: "put_away", claimId: "c1", expectedVersion: 2 },
      ]),
    );
  });

  it("keeps a put-away refusal focused when it arrives before the dialog closes", async () => {
    const closing = Promise.withResolvers<undefined>();
    world.answer = found([STORED]);
    world.write = () => refused("stale", "This expense changed. Try again.");
    mount();

    fireEvent.click(await screen.findByRole("button", { name: "Put away" }));
    const dialog = await screen.findByRole("alertdialog");
    Object.defineProperty(dialog, "getAnimations", {
      value: () => [{ finished: closing.promise }],
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Put away" }));
    const problem = await screen.findByRole("alert");
    await waitFor(() => expect(document.activeElement).toBe(problem));
    expect(dialog.isConnected).toBe(true);

    closing.resolve(undefined);
    await waitFor(() => expect(dialog.isConnected).toBe(false));
    expect(document.activeElement).toBe(problem);
  });
});
