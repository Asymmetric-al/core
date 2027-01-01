// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import ExpensesPage from "../../../../apps/missionary/app/expenses/page-client";
import { AppShell } from "../../../../apps/missionary/components/app-shell";
import type { OwnExpense } from "@asym/api/field-accounts/expenses/claim-answer";
import {
  CHOICE,
  STORED,
  SENT,
  CORRECTION,
  APPROVED,
  found,
  saved,
  refused,
  mount,
  type,
  press,
  fillIn,
  world,
  freshOwnExpensesPage,
} from "./own-expenses-harness";

freshOwnExpensesPage();

describe("a missionary's own expenses (AL-1184)", () => {
  it("writes down 137.42, shows it once more, and sends it", async () => {
    world.write = ({ action }) => {
      world.answer = found([
        action === "save" ? STORED : { ...STORED, sent: SENT },
      ]);

      return saved();
    };

    mount();
    await fillIn();
    press("Save and check");

    const heading = await screen.findByRole("heading", {
      name: "Check it, then send it",
    });

    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(screen.getByText("$137.42")).toBeTruthy();
    expect(world.commands).toEqual([
      {
        action: "save",
        claimId: null,
        expectedVersion: 0,
        supportAssignmentId: "s1",
        incurredOn: "2026-12-26",
        merchant: "Corner Hardware",
        businessPurpose: "Tools for the clinic roof",
        currency: "usd",
        amountMinor: 13_742,
        paidByClaimant: true,
        commandId: world.commands[0]?.commandId,
      },
    ]);

    press("Send");
    await expect(
      screen.findByText("Sent to your finance team."),
    ).resolves.toBeTruthy();
    expect(world.commands[1]).toMatchObject({
      action: "send",
      claimId: "c1",
      expectedVersion: 1,
    });
    expect(
      within(screen.getByRole("list", { name: "Your expenses" })).getByText(
        /^Sent/u,
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Put away" })).toBeNull();
  });

  it("names each missing answer at its field, sends nothing, and goes to the first", async () => {
    mount();
    fireEvent.click(
      await screen.findByRole("button", { name: "Add an expense" }),
    );
    press("Save and check");

    await expect(
      screen.findByText("Enter the day you paid."),
    ).resolves.toBeTruthy();
    expect(screen.getByText("Enter who you paid.")).toBeTruthy();
    expect(screen.getByText("Enter what it was for.")).toBeTruthy();
    expect(
      screen.getByText(
        "Enter an amount like 137.42, without a currency sign or commas.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Tick this if you paid. Only what you paid yourself goes here.",
      ),
    ).toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByLabelText("Day you paid"),
      ),
    );
    expect(world.commands).toEqual([]);
  });

  it.each(["0", "0.00", "-137.42", "137.425", "137,42", "$137.42", "1e3", ""])(
    "doesn't take %j for an amount",
    async (amount) => {
      mount();
      await fillIn(amount);
      press("Save and check");
      await expect(
        screen.findByText(
          "Enter an amount like 137.42, without a currency sign or commas.",
        ),
      ).resolves.toBeTruthy();
      expect(world.commands).toEqual([]);
    },
  );

  it.each([
    ["jpy", 0, "137", 137, "like 13742,"],
    ["kwd", 3, "1.234", 1234, "like 137.420,"],
  ] as const)(
    "counts %s in its own smallest unit",
    async (currency, exponent, amount, amountMinor, hint) => {
      world.answer = found([], [{ ...CHOICE, currency, exponent }]);
      mount();
      fireEvent.click(
        await screen.findByRole("button", { name: "Add an expense" }),
      );
      type(`Amount in ${currency.toUpperCase()}`, "x");
      press("Save and check");
      await expect(
        screen.findByText(new RegExp(hint, "u")),
      ).resolves.toBeTruthy();
      type("Day you paid", "2026-12-26");
      type("Who you paid", "Shop");
      type("What it was for", "Work");
      type(`Amount in ${currency.toUpperCase()}`, amount);
      fireEvent.click(
        screen.getByRole("checkbox", { name: "I paid this myself" }),
      );
      press("Save and check");
      await waitFor(() => expect(world.commands).toHaveLength(1));
      expect(world.commands[0]).toMatchObject({ currency, amountMinor });
    },
  );

  it("doesn't take a day that is still to come where the organization is", async () => {
    mount();
    await fillIn();
    type("Day you paid", "2026-12-28");
    press("Save and check");
    await expect(
      screen.findByText(
        "It’s still Dec 27, 2026 for your organization, so a later day can’t be saved yet.",
      ),
    ).resolves.toBeTruthy();
    expect(world.commands).toEqual([]);
  });

  it("sends the same command again after a lost answer, and keeps what was typed", async () => {
    let fails = true;

    world.write = () => {
      if (fails) {
        fails = false;
        throw new TypeError("offline");
      }

      world.answer = found([STORED]);

      return saved();
    };

    mount();
    await fillIn();
    press("Save and check");

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("it won’t be saved twice");
    expect(screen.getByLabelText("Amount in USD")).toHaveProperty(
      "value",
      "137.42",
    );
    press("Save and check");
    await screen.findByRole("heading", { name: "Check it, then send it" });
    expect(world.commands).toHaveLength(2);
    expect(world.commands[1]).toEqual(world.commands[0]);
  });

  it("never writes a second expense when one is corrected after a lost answer", async () => {
    world.write = () => {
      world.answer = found([STORED]);
      throw new TypeError("offline");
    };

    mount();
    await fillIn();
    press("Save and check");
    await screen.findByRole("alert");
    type("Amount in USD", "140");

    world.write = () =>
      refused("command_reused", "An earlier try was saved after all.");

    press("Save and check");
    await expect(
      screen.findByText("An earlier try was saved after all."),
    ).resolves.toBeTruthy();
    press("Cancel");
    fireEvent.click(await screen.findByRole("button", { name: "Change" }));
    expect(screen.getByLabelText("Amount in USD")).toHaveProperty(
      "value",
      "137.42",
    );
    press("Cancel");
    await fillIn();
    world.write = () => saved("c2");
    press("Save and check");
    await waitFor(() => expect(world.commands).toHaveLength(3));

    const [first, corrected, another] = world.commands.map(
      ({ commandId }) => commandId,
    );

    expect(corrected).toBe(first);
    expect(another).not.toBe(first);
  });

  it("never offers an old version to send when the page couldn't be read after a change", async () => {
    world.answer = found([{ ...STORED, sent: SENT }]);
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Change" }));
    type("Amount in USD", "200");

    world.write = () => {
      world.isDown = true;

      return saved("c1", 2);
    };

    press("Save and check");
    await expect(
      screen.findByText("Saved. The list below doesn’t show it yet."),
    ).resolves.toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    world.isDown = false;
    world.answer = found([
      { ...STORED, version: 2, amountMinor: 20_000, sent: SENT },
    ]);
    await world.client.invalidateQueries();
    fireEvent.click(await screen.findByRole("button", { name: "Send" }));
    await waitFor(() => expect(world.commands).toHaveLength(2));
    expect(world.commands[1]).toMatchObject({
      action: "send",
      expectedVersion: 2,
    });
  });

  it("says that it is sending only while it sends", async () => {
    const reread = Promise.withResolvers<undefined>();
    const { fetch: normal } = globalThis;
    vi.stubGlobal("fetch", async (route: string, init?: RequestInit) => {
      if (world.commands.length > 0 && init?.method !== "POST") {
        await reread.promise;
      }

      return await normal(route, init);
    });
    world.write = () => {
      world.answer = found([STORED]);

      return saved();
    };

    mount();
    await fillIn();
    press("Save and check");
    reread.resolve(undefined);

    const send = await screen.findByRole("button", {
      name: /^Send(?:ing…)?$/u,
    });

    expect(send.textContent).toBe("Send");

    const answered = Promise.withResolvers<Response>();
    world.write = () => answered.promise;
    fireEvent.click(send);
    await expect(
      screen.findByRole("button", { name: "Sending…" }),
    ).resolves.toBeTruthy();
    answered.resolve(saved());
    await screen.findByRole("heading", { name: "Your expenses" });
  });

  it("offers only work of the same legal entity for an expense that exists, and names the entity where there are two", async () => {
    const south = {
      ...CHOICE,
      supportAssignmentId: "s2",
      label: "Work in the south",
    };

    const abroad = {
      ...CHOICE,
      supportAssignmentId: "s3",
      label: "Work abroad",
      legalEntityId: "e2",
      legalEntityName: "Quiet Org Ltd.",
    };

    world.answer = found([STORED], [CHOICE, south, abroad]);
    mount();

    const offered = async () => {
      fireEvent.click(screen.getByRole("combobox", { name: "Your work" }));

      return (await screen.findAllByRole("option")).map(
        ({ textContent }) => textContent,
      );
    };

    fireEvent.click(await screen.findByRole("button", { name: "Change" }));
    await expect(offered()).resolves.toEqual([
      "Work in the north (USD)",
      "Work in the south (USD)",
    ]);
    cleanup();
    world.client.clear();
    mount();
    fireEvent.click(
      await screen.findByRole("button", { name: "Add an expense" }),
    );
    await expect(offered()).resolves.toEqual([
      "Work in the north · Quiet Org Inc. (USD)",
      "Work in the south · Quiet Org Inc. (USD)",
      "Work abroad · Quiet Org Ltd. (USD)",
    ]);
  });

  it("shows an approved expense with what is owed, and takes no change to it", async () => {
    world.answer = found([{ ...CORRECTION, sent: APPROVED }]);
    mount();
    await expect(
      screen.findByText(
        /Quiet Org Inc\. owes you \$137\.42\. This page doesn’t show whether it was paid: ask your finance team\./u,
      ),
    ).resolves.toBeTruthy();
    expect(screen.getByText("Previously submitted $173.42.")).toBeTruthy();
    expect(screen.queryByText(/owes you \$173\.42/u)).toBeNull();
    expect(screen.queryByRole("button", { name: "Change" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Put away" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Check and send" })).toBeNull();
  });

  it.each([
    [
      "ready",
      0,
      0,
      "Quiet Org Inc. owes you $137.42. Finance hasn’t handed it over yet.",
    ],
    [
      "waiting",
      0,
      0,
      "Quiet Org Inc. owes you $137.42. Finance is processing it.",
    ],
    [
      "partly_paid",
      10_000,
      0,
      "Quiet Org Inc. owes you $137.42. Partially paid: finance recorded $100.00.",
    ],
    [
      "returned",
      0,
      0,
      "Quiet Org Inc. owes you $137.42. Finance is resolving a returned payment.",
    ],
    ["recorded", 13_742, 0, "Payment recorded by finance: $137.42."],
    [
      "overpaid",
      13_742,
      3600,
      "Payment recorded by finance: $173.42. That is $36.00 more than what was owed.",
    ],
  ] as const)(
    "says where an approved expense stands when it is %s",
    async (stage, coveredMinor, overpaidMinor, words) => {
      world.answer = found([
        {
          ...CORRECTION,
          sent: {
            ...APPROVED,
            decision: {
              ...APPROVED.decision,
              reimbursement: {
                stage,
                coveredMinor,
                overpaidMinor,
                paidOn: null,
              },
            },
          },
        },
      ]);
      mount();
      await expect(screen.findByText(words)).resolves.toBeTruthy();
      expect(document.body.textContent).not.toMatch(/doesn’t show whether/u);
    },
  );

  it.each([
    ["needs_information", "Which shop?", /Your reviewer asked/u],
    ["rejected", "Bought for the home.", /Declined/u],
  ] as const)(
    "shows the reviewer's words after %s, and offers a change",
    async (disposition, note, says) => {
      world.answer = found([
        {
          ...STORED,
          sent: {
            ...SENT,
            decision: {
              disposition,
              note,
              decidedAt: "2026-12-27T11:00:00Z",
              owedMinor: null,
            },
          },
        },
      ]);
      mount();
      await expect(screen.findByText(note)).resolves.toBeTruthy();
      expect(screen.getByText(says)).toBeTruthy();
      expect(
        screen.getByText("You can change it and send it again."),
      ).toBeTruthy();
      expect(document.body.textContent).not.toMatch(/ owes /u);
      expect(screen.getByRole("button", { name: "Change" })).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: "Check and send" }),
      ).toBeNull();
    },
  );

  it("asks before it puts a draft away", async () => {
    world.answer = found([STORED]);
    world.write = () => {
      world.answer = found([]);

      return saved();
    };

    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Put away" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(world.commands).toEqual([]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Put away" }));
    await expect(
      screen.findByText("Put away. It isn’t in your list any more."),
    ).resolves.toBeTruthy();
    expect(world.commands).toMatchObject([
      { action: "put_away", claimId: "c1", expectedVersion: 1 },
    ]);
  });

  it.each(["Keep it", "Escape"])(
    "focuses the list while putting a draft away and the trigger after cancelling a retry with %s",
    async (dismissal) => {
      const reply = Promise.withResolvers<Response>();
      world.answer = found([STORED]);
      world.write = () => reply.promise;
      mount();

      const trigger = await screen.findByRole("button", { name: "Put away" });
      const heading = screen.getByRole("heading", { name: "Your expenses" });
      trigger.focus();
      fireEvent.click(trigger);
      const dialog = await screen.findByRole("alertdialog");
      const confirm = within(dialog).getByRole("button", { name: "Put away" });
      confirm.focus();
      fireEvent.click(confirm);

      await waitFor(() => expect(dialog.isConnected).toBe(false));
      await waitFor(() => expect(trigger).toHaveProperty("disabled", true));
      expect(document.activeElement).toBe(heading);

      reply.resolve(refused("stale", "This expense changed. Try again."));
      const problem = await screen.findByRole("alert");
      await waitFor(() => expect(document.activeElement).toBe(problem));

      fireEvent.click(trigger);
      const retry = await screen.findByRole("alertdialog");
      const keep = within(retry).getByRole("button", { name: "Keep it" });
      keep.focus();

      if (dismissal === "Escape") {
        fireEvent.keyDown(keep, { key: "Escape", code: "Escape" });
      } else {
        fireEvent.click(keep);
      }

      await waitFor(() => expect(document.activeElement).toBe(trigger));
      expect(world.commands).toHaveLength(1);
    },
  );

  it("puts two away in a row, and says so and takes focus both times", async () => {
    const other = { ...STORED, claimId: "c2", merchant: "Night Bus" };
    world.answer = found([STORED, other]);
    mount();
    const said: Node[] = [];

    const leaving = (left: OwnExpense[]) => () => {
      world.answer = found(left);

      return saved();
    };

    for (const left of [[other], []]) {
      world.write = leaving(left);

      const [first] = await screen.findAllByRole("button", {
        name: "Put away",
      });

      if (first) {
        fireEvent.click(first);
      }

      const dialog = await screen.findByRole("alertdialog");
      fireEvent.click(within(dialog).getByRole("button", { name: "Put away" }));
      await waitFor(() =>
        expect(screen.queryAllByRole("listitem")).toHaveLength(left.length),
      );
      await waitFor(() =>
        expect(document.activeElement).toBe(
          screen.getByRole("heading", { name: "Your expenses" }),
        ),
      );
      said.push(
        await screen.findByText("Put away. It isn’t in your list any more."),
      );
    }

    expect(said[0]).not.toBe(said[1]);
    expect(said[0]?.isConnected).toBe(false);
  });

  it("offers no sending for a day before the program, and says why", async () => {
    world.answer = found([{ ...STORED, dayIsCovered: false }]);
    mount();
    await expect(
      screen.findByText(/Expenses weren’t turned on yet on this day/u),
    ).resolves.toBeTruthy();
    expect(screen.queryByRole("button", { name: "Check and send" })).toBeNull();
    expect(screen.getByRole("button", { name: "Change" })).toBeTruthy();
  });

  it("stays readable, and takes nothing new, once the program is off", async () => {
    world.answer = found([STORED], []);
    mount();
    await expect(screen.findByText("Corner Hardware")).resolves.toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add an expense" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Change" })).toBeNull();
    expect(screen.getByRole("button", { name: "Put away" })).toBeTruthy();
  });

  it("shows the page and its menu entry only where expenses are offered, and keeps both while they are read again", async () => {
    mount(
      <AppShell role="missionary">
        <ExpensesPage />
      </AppShell>,
    );
    await expect(
      screen.findByRole("link", { name: "Expenses" }),
    ).resolves.toBeTruthy();
    expect(world.entryList).toBe("history");
    expect(document.title).toBe("Expenses | Missionary Dashboard");

    let release = () => {};

    const { fetch: normal } = globalThis;
    vi.stubGlobal("fetch", async (...args: Parameters<typeof fetch>) => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });

      return await normal(...args);
    });

    const again = world.client.invalidateQueries({
      queryKey: ["missionary", "own-expenses"],
    });

    await waitFor(() => expect(world.client.isFetching()).toBeGreaterThan(0));
    expect(screen.getByRole("link", { name: "Expenses" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "Expenses",
    );
    vi.stubGlobal("fetch", normal);
    release();
    await world.client.cancelQueries();
    await again;

    cleanup();
    world.client.clear();
    world.answer = { state: "not_found" };

    const { container } = mount(
      <AppShell role="missionary">
        <ExpensesPage />
      </AppShell>,
    );

    await expect(
      screen.findByRole("heading", { name: "Page not found" }),
    ).resolves.toBeTruthy();
    expect(container.textContent).not.toMatch(/expens/iu);
  });
});
