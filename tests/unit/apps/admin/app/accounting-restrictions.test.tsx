// @vitest-environment jsdom
import { act, fireEvent, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { WAITS } from "../../../../../apps/admin/app/(app)/accounting/book-check-words";
import { reviewFate } from "../../../../../apps/admin/app/(app)/accounting/use-restrictions";
import { HELD_BOOKS } from "./accounting-book-check-fixture";
import { ENTITY } from "./accounting-chart-fixture";
import {
  FUND,
  OTHER_FUND,
  LINES,
  PIPES,
  PUMP,
  RELEASE,
  RELEASED,
  RENT,
  ROUTE,
  TITLE,
  TODAY,
  answerOf,
  click,
  createRestrictionsHarness,
  failed,
  found,
  item,
  json,
  quiet,
  releaseDetail,
  setAside,
  terms,
  usual,
  wells,
} from "./accounting-restrictions-harness";
import type { RestrictionsHarness } from "./accounting-restrictions-harness";

let harness: RestrictionsHarness;
let answers: RestrictionsHarness["answers"];
let read: RestrictionsHarness["read"];
let client: RestrictionsHarness["client"];
let mount: RestrictionsHarness["mount"];
let show: RestrictionsHarness["show"];

beforeEach(() => {
  harness = createRestrictionsHarness();
  ({ answers, read, client, mount, show } = harness);
});

afterEach(() => {
  harness.end();
});

describe("AL-3702: what donors restricted, and what is left of it", () => {
  it("shows what each restriction holds, the donor's words, how it ends and what can be released", async () => {
    const view = mount();
    expect(
      view.getByRole("status", { name: "Loading your donor restrictions" }),
    ).toBeTruthy();
    await view.findByText("Wells in the north");
    const text = item(view).textContent;
    expect(text).toContain("Clean water");
    expect(text).toContain("Holds $1,000.00");
    expect(text).toContain("When it’s spent for its purpose");
    expect(text).toContain("Can be released now: $311.00");
    expect(text).toMatch(/March 5, 2026 · 5000 Expenses · INV-204\$300\.50/u);
    expect(text).toMatch(/April 2, 2026 · 5000 Expenses · INV-204\$10\.50/u);
    expect(view.getByText("2 to release")).toBeTruthy();
  });

  it("keeps everything readable and says why a release waits after a restore", async () => {
    answers.bookCheck = json({ state: "found", check: HELD_BOOKS });
    const view = await show();
    const waits = view.getByText(WAITS);
    const button = view.getByRole("button", { name: RELEASE });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.getAttribute("aria-describedby")).toBe(waits.id);
    fireEvent.click(button);
    expect(view.queryByText("What it was spent on")).toBeNull();
    expect(item(view).textContent).toContain("Can be released now: $311.00");
  });

  it("says that nobody decided how a restriction ends, and offers no release", async () => {
    answers.list = found([{ ...quiet, endsBy: null }]);
    const view = await show();
    expect(item(view).textContent).toMatch(
      /Not decided yetTo decide.*Nobody has decided how it ends, so nothing can be released/u,
    );
    expect(view.queryByRole("button", { name: /^Release/u })).toBeNull();
  });

  it("is only sure that nothing is to release once no restriction holds money", async () => {
    answers.list = found([quiet]);
    const view = await show();
    expect(view.getByText("Nothing found to release")).toBeTruthy();
    expect(view.queryByText("Nothing to release")).toBeNull();
    const spent = { ...quiet, heldCents: 0, lowestCents: 0 };
    answers.list = found([spent], { more: true });

    const again = () =>
      act(() =>
        client.invalidateQueries({ queryKey: ["admin", "accounting"] }),
      );

    await again();
    await view.findByText("Show more restrictions");
    expect(view.getByText("Nothing found to release")).toBeTruthy();
    answers.list = found([spent]);
    await again();
    await expect(view.findByText("Nothing to release")).resolves.toBeTruthy();
  });

  it("offers no release from a missionary's fund, says why, and still lets the money be set aside", async () => {
    answers.list = found([{ ...wells, fundName: null }], {
      dueCount: 0,
      dueCents: 0,
    });
    const view = await show();
    expect(view.getByText("Nothing found to release")).toBeTruthy();
    expect(item(view).textContent).toContain("Would qualify: $311.00");
    expect(
      view.getByRole("list", { name: /^Would qualify from/u }),
    ).toBeTruthy();
    expect(view.queryByText(/Can be released now/u)).toBeNull();
    expect(item(view).textContent).toContain(
      "This fund is a missionary’s, and an entry in it can’t be posted by hand yet, so nothing can be released here.",
    );
    expect(view.queryByRole("button", { name: /^Release/u })).toBeNull();
    expect(view.getAllByRole("button", { name: /^Set aside/u })).toHaveLength(
      2,
    );
    answers.list = found([{ ...quiet, fundName: null, endsBy: null }]);
    await act(() =>
      client.invalidateQueries({ queryKey: ["admin", "accounting"] }),
    );
    await waitFor(() =>
      expect(item(view).textContent).toContain("Not decided yet"),
    );
    expect(item(view).textContent).not.toContain("Decide that");
  });

  it("tells two restrictions of one fund apart by name", async () => {
    const key = "c".repeat(64);
    answers.list = found([wells, { ...quiet, restrictionKey: key }], {
      setAside: [
        {
          ...setAside,
          finding: "not_released",
          fundId: FUND,
          fundName: "Clean water",
          restrictionKey: key,
          entryId: null,
          ordinal: null,
          entryDate: null,
        },
      ],
    });
    answers.terms = json({
      state: "found",
      terms: {
        ...terms,
        sets: terms.sets.flatMap((one) => [
          one,
          { ...one, termsKey: key, words: "Schools in the south" },
        ]),
      },
    });
    const view = await show();
    const south = "Clean water, Gifts to the fund: Schools in the south";
    await view.findByRole("listitem", { name: south });
    expect(view.getByRole("button", { name: RELEASE })).toBeTruthy();
    expect(
      view.getByRole("button", { name: `Release from ${south}` }),
    ).toBeTruthy();
    expect(
      view.getByRole("button", { name: `Take back ${south}`, hidden: true }),
    ).toBeTruthy();
  });

  it("tells the gifts that the team placed apart, by day and by their own mark", async () => {
    const placed = (mark: string) => `line:${mark}-0000-4000-8000-000000000000`;

    answers.list = found([
      { ...quiet, restrictionKey: placed("1a2b3c4d") },
      {
        ...quiet,
        restrictionKey: placed("5e6f7a8b"),
        firstOn: "2026-03-04",
      },
      { ...quiet, restrictionKey: `fund:${FUND}:${placed("9c0d1e2f")}` },
      {
        ...quiet,
        fundId: OTHER_FUND,
        fundName: null,
        restrictionKey: `missionary:${placed("0f0e0d0c")}`,
      },
    ]);
    const view = await show();

    for (const name of [
      "Clean water, A gift your team placed (1a2b3c4d), in these books since February 1, 2026",
      "Clean water, A gift your team placed (5e6f7a8b), in these books since March 4, 2026",
      "Clean water, A gift your team placed in Clean water (9c0d1e2f), moved here, in these books since February 1, 2026",
    ]) {
      await expect(view.findByRole("listitem", { name })).resolves.toBeTruthy();
    }

    expect(
      view.getByRole("listitem", {
        name: /A gift toward a missionary that your team placed \(0f0e0d0c\)/u,
      }),
    ).toBeTruthy();
    expect(view.container.textContent).not.toMatch(/no words saved|line:/u);
  });

  it("names the fund that a gift came from, also when that fund has no donor terms", async () => {
    answers.list = found([
      {
        ...quiet,
        restrictionKey: `fund:${OTHER_FUND}:line:9c0d1e2f-0000-4000-8000-000000000000`,
      },
      { ...quiet, restrictionKey: `fund:${OTHER_FUND}:no_words_saved` },
    ]);
    const view = await show();

    for (const name of [
      /^Clean water, A gift your team placed in General \(9c0d1e2f\), moved here/u,
      /^Clean water, Gifts to General, moved here, no words saved/u,
    ]) {
      await expect(view.findByRole("listitem", { name })).resolves.toBeTruthy();
    }

    expect(view.container.textContent).not.toContain(OTHER_FUND.slice(0, 8));
  });

  it("names the opening as the place where an opening's end is missing", async () => {
    answers.list = found([
      {
        ...quiet,
        restrictionKey: "opening:3",
        purpose: "School desks",
        endsBy: null,
      },
    ]);
    const view = await show();
    expect(item(view).textContent).toMatch(
      /From your opening, line 3.*School desks.*Your opening doesn’t say how it ends/u,
    );
  });

  it.each([
    [
      "never",
      { endsBy: "never" as const },
      /Never: it’s kept for good/u,
      false,
    ],
    [
      "on a last day that is today",
      { endsBy: "date" as const, endsOn: TODAY },
      /Nothing can be released before its last day, June 10, 2026, has passed/u,
      false,
    ],
    [
      "on a last day that was yesterday",
      { endsBy: "date" as const, endsOn: "2026-06-09" },
      /When June 9, 2026 has passed/u,
      true,
    ],
    [
      "when something is placed in service",
      { endsBy: "placed_in_service" as const },
      /Asym doesn’t know yet when an asset is placed in service\. Release it here once it is\./u,
      true,
    ],
    [
      "when it is empty",
      { heldCents: 0, lowestCents: 0 },
      /Holds \$0\.00/u,
      false,
    ],
    [
      "under terms that no longer restrict",
      { restricted: false },
      /decided later that these terms don’t restrict/u,
      false,
    ],
  ])(
    "says how a restriction stands that ends %s",
    async (_case, change, words, offered) => {
      answers.list = found([{ ...quiet, ...change }]);
      const view = await show();
      expect(item(view).textContent).toMatch(words);
      expect(view.queryAllByRole("button", { name: RELEASE })).toHaveLength(
        offered ? 1 : 0,
      );
    },
  );

  it("shows how much a restriction is short after a gift was taken back", async () => {
    answers.list = found([
      { ...quiet, heldCents: -20_050, lowestCents: -20_050 },
    ]);
    const view = await show();
    expect(
      within(view.getByRole("alert")).getByText("Short by $200.50"),
    ).toBeTruthy();
    expect(view.getByText(/Reverse a release/u)).toBeTruthy();
    expect(view.queryByRole("button", { name: /^Release/u })).toBeNull();
  });

  it("asks nobody to reverse a release of a missionary's fund, which is refused there", async () => {
    const line = {
      entryId: RENT,
      ordinal: 1,
      entryDate: "2026-03-05",
      fundName: null,
      accountNumber: "5000",
      accountName: "Expenses",
      releasedCents: 30_050,
      excessCents: 1050,
      releaseEntryIds: [RELEASED],
      inMissionaryFund: true,
    };

    answers.list = found(
      [{ ...quiet, fundName: null, heldCents: -20_050, lowestCents: -20_050 }],
      { beyondEvidenceCount: 1, beyondEvidence: [line] },
    );
    const view = await show();
    expect(
      view.getAllByText(
        /This fund is a missionary’s, so this can’t be put right here yet\./u,
      ),
    ).toHaveLength(2);
    expect(view.queryByText(/reverse/iu)).toBeNull();
    answers.list = found([quiet], {
      beyondEvidenceCount: 2,
      beyondEvidence: [
        { ...line, fundName: "General" },
        { ...line, entryId: PIPES, inMissionaryFund: false },
      ],
    });
    await act(() =>
      client.invalidateQueries({ queryKey: ["admin", "accounting"] }),
    );
    await view.findByText(/Open the release under Entries and reverse it/u);
    expect(
      view.getAllByText(/so this can’t be put right here yet/u),
    ).toHaveLength(1);
    expect(
      view.getByText(
        /General\..*A release of it is from a missionary’s fund, so this can’t be put right here yet\./u,
      ),
    ).toBeTruthy();
  });

  it("names a missionary's fund on a posted entry the way the reports do", async () => {
    answers.list = found([quiet], {
      beyondEvidenceCount: 1,
      beyondEvidence: [
        {
          entryId: RENT,
          ordinal: 1,
          entryDate: "2026-03-05",
          fundName: null,
          accountNumber: "5000",
          accountName: "Expenses",
          releasedCents: 30_050,
          excessCents: 1050,
          releaseEntryIds: [RELEASED],
          inMissionaryFund: true,
        },
      ],
    });
    answers.entry = json({
      entry: {
        ...releaseDetail,
        lines: LINES.lines.map((line) => ({ ...line, fundName: null })),
        funds: LINES.funds.map((fund) => ({ ...fund, fundName: null })),
      },
    });
    const view = await show();
    click(view, /^Open release 1/u);
    const table = await view.findByRole("table");
    expect(within(table).getAllByText(/A missionary’s fund/u)).toHaveLength(2);
    expect(within(table).getByText("Total, a missionary’s fund")).toBeTruthy();
    expect(within(table).queryByText(/no fund/iu)).toBeNull();
  });

  it("says that Asym can't yet free money whose terms no longer restrict", async () => {
    answers.list = found([{ ...quiet, restricted: false }]);
    const view = await show();
    expect(item(view).textContent).toContain(
      "Asym can’t move it to money without a restriction yet.",
    );
  });

  it("says why an expense from before the gift isn't offered", async () => {
    answers.list = found([{ ...quiet, waitsForRuleCents: 5025 }]);
    const view = await show();
    expect(
      view.getByText(
        /Up to \$50\.25 more was spent before this money came in\. .*hasn’t decided: “Expenses before the gift”/u,
      ),
    ).toBeTruthy();
  });

  it("names every release that rests on more than is left of an expense, and opens it", async () => {
    answers.list = found([quiet], {
      beyondEvidenceCount: 3,
      beyondEvidence: [
        {
          entryId: RENT,
          ordinal: 1,
          entryDate: "2026-03-05",
          fundName: "General",
          accountNumber: "5000",
          accountName: "Expenses",
          releasedCents: 30_050,
          excessCents: 1050,
          releaseEntryIds: [RELEASED],
          inMissionaryFund: false,
        },
      ],
    });
    const view = await show();
    const alert = within(view.getByRole("alert"));
    expect(
      alert.getByText(
        /Releases of \$300\.50 rest on it, \$10\.50 more than is left of it/u,
      ),
    ).toBeTruthy();
    expect(alert.getByText(/And 2 more/u)).toBeTruthy();
    click(view, /^Open release 1 that rests on the expense of March 5, 2026/u);
    await view.findByRole("table");
    expect(view.getByText(/reverse it under Entries/u)).toBeTruthy();
    expect(view.queryByRole("list", { name: TITLE })).toBeNull();
    click(view, "Back to donor restrictions");
    await view.findByRole("list", { name: TITLE });
  });

  it("says when the books hold none, when they couldn't load, and when they may be old", async () => {
    answers.list = failed;
    const view = mount();
    await view.findByText("Your donor restrictions couldn’t load");
    answers.list = found([]);
    click(view, "Try again");
    await view.findByText("Your books hold no money with donor restrictions.");
    answers.list = failed;
    await act(() =>
      client.invalidateQueries({ queryKey: ["admin", "accounting"] }),
    );
    await expect(
      view.findByText("These restrictions may be old"),
    ).resolves.toBeTruthy();
  });

  it("shows the next restrictions after the ones it has", async () => {
    answers.list = found([wells], { more: true });
    const view = await show();
    answers.list = found([
      { ...quiet, restrictionKey: "no_words_saved", heldCents: 1050 },
    ]);
    click(view, "Show more restrictions");
    await view.findByText("Gifts to the fund, no words saved");
    expect(read).toHaveBeenLastCalledWith(
      `${ROUTE}?legalEntityId=${ENTITY}&skip=1`,
    );
    expect(view.getByText("Wells in the north")).toBeTruthy();
    expect(view.queryByText("Show more restrictions")).toBeNull();
  });

  it("gives people who can only look the balances and nothing to change them with", async () => {
    answers.list = found([wells], { setAside: [setAside] });
    const view = await show(false);
    expect(item(view).textContent).toContain("Can be released now: $311.00");
    expect(
      view.queryByRole("button", { name: /Release|Set aside|Take back/u }),
    ).toBeNull();
    expect(
      view.getByText(/administrators of this organization can release it/u),
    ).toBeTruthy();
  });

  it("says who set something aside, without a reason it can't show", async () => {
    answers.list = found([wells], {
      setAside: [{ ...setAside, reason: null }],
    });
    const view = await show();
    expect(view.getByText("Paid from another source.")).toBeTruthy();
    expect(view.queryByText(/Why:/u)).toBeNull();
    expect(view.getByText(/by Ada Finance/u)).toBeTruthy();
  });

  it("still shows the balances when the donors' words can't be read", async () => {
    answers.terms = failed;
    const view = await show();
    expect(item(view).textContent).toContain("Holds $1,000.00");
    expect(view.queryByRole("blockquote")).toBeNull();
    await view.findByText("The donors’ words couldn’t load.");
    answers.terms = usual.terms;
    click(view, "Try again");
    await view.findByText("Wells in the north");
    expect(view.queryByText("The donors’ words couldn’t load.")).toBeNull();
  });

  it("shows the true number of what was set aside, and the next ones", async () => {
    const older = { ...setAside, entryId: PIPES, entryDate: "2026-04-02" };
    answers.list = found([wells], { setAside: [setAside], setAsideCount: 2 });
    const view = await show();
    expect(view.getByText("Set aside (2)")).toBeTruthy();
    answers.list = found([wells], { setAside: [older], setAsideCount: 2 });
    fireEvent.click(
      view.getByRole("button", { name: "Show more set aside", hidden: true }),
    );
    await view.findByText(/^April 2, 2026 · 5000 Expenses/u, {
      selector: "p",
    });
    expect(read).toHaveBeenCalledWith(
      `${ROUTE}?legalEntityId=${ENTITY}&skip=0&setAsideSkip=1`,
    );
    expect(
      view.getByRole("button", { name: /^Take back March 5/u, hidden: true }),
    ).toBeTruthy();
    expect(view.queryByText("Show more set aside")).toBeNull();
  });

  it("goes on after the second part of what was set aside", async () => {
    const at = (entryDate: string, entryId: string) => ({
      ...setAside,
      entryId,
      entryDate,
    });

    answers.list = found([wells], { setAside: [setAside], setAsideCount: 3 });
    const view = await show();

    for (const [one, title, skip] of [
      [at("2026-04-02", PIPES), /^April 2, 2026/u, 1],
      [at("2026-05-20", PUMP), /^May 20, 2026/u, 2],
    ] as const) {
      answers.list = found([wells], { setAside: [one], setAsideCount: 3 });
      fireEvent.click(
        view.getByRole("button", { name: "Show more set aside", hidden: true }),
      );
      await view.findByText(title, { selector: "p" });
      expect(read).toHaveBeenLastCalledWith(
        `${ROUTE}?legalEntityId=${ENTITY}&skip=0&setAsideSkip=${skip}`,
      );
    }

    expect(
      view.getAllByText(/^(?:March|April|May) \d+, 2026/u, { selector: "p" }),
    ).toHaveLength(3);
    expect(view.queryByText("Show more set aside")).toBeNull();
  });

  it("only knows from the whole list whether something was taken back", () => {
    const review = {
      finding: "open_again" as const,
      restriction: null,
      line: { entryId: RENT, ordinal: 1 },
      reason: "The grant was withdrawn.",
    };

    const whole = answerOf([wells]);

    expect(reviewFate(review, whole)).toBe("stored");
    expect(reviewFate(review, { ...whole, setAsideCount: 51 })).toBe("later");
    expect(
      reviewFate(review, { ...whole, setAside: [setAside], setAsideCount: 1 }),
    ).toBe("unknown");
  });
});
