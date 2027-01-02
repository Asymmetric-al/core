// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TryAndCompare } from "../../../../../apps/admin/app/(app)/field-accounts/set-up/try-and-compare";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import {
  ENTITY,
  ana,
  compared,
  matching,
  opening,
  water,
} from "./opening-shadow-fixture";

import type { OpeningShadowAnswer } from "@asym/api/field-accounts/opening-shadow/answer";

import type { Shadow } from "./opening-shadow-fixture";

const NOT_ALLOWED =
  /available|withdraw|all clear|rollback|ready for payroll|reconciled|complete|success|%/iu;

let answer: (after: string | null) => OpeningShadowAnswer | null;
let client: QueryClient;

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal("fetch", async (address: string) => {
    const { searchParams } = new URL(address, "http://admin.test");
    const found = answer(searchParams.get("after"));

    return found
      ? Response.json(found)
      : Response.json({ error: "Service unavailable" }, { status: 503 });
  });
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
});

const show = async (shadow: Shadow, currency = "usd") => {
  answer = () => ({ outcome: "found", opening, shadow });
  render(
    <QueryClientProvider client={client}>
      <TryAndCompare legalEntityId={ENTITY} currency={currency} />
    </QueryClientProvider>,
  );

  const part = within(
    await screen.findByRole("region", { name: "Try and compare" }),
  );

  await part.findByRole("heading", { name: "What was compared" });

  return part;
};

type Part = Awaited<ReturnType<typeof show>>;

const group = (part: Part, name: string) =>
  within(part.getByRole("group", { name }));

const textOf = ({ textContent }: Element) => textContent;

const figuresIn = (list: Part) => {
  const terms = list.getAllByRole("term").map(textOf);
  const values = list.getAllByRole("definition").map(textOf);

  return Object.fromEntries(terms.map((term, at) => [term, values[at]]));
};

const figures = (part: Part, name: string) => figuresIn(group(part, name));

const rows = (part: Part, name: string) =>
  [...part.getByRole("list", { name }).children].map(textOf);

describe("AL-1219: the result of a comparison", () => {
  it("says that the figures match, and that this starts nothing", async () => {
    const part = await show(compared());
    const note = part.getByRole("note", { name: "The figures match" });
    expect(note.textContent).toContain(
      "Asym worked through every posted gift since the first day with the rules that Field Accounts will use.",
    );
    expect(note.textContent).toContain(
      "This starts nothing. Starting Field Accounts is a separate step.",
    );
    expect(part.getAllByRole("note")).toEqual([note]);
    expect(part.queryByRole("alert")).toBeNull();
  });

  it("shows how far the comparison reaches, and from which day", async () => {
    const part = await show(compared());
    const reach = figures(part, "What was compared");
    expect(reach).toMatchObject({
      "First day": "March 1, 2026 (America/Chicago)",
      "Since the first day": "1,000 posted gifts with 1,302 lines",
      "Before the first day": "12 lines. They count for nothing here.",
    });
    expect(reach["Compared at"]).toContain("2026");
    expect(
      group(part, "What was compared").getByText(
        "A gift that isn’t posted yet isn’t in this comparison.",
      ),
    ).toBeTruthy();
  });

  it("adds the totals up in the currency of the accounts", async () => {
    const part = await show(compared());
    expect(figures(part, "Totals in USD")).toEqual({
      "All posted gifts since the first day": "$17,652.60",
      "Counted for field accounts": "$16,501.25",
      "Left out, each with a reason": "$1,151.35",
      "Couldn’t be placed": "$0.00",
    });
    expect(
      group(part, "Totals in USD").getByText(
        "The last three add up to all gifts.",
      ),
    ).toBeTruthy();
  });

  it("shows what the totals leave unexplained, in a currency without cents too", async () => {
    const part = await show(
      compared({
        outcome: "differs",
        causes: ["totals_differ"],
        control: {
          giftsMinor: "1765260",
          countedMinor: "1650125",
          leftOutMinor: "100000",
          failedMinor: "5000",
        },
      }),
      "jpy",
    );

    expect(
      figures(part, "Totals in JPY")["All posted gifts since the first day"],
    ).toBe("¥1,765,260");
    expect(
      group(part, "Totals in JPY").getByText(
        "¥10,135 of all gifts is in none of the three.",
      ),
    ).toBeTruthy();
  });

  it("says what differs, that nothing can start on it, and who can put it right", async () => {
    const part = await show(
      compared({
        outcome: "differs",
        causes: [
          "gift_failed",
          "account_differs",
          "lines_differ",
          "totals_differ",
          "coverage_differs",
        ],
        gifts: { compared: 1000, failed: 22, since: 0 },
      }),
    );

    const note = part.getByRole("note", { name: "The figures differ" });
    expect(
      within(within(note).getByRole("list", { name: "What differs" }))
        .getAllByRole("listitem")
        .map(textOf),
    ).toEqual([
      "22 gifts couldn’t be placed.",
      "Some field accounts have another total than Giving, for no known reason.",
      "Some gift lines have another place or amount than Giving gives them.",
      "What is counted, left out and not placed doesn’t add up to all gifts.",
      "The gifts before and since the first day aren’t all the gifts that Giving has.",
    ]);
    expect(note.textContent).toContain(
      "Field Accounts can’t start on this result, and a difference can’t be accepted here.",
    );
    expect(note.textContent).toContain(
      "Staff who correct gifts can open the ones listed below in Contributions. If a gift looks right there, contact support. Then compare again.",
    );
    expect(note.textContent).toContain(
      "The other differences point to a fault in Asym, not in your records. Contact support and give them the result fingerprint under Versions.",
    );
  });

  it("sends staff to support alone when no gift needs a correction", async () => {
    const part = await show(
      compared({ outcome: "differs", causes: ["lines_differ"] }),
    );

    const note = part.getByRole("note", { name: "The figures differ" });
    expect(note.textContent).toContain(
      "This points to a fault in Asym, not in your records. Contact support and give them the result fingerprint under Versions.",
    );
    expect(note.textContent).not.toContain("Staff who correct gifts");
  });

  it("doesn't call it a fault in Asym when only gifts need a correction", async () => {
    const part = await show(
      compared({
        outcome: "differs",
        causes: ["gift_failed"],
        gifts: { compared: 1000, failed: 1, since: 0 },
      }),
    );

    const note = part.getByRole("note", { name: "The figures differ" });
    expect(note.textContent).toContain("1 gift couldn’t be placed.");
    expect(note.textContent).not.toContain("a fault in Asym");
  });

  it("leads to every gift that couldn't be placed, with the reason", async () => {
    const CONTRIBUTION = "d1111111-1111-4111-8111-111111111111";

    const failedGift = (at: number, code: string) => ({
      giftId: `b${at}111111-1111-4111-8111-111111111111`,
      contributionId: CONTRIBUTION,
      code,
      giftDate: "2026-03-03",
      amountMinor: "5000",
    });

    const part = await show(
      compared({
        outcome: "differs",
        causes: ["gift_failed"],
        gifts: { compared: 1000, failed: 22, since: 0 },
        failed: [
          failedGift(1, "incomplete_fund_correction"),
          failedGift(2, "missing_giving_line"),
          failedGift(3, "inconsistent_field_account_line"),
          failedGift(4, "no_designated_lines"),
          failedGift(5, "assessment_policy_missing"),
          failedGift(6, "assessment_policy_unsupported"),
          { ...failedGift(7, "22003"), contributionId: null },
        ],
      }),
    );

    expect(rows(part, "Gifts that couldn’t be placed")).toEqual([
      "Gift of March 3, 2026$50.00A change of fund was recorded only in part.",
      "Gift of March 3, 2026$50.00Giving lacks a line of this gift.",
      "Gift of March 3, 2026$50.00A line of this gift comes to another amount than Giving has.",
      "Gift of March 3, 2026$50.00This gift names no fund and no worker.",
      "Gift of March 3, 2026$50.00Asym lacks the administrative assessment setting of this legal entity. Contact support.",
      "Gift of March 3, 2026$50.00Asym can’t work out the administrative assessment of this legal entity yet. Contact support.",
      "Gift of March 3, 2026$50.00Asym couldn’t work through this gift (code 22003).It has no page in Contributions. Gift ID: b7111111-1111-4111-8111-111111111111",
    ]);

    const links = part.getAllByRole("link", { name: "Gift of March 3, 2026" });
    expect(links).toHaveLength(6);
    expect(links[0]?.getAttribute("href")).toBe(
      `/contributions/${CONTRIBUTION}`,
    );
    expect(
      part.getByText(
        "Field Accounts would set these gifts apart too. These are the first 7 of 22.",
      ),
    ).toBeTruthy();
  });

  it("puts every field account beside Giving, in words", async () => {
    const part = await show(
      compared({
        outcome: "differs",
        causes: ["account_differs"],
        accountCount: 3,
        accountsDiffering: 2,
        accounts: [
          { ...water, givingMinor: "401075" },
          {
            ...water,
            id: "f3333333-3333-4333-8333-333333333333",
            name: "Clinic",
            openingMinor: "2500",
            givingMinor: "400000",
          },
          ana,
        ],
      }),
    );

    expect(rows(part, "Field accounts")).toEqual([
      "Water projectOpens at $0.00. Gifts since the first day: $4,000.75.Giving has $4,010.75, so $10.00 is missing here.",
      "ClinicOpens at $25.00. Gifts since the first day: $4,000.75.Giving has $4,000.00, so $0.75 is too much here.",
      "Ana and Bo, TiranaOpens at $0.00. Gifts since the first day: $12,500.50.Same as Giving.",
    ]);
    expect(
      part.getByText("3 field accounts. 2 differ from Giving and come first."),
    ).toBeTruthy();
  });

  it("says how much of a difference is in gifts that couldn't be placed", async () => {
    const accountWith = (
      at: number,
      givingMinor: string,
      notPlacedMinor: string,
    ) => ({
      ...water,
      id: `f${at}333333-3333-4333-8333-333333333333`,
      name: `Clinic ${at}`,
      givingMinor,
      notPlacedMinor,
    });

    const part = await show(
      compared({
        outcome: "differs",
        causes: ["gift_failed", "account_differs"],
        gifts: { compared: 1000, failed: 3, since: 0 },
        accountCount: 3,
        accountsDiffering: 3,
        accounts: [
          accountWith(1, "401075", "1000"),
          accountWith(2, "401575", "1000"),
          accountWith(3, "400075", "1000"),
        ],
      }),
    );

    const opens =
      "Opens at $0.00. Gifts since the first day: $4,000.75.Giving has";

    expect(rows(part, "Field accounts")).toEqual([
      `Clinic 1${opens} $4,010.75. The missing $10.00 is in gifts that couldn’t be placed.`,
      `Clinic 2${opens} $4,015.75. $10.00 is in gifts that couldn’t be placed. Without them, $5.00 is missing here.`,
      `Clinic 3${opens} $4,000.75. $10.00 is in gifts that couldn’t be placed. Without them, $10.00 is too much here.`,
    ]);
  });

  it("says in one line that every account agrees", async () => {
    const part = await show(compared());
    expect(
      part.getByText("2 field accounts. All agree with Giving."),
    ).toBeTruthy();
  });

  it("gives every amount left out its reason, and names the funds", async () => {
    const fund = (at: number, name: string) => ({
      id: `a${at}111111-1111-4111-8111-111111111111`,
      name,
      lines: at,
      amountMinor: `${at}00`,
    });

    const reason = (
      code: NonNullable<Shadow["result"]>["leftOut"][number]["reason"],
      funds: ReturnType<typeof fund>[] = [],
      workerFundCount = 0,
      fundCount = funds.length,
    ) => ({
      reason: code,
      lines: 7,
      amountMinor: "70000",
      fundCount,
      workerFundCount,
      funds,
    });

    const part = await show(
      compared({
        leftOut: [
          reason("fee_cover"),
          reason("link_stopped", [fund(2, "Old well")], 1),
          reason("no_account_in_currency", [], 1),
          reason("not_linked", [fund(4, "General"), fund(5, "Building")], 0, 9),
          reason("test_payment"),
          reason("worker_not_linked", [], 1200),
        ],
      }),
    );

    expect(rows(part, "Left out, by reason")).toEqual([
      "For workers without a field account$700.00, 7 linesLink them in Field Accounts if these gifts should count.1,200 funds of workers. Their names can be protected, so they aren’t shown here.",
      "Linked before, but no longer when the gift came$700.00, 7 linesOld well: $2.00, 2 lines1 fund of a worker. Its name can be protected, so it isn’t shown here.",
      "Linked, but without a field account in this currency$700.00, 7 lines1 fund of a worker. Its name can be protected, so it isn’t shown here.",
      "For funds that aren’t linked to a field account$700.00, 7 linesGeneral: $4.00, 4 linesBuilding: $5.00, 5 linesAnd 7 more funds.",
      "Fees that donors covered$700.00, 7 lines",
      "Test payments$700.00, 7 lines",
    ]);
    expect(
      part.getByRole("link", { name: "Field Accounts" }).getAttribute("href"),
    ).toBe("/field-accounts");
  });

  it("says when nothing was left out", async () => {
    const part = await show(compared({ leftOut: [] }));
    expect(part.getByText("Nothing was left out.")).toBeTruthy();
  });

  it.each([
    [
      1,
      "1 gift from before the first day was entered or changed later, by $25.00 in all. It isn’t in this comparison, and Asym won’t count it by itself.",
    ],
    [
      3,
      "3 gifts from before the first day were entered or changed later, by $25.00 in all. They aren’t in this comparison, and Asym won’t count them by itself.",
    ],
  ])("sets apart %i late changes to earlier gifts", async (gifts, words) => {
    const part = await show(compared({ late: { gifts, amountMinor: "2500" } }));
    expect(part.getByText(words)).toBeTruthy();
  });

  it("names the versions that the result rests on", async () => {
    const part = await show(compared({}, { version: 4 }));
    fireEvent.click(part.getByText("Versions"));
    expect(figuresIn(part)).toMatchObject({
      "Prepared opening": "Version 1",
      Comparison: "Version 4",
      "Links of funds and workers": "2",
      Environment: "Live",
      "Counting rules": "b".repeat(64),
      "Result fingerprint": "a".repeat(64),
    });
  });

  it.each(["disposable", "shared", null])(
    "says that a result from another environment proves nothing (%s)",
    async (environment) => {
      const part = await show(
        compared({ pins: { ...matching.pins, environment } }),
      );

      const note = part.getByRole("note", { name: "Not a live result" });
      expect(note.textContent).toContain(
        "This environment isn’t marked as live, so the result proves nothing for the real start.",
      );
    },
  );

  it("keeps the first day of the opening that was compared", async () => {
    const part = await show(
      compared(
        {},
        {
          changes: ["manifest_not_current"],
          opening: {
            version: 1,
            throughDate: "2026-02-01",
            timeZone: "Africa/Nairobi",
          },
        },
      ),
    );

    expect(figures(part, "What was compared")["First day"]).toBe(
      "February 1, 2026 (Africa/Nairobi)",
    );
  });

  it("uses no word that promises money, a start or an end", async () => {
    const part = await show(
      compared({
        outcome: "differs",
        causes: ["gift_failed", "account_differs"],
        gifts: { compared: 1000, failed: 1, since: 3 },
        late: { gifts: 2, amountMinor: "100" },
      }),
    );

    const region = part.getByRole("heading", { name: "Try and compare" });
    expect(region.closest("section")?.textContent).not.toMatch(NOT_ALLOWED);
  });
});

describe("AL-1219: many field accounts", () => {
  const accountAt = (at: number) => ({
    ...ana,
    id: `f${String(at).padStart(7, "0")}-1111-4111-8111-111111111111`,
    name: `Account ${at}`,
  });

  const first = compared({
    accountCount: 3,
    accounts: [accountAt(1), accountAt(2)],
    hasMoreAccounts: true,
  });

  const next = compared({
    accountCount: 3,
    accounts: [accountAt(3)],
    hasMoreAccounts: false,
  });

  const names = (part: Part) =>
    rows(part, "Field accounts").map((row) => row?.split("Opens at")[0]);

  it("shows more when asked, and moves to the first new one", async () => {
    const part = await show(first);
    answer = (after) => ({
      outcome: "found",
      opening,
      shadow: after === accountAt(2).id ? next : first,
    });
    fireEvent.click(part.getByRole("button", { name: "Show more" }));
    await waitFor(() =>
      expect(names(part)).toEqual(["Account 1", "Account 2", "Account 3"]),
    );
    expect(document.activeElement?.textContent).toContain("Account 3");
    expect(part.queryByRole("button", { name: "Show more" })).toBeNull();
  });

  it("says when the next ones couldn't be read, and keeps the first", async () => {
    const part = await show(first);
    answer = () => null;
    fireEvent.click(part.getByRole("button", { name: "Show more" }));
    const problem = await part.findByRole("alert");
    expect(problem.textContent).toContain("The next ones couldn’t load");
    expect(names(part)).toEqual(["Account 1", "Account 2"]);
    expect(part.getByRole("button", { name: "Show more" })).toBeTruthy();
  });

  it("never mixes two results: it reads everything again when a newer one came between", async () => {
    const newer = { resultSha256: "d".repeat(64), accountCount: 3 };
    const part = await show(first);
    answer = (after) => ({
      outcome: "found",
      opening,
      shadow: after
        ? compared({ ...newer, accounts: [accountAt(9)] }, { version: 2 })
        : compared(
            {
              ...newer,
              accounts: [accountAt(7), accountAt(8)],
              hasMoreAccounts: true,
            },
            { version: 2 },
          ),
    });
    fireEvent.click(part.getByRole("button", { name: "Show more" }));
    await waitFor(() =>
      expect(names(part)).toEqual(["Account 7", "Account 8", "Account 9"]),
    );
  });
});
