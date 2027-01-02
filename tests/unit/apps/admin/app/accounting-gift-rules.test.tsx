// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { PolicyChoices } from "../../../../../packages/api/src/admin/accounting/answer";
import {
  ACCEPTANCE,
  ENTITY,
  OTHER_QUESTIONS,
  SEPARATE,
  START,
  WITHIN,
  NATIVE,
  accept,
  withNative,
  choose,
  confirmButton,
  createGiftRulesHarness,
} from "./accounting-gift-rules-harness";
import type { GiftRulesHarness, Stored } from "./accounting-gift-rules-harness";

let harness: GiftRulesHarness;
let server: GiftRulesHarness["server"];
let sent: GiftRulesHarness["sent"];
let client: GiftRulesHarness["client"];
let digestOf: GiftRulesHarness["digestOf"];
let show: GiftRulesHarness["show"];

beforeEach(() => {
  harness = createGiftRulesHarness();
  ({ server, sent, client, digestOf, show } = harness);
});

afterEach(() => {
  harness.end();
});

describe("AL-1052: the rules for gifts on the Accounting page", () => {
  it("shows the suggested rules in plain words, with both starting answers chosen and nothing accepted", async () => {
    const view = show();
    await confirmButton(view);
    expect(view.getByText("Not confirmed yet")).toBeTruthy();

    for (const group of [/show refunds/u, /disputes you lose/u]) {
      expect(
        within(view.getByRole("radiogroup", { name: group }))
          .getByRole("radio", { name: "Inside contribution income" })
          .getAttribute("aria-checked"),
      ).toBe("true");
    }

    expect(view.getByText(/A refund lowers contribution income/u)).toBeTruthy();
    expect(view.getByText("Gifts toward a missionary")).toBeTruthy();
    expect(view.getByText("Gifts dated before your books begin")).toBeTruthy();
    expect(
      view.getByText("Gifts dated in a period you’ve already closed"),
    ).toBeTruthy();
    expect(
      view.getByText(
        "A refund or a lost dispute first lowers what you still owe on that gift, then income, and last a promise it had paid, which the donor then owes again. Only the income part is covered so far. Anything else waits.",
      ),
    ).toBeTruthy();
    expect(
      view.getByText(
        "Asym never works out one of these from the other: a gift or a payment for something, a gift with or without a condition, a donor’s restriction or your own designation, an expense’s type or its purpose.",
      ),
    ).toBeTruthy();
    expect(
      view.getByText(
        /Asym won’t record a lost dispute until it also has a rule for open ones/u,
      ),
    ).toBeTruthy();
    expect(
      view.getByText(
        "Asym never adds imported gifts, the ones marked “Recorded outside Asym”, to your books by itself.",
      ),
    ).toBeTruthy();
    expect(view.getAllByText(/what it lowered goes back up/u)).toHaveLength(2);
    expect(
      view
        .getByRole("checkbox", { name: ACCEPTANCE })
        .getAttribute("aria-checked"),
    ).toBe("false");
    expect(view.queryByLabelText(/Why are the rules changing/u)).toBeNull();
    expect(view.container.textContent).not.toMatch(
      /posted_|_income|clearing|debit|credit|GAAP|phase|digest/iu,
    );
  });

  it("does not send without the acceptance, and takes the person to the box", async () => {
    const view = show();
    fireEvent.click(await confirmButton(view));
    const summary = await view.findByText("The rules aren’t confirmed yet");
    await waitFor(() =>
      expect(document.activeElement?.contains(summary)).toBe(true),
    );
    fireEvent.click(view.getByRole("link", { name: /Tick the box/u }));
    expect(document.activeElement).toBe(
      view.getByRole("checkbox", { name: ACCEPTANCE }),
    );
    expect(sent).toEqual([]);
  });

  it("sends the digest of the rules shown for the chosen answers, and clears the acceptance when an answer changes", async () => {
    const view = show();
    await confirmButton(view);
    fireEvent.click(view.getByRole("checkbox", { name: ACCEPTANCE }));
    choose(view, /show refunds/u, "On a line of their own");
    await view.findByText(/A refund goes on a line of its own/u);
    const box = view.getByRole("checkbox", { name: ACCEPTANCE });
    expect(box.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(box);
    fireEvent.click(await confirmButton(view));
    await view.findByText("Confirmed");
    const choices = { refunds: SEPARATE, lostDisputes: WITHIN } as const;
    expect(sent).toMatchObject([
      {
        legalEntityId: ENTITY,
        choices,
        expectedVersion: 0,
        contentSha256: digestOf(choices),
        reason: null,
      },
    ]);
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe(
        "How your books record gifts",
      ),
    );
    expect(view.queryByRole("button", { name: "Confirm rules" })).toBeNull();
  });

  it("takes no tick while the rules for a new answer are loading, and takes it once they are shown", async () => {
    const view = show();
    await confirmButton(view);
    choose(view, /disputes you lose/u, "On a line of their own");
    expect(view.getByText("Loading the rules…")).toBeTruthy();
    const box = () => view.getByRole("checkbox", { name: ACCEPTANCE });

    const dimmed = () =>
      box().closest('[data-slot="field"]')?.matches('[data-disabled="true"]');

    expect(box().getAttribute("aria-disabled")).toBe("true");
    expect(dimmed()).toBe(true);
    fireEvent.click(box());
    await view.findByText(/A dispute you lose goes on a line of its own/u);
    expect(box().getAttribute("aria-checked")).toBe("false");
    expect(box().getAttribute("aria-disabled")).toBeNull();
    expect(dimmed()).toBe(false);
    fireEvent.click(box());
    expect(box().getAttribute("aria-checked")).toBe("true");
  });

  it("asks for a reason and says what changes when it replaces rules", async () => {
    server.versions = [{ choices: START, reason: null }];
    const view = show();
    fireEvent.click(await view.findByRole("button", { name: "Change rules" }));
    expect(view.getByText(/Nothing changes/u)).toBeTruthy();
    choose(view, /disputes you lose/u, "On a line of their own");
    await view.findByText(/A dispute you lose goes on a line of its own/u);
    expect(view.getByText(/Lost disputes: from/u).textContent).toContain(
      "“Inside contribution income” to “On a line of their own”",
    );
    fireEvent.click(view.getByRole("checkbox", { name: ACCEPTANCE }));
    fireEvent.click(await confirmButton(view));
    fireEvent.click(
      await view.findByRole("link", { name: /Say why the rules change/u }),
    );
    const reason = view.getByLabelText(/Why are the rules changing/u);
    expect(document.activeElement).toBe(reason);
    fireEvent.change(reason, { target: { value: "  New accountant  " } });
    fireEvent.click(await confirmButton(view));
    const earlier = await view.findByRole("list", { name: "Earlier versions" });
    expect(earlier.textContent).toContain("Version 1");
    expect(earlier.textContent).not.toContain("New accountant");
    expect(view.getByText("Why it changed: New accountant")).toBeTruthy();
    expect(sent).toMatchObject([
      { expectedVersion: 1, reason: "New accountant" },
    ]);
  });

  it("says that there are newer rules, what they change, and keeps the older ones readable", async () => {
    server.versions = [{ choices: START, reason: null, rulesVersion: 1 }];
    const view = show();
    await view.findByText("There are newer rules");
    expect(
      view.getByText(/now go into your books as money you owe/u),
    ).toBeTruthy();
    expect(
      view.getByText(/adds for fees now has no donor restrictions/u),
    ).toBeTruthy();
    expect(view.queryByText(/without donor restrictions/u)).toBeNull();
    expect(
      view.queryByText("Money you hold for someone else", { selector: "dt" }),
    ).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "Change rules" }));
    expect(view.queryByText(/Nothing changes/u)).toBeNull();
    expect(
      view
        .getByText(/now go into your books as money you owe/u)
        .closest("section")?.textContent,
    ).toContain("What changes");
    expect(view.getByText(/without donor restrictions/u)).toBeTruthy();
    expect(
      view.getByText("Money you hold for someone else", { selector: "dt" }),
    ).toBeTruthy();
  });

  it("says only what the newest rules add to rules confirmed under the version before", async () => {
    server.versions = [{ choices: START, reason: null, rulesVersion: 2 }];
    server.newest = 3;
    const view = show();
    await view.findByText("There are newer rules");
    expect(
      view.getByText(/Gifts toward a missionary now go into your books/u),
    ).toBeTruthy();
    expect(
      view.queryByText(/now go into your books as money you owe/u),
    ).toBeNull();
    expect(
      view.queryByText("Gifts toward a missionary", { selector: "dt" }),
    ).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "Change rules" }));
    const changes = view.getByRole("region", { name: "What changes" });
    expect(changes.textContent).toMatch(
      /Gifts toward a missionary now go into your books/u,
    );
    expect(changes.textContent).not.toMatch(/money you owe|Nothing changes/u);
    expect(
      view.getByText("Gifts toward a missionary", { selector: "dt" })
        .nextElementSibling?.textContent,
    ).toMatch(/fund your team chose.*restricts nothing/su);
  });

  it("says all that changed since the first rules when two versions came after them", async () => {
    server.versions = [{ choices: START, reason: null, rulesVersion: 1 }];
    server.newest = 3;
    const view = show();

    const notice = (await view.findByText("There are newer rules")).closest(
      '[role="note"]',
    );

    fireEvent.click(view.getByRole("button", { name: "Change rules" }));

    for (const place of [
      notice,
      view.getByRole("region", { name: "What changes" }),
    ]) {
      expect(place?.textContent).toMatch(/now go into your books as money/u);
      expect(place?.textContent).toMatch(
        /Gifts toward a missionary now go into your books/u,
      );
      expect(place?.textContent).not.toContain("Nothing changes");
    }
  });

  it("asks a person who can only look for no change to the older rules", async () => {
    server.versions = [{ choices: START, reason: null, rulesVersion: 1 }];
    const view = show(false);
    await view.findByText("There are newer rules");
    expect(view.queryByText(/Change your rules/u)).toBeNull();
    expect(
      view.getByText(/administrators of this organization can change/u),
    ).toBeTruthy();
  });

  it("says nothing of newer rules to people whose rules are the newest", async () => {
    server.versions = [{ choices: START, reason: null }];
    const view = show();
    await view.findByRole("button", { name: "Change rules" });
    expect(view.queryByText("There are newer rules")).toBeNull();
  });

  it("keeps the current rules when the person changes nothing", async () => {
    server.versions = [{ choices: START, reason: null }];
    const view = show();
    fireEvent.click(await view.findByRole("button", { name: "Change rules" }));
    fireEvent.click(view.getByRole("button", { name: "Keep current rules" }));
    expect(view.getByRole("button", { name: "Change rules" })).toBeTruthy();
    expect(sent).toEqual([]);
  });

  it("shows people who can only look the rules and who can confirm them", async () => {
    const view = show(false);
    await view.findByText(/administrators of this organization can confirm/u);
    expect(view.getByText("Suggested rules")).toBeTruthy();
    expect(view.queryByRole("radio")).toBeNull();
    expect(view.queryByRole("checkbox")).toBeNull();
    expect(view.queryByRole("button")).toBeNull();
  });

  it("shows the newer rules when somebody else confirmed first", async () => {
    const view = show();
    fireEvent.click(await view.findByRole("checkbox", { name: ACCEPTANCE }));
    server.write = () => {
      server.versions = [
        {
          choices: { refunds: SEPARATE, lostDisputes: SEPARATE },
          reason: null,
        },
      ];

      return Response.json(
        { code: "stale", error: "The rules changed.", currentVersion: 1 },
        { status: 409 },
      );
    };

    fireEvent.click(await confirmButton(view));
    await view.findByText("The rules changed.");
    fireEvent.click(view.getByRole("button", { name: "Keep current rules" }));
    await view.findByText(/A refund goes on a line of its own/u);
    expect(view.getByRole("button", { name: "Change rules" })).toBeTruthy();
  });

  it("tries again with the same request after an unknown outcome, and with a new one after a refusal", async () => {
    const view = show();
    fireEvent.click(await view.findByRole("checkbox", { name: ACCEPTANCE }));
    server.write = () => Response.json({ error: "No" }, { status: 503 });
    fireEvent.click(await confirmButton(view));
    await view.findByText("We don’t know if the rules were confirmed");
    server.write = () =>
      Response.json(
        { error: "Confirm your identity to continue." },
        { status: 403 },
      );
    fireEvent.click(await confirmButton(view));
    await view.findByText("Confirm your identity to continue.");
    server.write = () => null;
    fireEvent.click(await confirmButton(view));
    await view.findByText("Confirmed");
    const ids = sent.map(({ commandId }) => commandId);
    expect(ids).toHaveLength(3);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[0]);
  });

  it("finds out by itself that an unanswered confirmation was made", async () => {
    const view = show();
    fireEvent.click(await view.findByRole("checkbox", { name: ACCEPTANCE }));
    server.write = () => {
      server.versions = [{ choices: START, reason: null }];

      return Response.json({ error: "No" }, { status: 503 });
    };

    fireEvent.click(await confirmButton(view));
    await view.findByText("Confirmed");
    expect(
      view.queryByText("We don’t know if the rules were confirmed"),
    ).toBeNull();
  });

  it.each<{ whose: string; later: Stored[] }>([
    { whose: "other rules", later: [] },
    {
      whose: "other rules, followed by the ones this person sent",
      later: [{ choices: START, reason: null }],
    },
  ])(
    "says that the rules weren’t confirmed when a colleague confirmed $whose and the answer never came",
    async ({ later }) => {
      const view = show();
      fireEvent.click(await view.findByRole("checkbox", { name: ACCEPTANCE }));
      server.write = () => {
        server.versions = [
          {
            choices: { refunds: SEPARATE, lostDisputes: SEPARATE },
            reason: null,
          },
          ...later,
        ];

        return Response.json({ error: "No" }, { status: 503 });
      };

      fireEvent.click(await confirmButton(view));
      const alert = await view.findByRole("alert");
      expect(alert.textContent).toContain("The rules weren’t confirmed");
      expect(alert.textContent).toContain(
        "The rules changed since you opened this page. Check them again before you confirm.",
      );
      expect(document.activeElement?.textContent).not.toBe(
        "How your books record gifts",
      );
    },
  );

  it("keeps the form open when a colleague replaced the rules for another reason", async () => {
    server.versions = [{ choices: START, reason: null }];
    const view = show();
    fireEvent.click(await view.findByRole("button", { name: "Change rules" }));
    fireEvent.change(view.getByLabelText(/Why are the rules changing/u), {
      target: { value: "Mine" },
    });
    fireEvent.click(view.getByRole("checkbox", { name: ACCEPTANCE }));
    server.write = () => {
      server.versions.push({ choices: START, reason: "Theirs" });

      return Response.json({ error: "No" }, { status: 503 });
    };

    fireEvent.click(await confirmButton(view));
    await view.findByText("The rules weren’t confirmed");
    expect(view.getByText("Why it changed: Theirs")).toBeTruthy();
    expect(view.getByRole("button", { name: "Confirm rules" })).toBeTruthy();
  });

  it("shows the confirmation although the page cannot be read again", async () => {
    const view = show();
    fireEvent.click(await view.findByRole("checkbox", { name: ACCEPTANCE }));
    server.readable = false;
    fireEvent.click(await confirmButton(view));
    await view.findByText("Confirmed");
    expect(view.getByText("These rules may be out of date")).toBeTruthy();
  });

  it("offers to try again when the rules cannot load, and shows no rule meanwhile", async () => {
    server.readable = false;
    const view = show();
    const again = await view.findByRole("button", { name: "Try again" });
    expect(view.queryByText(/contribution income/u)).toBeNull();
    expect(view.queryByRole("button", { name: "Confirm rules" })).toBeNull();
    server.readable = true;
    fireEvent.click(again);
    await confirmButton(view);
  });

  const DATES_IN_ASYM = /under “When something changes later”/u;

  const DATES_UNDECIDED = /date for refunds and disputes isn’t decided/u;

  it("sends people with books in Asym to the rules for dates, and tells the others the date isn't decided", async () => {
    const view = show();
    await confirmButton(view);
    expect(
      view.getByText(/The date for refunds and disputes isn’t decided yet/u),
    ).toBeTruthy();
    expect(view.queryByText(/“When something changes later”/u)).toBeNull();
    cleanup();
    client.clear();
    server.start = { ...START, nativeBooks: NATIVE };
    const native = show();
    await confirmButton(native);
    expect(native.getByText(DATES_IN_ASYM).textContent).toContain(
      "The dates for refunds, disputes, corrected gifts and late gifts follow the rules you confirm under “When something changes later”. Asym records refunds under “Refunds and disputes”. Disputes wait there until you confirm the newest rules. It doesn’t record corrected gifts and late gifts in your books yet.",
    );
    expect(
      native.queryByText(/date for refunds and disputes isn’t decided/u),
    ).toBeNull();
  });

  it("says that disputes go into the books since the sixth rules, and how", async () => {
    server.start = withNative;
    server.versions = [{ choices: withNative, reason: null, rulesVersion: 4 }];
    server.newest = 6;
    const view = show();

    const notice = (await view.findByText("There are newer rules")).closest(
      '[role="note"]',
    );

    expect(notice?.textContent).toMatch(/Disputes now go into your books/u);
    expect(notice?.textContent).not.toMatch(
      /What your payment processor charges/u,
    );
    expect(view.queryByText("Open disputes", { selector: "dt" })).toBeNull();
    expect(view.getByText(DATES_IN_ASYM).textContent).toContain(
      "Disputes wait there until you confirm the newest rules.",
    );
    fireEvent.click(view.getByRole("button", { name: "Change rules" }));
    await view.findByRole("checkbox", { name: ACCEPTANCE });
    expect(
      view.getByText("Open disputes", { selector: "dt" }).nextElementSibling
        ?.textContent,
    ).toMatch(/owed by your payment processor, and income stays as it was/u);
    expect(
      view.getByText(/Asym records refunds and lost disputes this way\./u),
    ).toBeTruthy();
    expect(
      view.queryByText(/What your payment processor charges is a cost/u),
    ).toBeNull();
    expect(view.getByText(DATES_IN_ASYM).textContent).toContain(
      "Asym records refunds and disputes under “Refunds and disputes”. It doesn’t record corrected gifts and late gifts in your books yet.",
    );
  });

  it.each([
    ["were given up after these rules", withNative, START, false],
    ["were prepared after these rules", START, withNative, true],
  ])(
    "says where the date is decided when books in Asym %s",
    async (_when, choices, start, inAsym) => {
      server.versions = [{ choices, reason: null }];
      server.start = start;
      const view = show();
      await view.findByRole("button", { name: "Change rules" });

      const expectDates = () => {
        expect(view.queryAllByText(DATES_IN_ASYM)).toHaveLength(inAsym ? 1 : 0);
        expect(view.queryAllByText(DATES_UNDECIDED)).toHaveLength(
          inAsym ? 0 : 1,
        );
      };

      expectDates();
      fireEvent.click(view.getByRole("button", { name: "Change rules" }));
      await view.findByRole("checkbox", { name: ACCEPTANCE });
      expectDates();
    },
  );

  it("asks nothing about books kept in Asym when the entity has none", async () => {
    const view = show();
    await confirmButton(view);
    expect(view.getAllByRole("radiogroup")).toHaveLength(2);
    expect(view.queryByText("For books kept in Asym")).toBeNull();
  });

  it("asks about books kept in Asym once they are prepared, and stops when they are abandoned", async () => {
    const view = show();
    await confirmButton(view);

    const asksAfter = async (start: PolicyChoices, questions: number) => {
      server.start = start;
      await act(() =>
        client.invalidateQueries({ queryKey: ["admin", "accounting"] }),
      );
      await waitFor(() => {
        expect(view.getAllByRole("radiogroup")).toHaveLength(questions);
      });
    };

    await asksAfter(withNative, 2 + Object.keys(NATIVE).length);
    await asksAfter(START, 2);
  });

  it.each([
    ["prepared", START, withNative, 2 + Object.keys(NATIVE).length],
    ["abandoned", withNative, START, 2],
  ])(
    "comes back with the right questions when somebody else %s the books",
    async (_, from, to, count) => {
      server.start = from;
      const view = show();
      await confirmButton(view);
      server.start = to;
      choose(view, /show refunds/u, "On a line of their own");
      await view.findByText(OTHER_QUESTIONS);
      fireEvent.click(view.getByRole("button", { name: "Try again" }));
      await waitFor(() => {
        expect(view.getAllByRole("radiogroup")).toHaveLength(count);
      });
      expect(view.queryByText(OTHER_QUESTIONS)).toBeNull();
    },
  );

  it("says why the rules for other answers can't be shown, and offers to try again", async () => {
    const view = show();
    await confirmButton(view);
    server.blocked = true;
    choose(view, /show refunds/u, "On a line of their own");
    await view.findByText(/Accounting works with one legal entity for now/u);
    expect(view.queryByText("Loading the rules…")).toBeNull();
    server.blocked = false;
    fireEvent.click(view.getByRole("button", { name: "Try again" }));
    await view.findByText("The rules you’re confirming");
    expect(
      view.queryByText(/Accounting works with one legal entity/u),
    ).toBeNull();
  });

  it.each([
    ["the first rules", 0],
    ["a change of the rules", 1],
  ])(
    "keeps %s as typed while somebody else confirms other rules, and never saves over them",
    async (_, version) => {
      server.start = withNative;
      server.versions = version ? [{ choices: withNative, reason: null }] : [];
      const view = show();

      if (version) {
        fireEvent.click(
          await view.findByRole("button", { name: "Change rules" }),
        );
        fireEvent.change(view.getByLabelText(/Why are the rules changing/u), {
          target: { value: "Mine" },
        });
      }

      await confirmButton(view);
      choose(view, /work in U\.S\. dollars only/u, "Yes, every one of them");
      await view.findByText("The rules you’re confirming");

      const theirs = {
        refunds: SEPARATE,
        lostDisputes: SEPARATE,
        nativeBooks: NATIVE,
      } as const;

      server.start = theirs;
      server.versions.push({ choices: theirs, reason: "Theirs" });
      await act(() =>
        client.invalidateQueries({ queryKey: ["admin", "accounting"] }),
      );
      await view.findByText("Why it changed: Theirs");

      expect(
        within(
          view.getByRole("radiogroup", {
            name: /work in U\.S\. dollars only/u,
          }),
        )
          .getByRole("radio", { name: "Yes, every one of them" })
          .getAttribute("aria-checked"),
      ).toBe("true");

      expect(view.queryAllByDisplayValue("Mine")).toHaveLength(version);

      server.write = () =>
        Response.json(
          { code: "stale", error: "The rules changed.", currentVersion: 2 },
          { status: 409 },
        );
      await accept(view);
      fireEvent.click(await confirmButton(view));
      await view.findByText("The rules changed.");
      expect(sent).toMatchObject([
        {
          expectedVersion: version,
          choices: {
            ...START,
            nativeBooks: { ...NATIVE, operations_in_usd: "confirmed" },
          },
          reason: version ? "Mine" : null,
        },
      ]);
      expect(
        view.getByRole("radiogroup", { name: /work in U\.S\. dollars only/u }),
      ).toBeTruthy();
    },
  );

  it("asks every choice for books kept in Asym, and sends the answers with the digest of what was shown", async () => {
    server.start = withNative;
    const view = show();
    await confirmButton(view);
    expect(view.getAllByRole("radiogroup")).toHaveLength(
      2 + Object.keys(NATIVE).length,
    );
    expect(
      view.getByText(/every posting waits until you confirm it again/u),
    ).toBeTruthy();
    expect(
      view.getByRole("radiogroup", {
        name: /statement of financial position order assets and liabilities/u,
      }),
    ).toBeTruthy();
    choose(view, /work in U\.S\. dollars only/u, "Yes, every one of them");
    choose(view, /unexplained difference/u, "Yes, up to an amount");
    fireEvent.change(
      view.getByLabelText("Largest difference in U.S. dollars"),
      {
        target: { value: "1,250.5" },
      },
    );
    await view.findByText("Yes, up to $1,250.50");
    await accept(view);
    fireEvent.click(await confirmButton(view));
    await view.findByText("Confirmed");

    const choices = {
      ...START,
      nativeBooks: {
        ...NATIVE,
        operations_in_usd: "confirmed",
        year_end_exception: 125_050,
      },
    } as const;

    expect(sent).toMatchObject([{ choices, contentSha256: digestOf(choices) }]);
  });

  it("takes the person to an amount that is missing, and sends nothing", async () => {
    server.start = withNative;
    const view = show();
    await confirmButton(view);
    choose(view, /yearly rate discounts/u, "A yearly rate");
    expect(view.getByText(/Fill in what’s missing/u)).toBeTruthy();
    fireEvent.click(await confirmButton(view));
    fireEvent.click(
      view.getByRole("link", { name: /Discount rate for promises: Enter/u }),
    );
    expect(document.activeElement).toBe(view.getByLabelText("Percent a year"));
    expect(sent).toEqual([]);
  });

  it("takes no tick while an amount is missing, asks only for the amount, and asks for the tick once the rules are shown", async () => {
    server.start = withNative;
    const view = show();
    await confirmButton(view);
    choose(view, /yearly rate discounts/u, "A yearly rate");
    expect(view.getByText(/Fill in what’s missing/u)).toBeTruthy();
    const box = () => view.getByRole("checkbox", { name: ACCEPTANCE });
    expect(box().getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(box());
    fireEvent.click(await confirmButton(view));
    await view.findByRole("link", { name: /Discount rate for promises/u });
    const askedToTick = () => view.queryAllByText(/Tick the box/u);
    expect(askedToTick()).toEqual([]);
    fireEvent.change(view.getByLabelText("Percent a year"), {
      target: { value: "4.25" },
    });
    await view.findByText("The rules you’re confirming");
    expect(box().getAttribute("aria-checked")).toBe("false");
    expect(box().getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(view.getByRole("link", { name: /Tick the box/u }));
    expect(document.activeElement).toBe(box());
    fireEvent.click(box());
    expect(askedToTick()).toEqual([]);
    fireEvent.click(await confirmButton(view));
    await view.findByText("Confirmed");
    expect(sent).toMatchObject([
      { choices: { nativeBooks: { promise_discount_rate: 425 } } },
    ]);
  });

  it("keeps the problem summary mounted while rules load for a typed amount, and hides the tick prompt when loading fails or is blocked", async () => {
    server.start = withNative;
    const view = show();
    await confirmButton(view);
    choose(view, /yearly rate discounts/u, "A yearly rate");
    fireEvent.click(await confirmButton(view));
    const summary = await view.findByRole("alert");
    fireEvent.change(view.getByLabelText("Percent a year"), {
      target: { value: "4.25" },
    });
    expect(view.getByText("Loading the rules…")).toBeTruthy();
    expect(view.getByRole("alert")).toBe(summary);
    expect(view.getByRole("link", { name: /Tick the box/u })).toBeTruthy();
    await view.findByText("The rules you’re confirming");
    expect(view.getByRole("alert")).toBe(summary);

    server.blocked = true;
    choose(view, /show refunds/u, "On a line of their own");
    await view.findByText(/Accounting works with one legal entity for now/u);
    expect(view.queryAllByText(/Tick the box/u)).toEqual([]);

    server.blocked = false;
    server.readable = false;
    choose(view, /disputes you lose/u, "On a line of their own");
    await view.findByRole("button", { name: "Try again" });
    expect(view.queryAllByText(/Tick the box/u)).toEqual([]);
  });

  it("clears the acceptance when an answer about books kept in Asym changes", async () => {
    server.start = withNative;
    const view = show();
    await accept(view);
    choose(view, /borrow from another/u, "No");
    await view.findByRole("button", { name: "Confirm rules" });
    expect(
      view
        .getByRole("checkbox", { name: ACCEPTANCE })
        .getAttribute("aria-checked"),
    ).toBe("false");
  });

  it("asks for the acceptance again when the rules themselves changed after the tick", async () => {
    const view = show();
    await accept(view);
    server.words = "We confirm other words.";
    await act(() =>
      client.invalidateQueries({ queryKey: ["admin", "accounting"] }),
    );

    const box = await view.findByRole("checkbox", { name: server.words });
    expect(box.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(await confirmButton(view));
    expect(sent).toEqual([]);
    fireEvent.click(box);
    fireEvent.click(await confirmButton(view));
    await view.findByText("Confirmed");
    expect(sent).toMatchObject([{ contentSha256: digestOf(START) }]);
  });

  it("says that rules for gifts only need more answers, and then says they were added", async () => {
    server.start = withNative;
    server.versions = [{ choices: START, reason: null }];
    const view = show();
    await view.findByText("More answers are needed");
    fireEvent.click(view.getByRole("button", { name: "Change rules" }));
    expect(
      view.getByText(/now also hold your answers for books kept in Asym/u),
    ).toBeTruthy();
  });

  it("keeps the borrowing rule link on the current answer and then the question while editing", async () => {
    server.start = withNative;
    server.versions = [
      { choices: withNative, reason: null },
      { choices: withNative, reason: "Approved again" },
    ];
    const view = show();
    const edit = await view.findByRole("button", { name: "Change rules" });

    const target = () =>
      view.container.querySelectorAll("#accounting-loan-rule");

    expect(target()).toHaveLength(1);
    expect(target()[0]?.textContent).toContain("Loans between funds");
    fireEvent.click(edit);
    await view.findByRole("radiogroup", { name: /May one fund borrow/u });
    expect(target()).toHaveLength(1);
    expect(target()[0]?.textContent).toContain(
      "May one fund borrow from another?",
    );
  });

  it("shows what each earlier version answered for books kept in Asym", async () => {
    const later = {
      ...START,
      nativeBooks: { ...NATIVE, loans_between_funds: "none_allowed" as const },
    };

    server.start = withNative;
    server.versions = [
      { choices: withNative, reason: null },
      { choices: later, reason: "The board said so" },
    ];
    const view = show();
    const earlier = await view.findByRole("list", { name: "Earlier versions" });
    expect(earlier.textContent).toContain(
      "Yes, when somebody authorizes each loan",
    );
    expect(view.getByText(/haven’t decided yet waits/u)).toBeTruthy();
  });
});
