// @vitest-environment jsdom
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { Entries } from "../../../../../apps/admin/app/(app)/accounting/entries";
import { Restrictions } from "../../../../../apps/admin/app/(app)/accounting/restrictions";
import { reviewFate } from "../../../../../apps/admin/app/(app)/accounting/use-restrictions";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import type {
  Account,
  AccountingChart,
} from "../../../../../packages/api/src/admin/accounting/chart-answer";
import { ENTRY_REFUSED } from "../../../../../packages/api/src/admin/accounting/entries-answer";
import type {
  AccountingEntries,
  EntryDetail,
  EntryPreview,
} from "../../../../../packages/api/src/admin/accounting/entries-answer";
import type {
  DonorRestrictions,
  DueRelease,
  EvidenceLine,
  Restriction,
  SetAside,
} from "../../../../../packages/api/src/admin/accounting/restrictions-answer";
import type { DonorTerms } from "../../../../../packages/api/src/admin/accounting/terms-answer";
import { ACCOUNTS, ENTITY, NO_BOOKS } from "./accounting-chart-fixture";

const ROUTE = "/api/admin/accounting/restrictions";
const TODAY = "2026-06-10";
const FUND = "eeeeeeee-0000-4000-8000-000000000000";
const OTHER_FUND = "eeeeeeee-0000-4000-8000-000000000001";
const RENT = "aaaaaaaa-0000-4000-8000-000000000001";
const PIPES = "aaaaaaaa-0000-4000-8000-000000000002";
const PUMP = "aaaaaaaa-0000-4000-8000-000000000003";
const RELEASED = "aaaaaaaa-0000-4000-8000-000000000009";
const SHA = "a".repeat(64);
const WELLS = "b".repeat(64);
const TITLE = "Donor restrictions";
const WHY = "We built what they asked for.";

const chart: AccountingChart = {
  ...NO_BOOKS,
  state: "native",
  today: TODAY,
  accounts: ACCOUNTS,
  funds: [
    {
      fundId: FUND,
      name: "Clean water",
      restrictionClass: "purpose_restricted",
      isActive: true,
    },
    {
      fundId: OTHER_FUND,
      name: "General",
      restrictionClass: "unrestricted",
      isActive: true,
    },
  ],
  policy: { confirmed: true, notDecided: [] },
};

const rent: DueRelease = {
  entryId: RENT,
  ordinal: 1,
  amountCents: 30_050,
  since: "2026-03-05",
  entryDate: "2026-03-05",
  reference: "INV-204",
  accountNumber: "5000",
  accountName: "Expenses",
};

const pipes: DueRelease = {
  ...rent,
  entryId: PIPES,
  ordinal: 2,
  amountCents: 1050,
  entryDate: "2026-04-02",
  since: "2026-04-02",
};

const wells: Restriction = {
  fundId: FUND,
  fundName: "Clean water",
  restrictionKey: WELLS,
  purpose: null,
  version: 1,
  restricted: true,
  endsBy: "purpose",
  endsOn: null,
  heldCents: 100_000,
  lowestCents: 100_000,
  firstOn: "2026-02-01",
  dueCount: 2,
  dueCents: 31_100,
  dueSince: "2026-03-05",
  waitsForRuleCents: 0,
  due: [rent, pipes],
};

const quiet: Restriction = {
  ...wells,
  dueCount: 0,
  dueCents: 0,
  dueSince: null,
  due: [],
};

const setAside: SetAside = {
  finding: "other_source",
  fundId: null,
  fundName: null,
  restrictionKey: null,
  entryId: RENT,
  ordinal: 1,
  entryDate: "2026-03-05",
  evidenceCents: 30_050,
  accountNumber: "5000",
  accountName: "Expenses",
  reason: "A grant paid the rent.",
  reviewedAt: "2026-06-01T10:00:00Z",
  reviewedByName: "Ada Finance",
};

const answerOf = (
  restrictions: Restriction[],
  extra: Partial<DonorRestrictions> = {},
): DonorRestrictions => ({
  legalEntityId: ENTITY,
  state: "native",
  today: TODAY,
  earlierExpense: "not_decided",
  dueCount: restrictions.reduce((sum, { dueCount }) => sum + dueCount, 0),
  dueCents: restrictions.reduce((sum, { dueCents }) => sum + dueCents, 0),
  restrictions,
  more: false,
  beyondEvidenceCount: 0,
  beyondEvidence: [],
  setAsideCount: extra.setAside?.length ?? 0,
  setAside: [],
  ...extra,
});

const terms: DonorTerms = {
  legalEntityId: ENTITY,
  waitingSince: null,
  sets: [
    {
      fundId: FUND,
      fundName: "Clean water",
      fundState: "open",
      termsKey: WELLS,
      towardMissionaries: false,
      words: "Wells in the north",
      wordsState: "shown",
      waiting: [],
      decisions: [],
    },
  ],
  otherWaiting: [],
};

const evidenceLine: EvidenceLine = {
  entryId: RENT,
  ordinal: 1,
  kind: "expense",
  entryDate: "2026-03-05",
  reason: "Rent for the office.",
  reference: null,
  amountCents: 30_050,
  releasedCents: 0,
  remainingCents: 30_050,
  leftTogetherCents: null,
  otherSource: false,
  accountNumber: "5000",
  accountName: "Expenses",
};

const pump: EvidenceLine = {
  ...evidenceLine,
  entryId: PUMP,
  ordinal: 3,
  kind: "asset",
  entryDate: "2026-05-20",
  reason: "A pump.",
  amountCents: 80_000,
  remainingCents: 80_000,
  accountNumber: "1500",
  accountName: "Equipment",
};

const LINES: Pick<EntryPreview, "lines" | "funds"> = {
  lines: [
    {
      ordinal: 1,
      accountNumber: "4900",
      accountName: "Released from restriction",
      fundId: FUND,
      fundName: "Clean water",
      restrictionKey: WELLS,
      towardMissionary: false,
      evidence: { entryId: RENT, entryDate: "2026-03-05", day: null },
      donorRestriction: "with_donor_restrictions",
      expenseFunction: null,
      activityRegion: null,
      debitCents: 30_050,
      creditCents: null,
    },
    {
      ordinal: 2,
      accountNumber: "4900",
      accountName: "Released from restriction",
      fundId: FUND,
      fundName: "Clean water",
      restrictionKey: null,
      towardMissionary: false,
      evidence: { entryId: RENT, entryDate: "2026-03-05", day: null },
      donorRestriction: "without_donor_restrictions",
      expenseFunction: null,
      activityRegion: null,
      debitCents: null,
      creditCents: 30_050,
    },
  ],
  funds: [
    {
      fundId: FUND,
      fundName: "Clean water",
      debitCents: 30_050,
      creditCents: 30_050,
    },
  ],
};

const releaseDetail: EntryDetail = {
  ...LINES,
  legalEntityId: ENTITY,
  entryId: RELEASED,
  entryDate: TODAY,
  entryKind: "ordinary",
  origin: "restriction_release",
  amountCents: 30_050,
  reason: WHY,
  reference: null,
  correction: null,
  correctsEntryId: null,
  source: null,
  correctedBy: null,
  postedAt: "2026-06-10T10:00:00Z",
  postedByName: "Ada Finance",
  contentSha256: SHA,
};

type Answer = () => Promise<Response>;

const json =
  (...answer: Parameters<typeof Response.json>): Answer =>
  () =>
    Promise.resolve(Response.json(...answer));

const found = (
  restrictions: Restriction[] = [wells],
  extra: Partial<DonorRestrictions> = {},
) => json({ state: "found", restrictions: answerOf(restrictions, extra) });

const preview = (refusals: Partial<EntryPreview["refusals"][number]>[] = []) =>
  json({
    state: "found",
    preview: {
      ...LINES,
      previewSha256: SHA,
      amountCents: 30_050,
      refusals: refusals.map((refusal) => ({
        line: null,
        fundId: null,
        entryId: null,
        amountCents: null,
        ...refusal,
      })),
    },
  });

const evidence = (lines: EvidenceLine[] = [evidenceLine], more = false) =>
  json({ state: "found", evidence: { fundId: FUND, lines, more } });

const failed = json({ error: "No" }, { status: 503 });

const lost: Answer = () => Promise.reject(new TypeError("Failed to fetch"));

const usual = {
  list: found(),
  terms: json({ state: "found", terms }),
  evidence: evidence(),
  preview: preview(),
  release: json({
    outcome: "applied",
    legalEntityId: ENTITY,
    entryId: RELEASED,
  }),
  review: json({ outcome: "applied", legalEntityId: ENTITY, sequence: 1 }),
  entry: json({ entry: releaseDetail }),
  entries: json({ state: "found", entries: {} }),
};

const answers = { ...usual };

const sentSchema = z.looseObject({ commandId: z.uuid().optional() });

const sent = vi.fn<(path: string, body: z.infer<typeof sentSchema>) => void>();

const read = vi.fn<(url: string) => void>();

let client: QueryClient;

configure({ asyncUtilTimeout: 10_000 });

const written = (url: string) => {
  if (url.endsWith("/preview")) {
    return answers.preview();
  }

  return url.endsWith("/reviews") ? answers.review() : answers.release();
};

const reading = (url: string) => {
  if (url.startsWith(`${ROUTE}/evidence`)) {
    return answers.evidence();
  }

  if (url.startsWith(ROUTE)) {
    return answers.list();
  }

  if (url.endsWith("/accounting/terms")) {
    return answers.terms();
  }

  if (url.includes("/accounting/entries?")) {
    return answers.entries();
  }

  if (url.includes("/accounting/entries/")) {
    return answers.entry();
  }

  return failed();
};

beforeEach(() => {
  Object.assign(answers, usual);
  sent.mockReset();
  read.mockReset();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      sent(
        url.slice(ROUTE.length),
        sentSchema.parse(JSON.parse(z.string().parse(init.body))),
      );

      return written(url);
    }

    read(url);

    return reading(url);
  });
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
});

const mount = (canManage = true) =>
  render(
    <QueryClientProvider client={client}>
      <Restrictions chart={chart} canManage={canManage} />
    </QueryClientProvider>,
  );

type View = ReturnType<typeof mount>;

const show = async (canManage = true) => {
  const view = mount(canManage);
  await view.findByRole("list", { name: TITLE });
  await waitFor(() => expect(client.isFetching()).toBe(0));

  return view;
};

const click = (view: Pick<View, "getByRole">, name: string | RegExp) =>
  fireEvent.click(view.getByRole("button", { name }));

const type = (view: View, label: string, value: string, place = 0) => {
  const field = view.getAllByLabelText(label)[place];

  if (!field) {
    throw new Error(`Expected ${label}`);
  }

  fireEvent.change(field, { target: { value } });
};

async function pick(field: HTMLElement | undefined, option: string | RegExp) {
  if (!field) {
    throw new Error("Expected a field to choose in");
  }

  await act(async () => {
    fireEvent.click(field);
  });

  const item = await within(document.body).findByRole("option", {
    name: option,
  });

  await act(async () => {
    fireEvent.pointerDown(item);
    fireEvent.click(item);
  });
}

const item = (view: View) => {
  const [first] = view.getAllByRole("listitem");

  if (!first) {
    throw new Error("Expected a restriction");
  }

  return first;
};

const ANY_ID: unknown = expect.any(String);

const RELEASE =
  "Release from Clean water, Gifts to the fund: Wells in the north";

const REASON = "Why can this be released?";

const releasing = async () => {
  const view = await show();
  click(view, RELEASE);
  await view.findByText("What it was spent on");
  type(view, REASON, WHY);

  return view;
};

const checking = async () => {
  const view = await releasing();
  click(view, "Check release");
  await view.findByRole("heading", { name: "Check this release" });

  return view;
};

const bodyTo = (path: string) =>
  sent.mock.calls.filter(([one]) => one === path).map(([, body]) => body);

const asked = {
  entryDate: TODAY,
  entryKind: "ordinary",
  reason: WHY,
  reference: null,
  fundId: FUND,
  restrictionKey: WELLS,
  otherOrder: false,
  evidence: [
    { entryId: RENT, ordinal: 1, placedOn: null, amountCents: 30_050 },
    { entryId: PIPES, ordinal: 2, placedOn: null, amountCents: 1050 },
  ],
};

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

describe("AL-3702: a release from the page", () => {
  it("starts from what Core suggests, checks it, and posts exactly what was checked", async () => {
    const view = await checking();
    expect(bodyTo("/releases/preview")).toEqual([
      { legalEntityId: ENTITY, release: asked },
    ]);
    const table = within(view.getByRole("table"));
    expect(
      table.getAllByText(/Rests on the entry of March 5, 2026/u),
    ).toHaveLength(1);
    const named = "Gifts to the fund: Wells in the north";
    expect(table.getAllByText(new RegExp(named, "u"))).toHaveLength(1);
    expect(bodyTo("/releases")).toEqual([]);
    click(view, "Post release");
    await view.findByText("The release was posted");
    expect(document.activeElement).toBe(
      view.getByRole("heading", { name: TITLE }),
    );
    expect(
      within(await view.findByRole("table")).getAllByText(
        new RegExp(named, "u"),
      ),
    ).toHaveLength(1);
    expect(bodyTo("/releases")).toEqual([
      {
        legalEntityId: ENTITY,
        release: asked,
        previewSha256: SHA,
        commandId: ANY_ID,
      },
    ]);
    await expect(
      view.findByText(/A release can’t be changed/u),
    ).resolves.toBeTruthy();
    expect(
      view.queryByRole("button", { name: "Post a correction" }),
    ).toBeNull();
  });

  it("says that the release was posted when the list can't be read again", async () => {
    const view = await checking();
    answers.list = failed;
    click(view, "Post release");
    await view.findByText("The release was posted");
    click(view, "Back to donor restrictions");
    await expect(
      view.findByText("These restrictions may be old"),
    ).resolves.toBeTruthy();
  });

  it("posts a release once when the answer got lost and it is sent again", async () => {
    const view = await checking();
    answers.release = lost;
    click(view, "Post release");
    await view.findByText("The release isn’t confirmed");
    answers.release = usual.release;
    click(view, "Post release");
    await view.findByText("The release was posted");
    const ids = bodyTo("/releases").map(({ commandId }) => commandId);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(1);
  });

  it("asks for a reason, an amount and an expense before it checks anything", async () => {
    const view = await show();
    click(view, RELEASE);
    await view.findByText("What it was spent on");
    type(view, "Amount to release", "0", 0);
    expect(
      view.getByText(
        /If money for an expense came back, or its cost moved to another fund, enter it as a correction of that expense\./u,
      ),
    ).toBeTruthy();
    click(view, /^Remove April 2, 2026/u);
    click(view, "Check release");

    const links = view
      .getAllByRole("link")
      .map(({ textContent }) => textContent);

    expect(links).toEqual([
      "March 5, 2026 · 5000 Expenses · INV-204: Enter an amount in dollars and cents.",
      expect.stringMatching(/reason|why/iu),
    ]);
    click(view, /^Remove March 5, 2026/u);
    click(view, "Check release");
    expect(
      view.getByRole("link", {
        name: "Add at least one expense that this release rests on.",
      }),
    ).toBeTruthy();
    expect(sent).not.toHaveBeenCalled();
  });

  it("takes an expense that another fund paid", async () => {
    answers.list = found([quiet]);
    const view = await releasing();
    answers.evidence = evidence([
      { ...evidenceLine, entryId: PIPES, ordinal: 4, remainingCents: 20_050 },
      { ...evidenceLine, entryId: PUMP, otherSource: true },
    ]);
    await pick(view.getByLabelText("Fund that paid"), "General");
    await pick(await view.findByLabelText("Add an expense"), /\$200\.50 left/u);
    expect(read).toHaveBeenCalledWith(
      `${ROUTE}/evidence?legalEntityId=${ENTITY}&fundId=${OTHER_FUND}`,
    );
    expect(
      view.getByText("This fund has nothing more that fits."),
    ).toBeTruthy();
    click(view, "Check release");
    await view.findByRole("heading", { name: "Check this release" });
    expect(bodyTo("/releases/preview")).toEqual([
      {
        legalEntityId: ENTITY,
        release: {
          ...asked,
          evidence: [
            { entryId: PIPES, ordinal: 4, placedOn: null, amountCents: 20_050 },
          ],
        },
      },
    ]);
  });

  it("says when the lines of one expense share what is left", async () => {
    answers.list = found([quiet]);
    answers.evidence = evidence([
      { ...evidenceLine, remainingCents: 5000, leftTogetherCents: 5000 },
      {
        ...evidenceLine,
        ordinal: 2,
        remainingCents: 4000,
        leftTogetherCents: 5000,
      },
    ]);
    const view = await releasing();
    await pick(
      await view.findByLabelText("Add an expense"),
      /\$40\.00 left, \$50\.00 with the other lines of this expense/u,
    );
    expect(view.getByDisplayValue("40.00")).toBeTruthy();
  });

  it("asks for the day an asset was placed in service, and offers no expense for it", async () => {
    answers.list = found([{ ...quiet, endsBy: "placed_in_service" }]);
    answers.evidence = evidence([evidenceLine, pump]);
    const view = await releasing();
    await pick(
      await view.findByLabelText("Add a purchase"),
      /^May 20, 2026 · 1500 Equipment/u,
    );
    expect(
      view.getByText("This fund has nothing more that fits."),
    ).toBeTruthy();
    click(view, "Check release");
    expect(
      view.getByRole("link", {
        name: `May 20, 2026 · 1500 Equipment: ${ENTRY_REFUSED.service_day_missing}`,
      }),
    ).toBeTruthy();
    type(view, "Placed in service on", "2026-06-01");
    click(view, "Check release");
    await view.findByRole("heading", { name: "Check this release" });
    expect(bodyTo("/releases/preview")).toMatchObject([
      {
        release: {
          evidence: [
            {
              entryId: PUMP,
              ordinal: 3,
              placedOn: "2026-06-01",
              amountCents: 80_000,
            },
          ],
        },
      },
    ]);
  });

  it("releases all that is left once the last day has passed, without an expense", async () => {
    answers.list = found([
      {
        ...wells,
        endsBy: "date",
        endsOn: "2026-05-31",
        dueCount: 1,
        dueCents: 100_000,
        due: [
          {
            ...rent,
            entryId: null,
            ordinal: null,
            entryDate: null,
            accountNumber: null,
            accountName: null,
            reference: null,
            since: "2026-06-01",
            amountCents: 100_000,
          },
        ],
      },
    ]);
    const view = await show();
    expect(item(view).textContent).toMatch(
      /Its last day has passed\$1,000\.00/u,
    );
    click(view, RELEASE);
    type(view, REASON, WHY);
    click(view, "Check release");
    await view.findByRole("heading", { name: "Check this release" });
    expect(bodyTo("/releases/preview")).toEqual([
      {
        legalEntityId: ENTITY,
        release: {
          ...asked,
          evidence: [{ passedOn: "2026-05-31", amountCents: 100_000 }],
        },
      },
    ]);
  });

  it("asks to confirm another order only when one that ends sooner was refused", async () => {
    answers.preview = preview([{ reason: "other_restriction_ends_first" }]);
    const view = await releasing();
    expect(view.queryByRole("checkbox")).toBeNull();
    click(view, "Check release");
    await view.findByText("This can’t be posted yet");
    expect(view.queryByRole("button", { name: "Post release" })).toBeNull();
    click(view, "Change it");
    answers.preview = preview();
    fireEvent.click(
      view.getByRole("checkbox", { name: /another that fits ends sooner/u }),
    );
    click(view, "Check release");
    await view.findByRole("button", { name: "Post release" });
    expect(bodyTo("/releases/preview").at(-1)).toEqual({
      legalEntityId: ENTITY,
      release: { ...asked, otherOrder: true },
    });
  });

  it("says how much of an expense is left when a release asks for more", async () => {
    answers.preview = preview([
      { reason: "evidence_used_up", line: 1, amountCents: 1050 },
    ]);
    const view = await checking();
    expect(view.getByText(/At most \$10\.50 can be used/u)).toBeTruthy();
  });
});

describe("AL-3702: what isn't released, and why", () => {
  it("sets an expense aside for every restriction when another source paid it", async () => {
    const view = await show();
    click(view, /^Set aside March 5, 2026/u);
    expect(document.activeElement).toBe(
      view.getByRole("heading", { name: TITLE }),
    );
    click(view, "Set aside");
    expect(view.getByRole("link", { name: "Choose an answer." })).toBeTruthy();
    fireEvent.click(
      view.getByRole("radio", { name: /Something else paid this expense/u }),
    );
    type(view, "Why isn’t it released?", "A grant paid the rent.");
    answers.list = found([{ ...wells, due: [pipes], dueCount: 1 }], {
      setAside: [setAside],
    });
    click(view, "Set aside");
    await view.findByText("This was set aside");
    expect(bodyTo("/reviews")).toEqual([
      {
        legalEntityId: ENTITY,
        review: {
          finding: "other_source",
          restriction: null,
          line: { entryId: RENT, ordinal: 1 },
          reason: "A grant paid the rent.",
        },
        commandId: ANY_ID,
      },
    ]);
    expect(view.getByText("Set aside (1)")).toBeTruthy();
    expect(
      view.getByText(/Paid from another source\. Why: A grant paid the rent/u),
    ).toBeTruthy();
  });

  it("sets an expense aside for this restriction only", async () => {
    const view = await show();
    click(view, /^Set aside April 2, 2026/u);
    fireEvent.click(
      view.getByRole("radio", { name: /doesn’t cover this expense/u }),
    );
    type(view, "Why isn’t it released?", "Not a well.");
    click(view, "Set aside");
    await waitFor(() => expect(bodyTo("/reviews")).toHaveLength(1));
    expect(bodyTo("/reviews")).toMatchObject([
      {
        review: {
          finding: "not_released",
          restriction: { fundId: FUND, restrictionKey: WELLS },
          line: { entryId: PIPES, ordinal: 2 },
        },
      },
    ]);
  });

  it("takes back what was set aside", async () => {
    answers.list = found([wells], { setAside: [setAside] });
    const view = await show();
    click(view, /^Take back March 5, 2026/u);
    type(view, "Why can it be released again?", "The grant was withdrawn.");
    answers.list = found([wells]);
    click(view, "Take back");
    await view.findByText("This was taken back");
    expect(bodyTo("/reviews")).toMatchObject([
      {
        review: {
          finding: "open_again",
          restriction: null,
          line: { entryId: RENT, ordinal: 1 },
          reason: "The grant was withdrawn.",
        },
      },
    ]);
    expect(view.queryByText(/^Set aside \(/u)).toBeNull();
  });

  const NOT_LOADED = /couldn’t load the change/u;

  const takingBack = async () => {
    const other = { ...setAside, entryId: PIPES, entryDate: "2026-04-02" };
    answers.list = found([wells], {
      setAside: [setAside, other],
      setAsideCount: 51,
    });
    const view = await show();
    click(view, /^Take back March 5, 2026/u);
    type(view, "Why can it be released again?", "The grant was withdrawn.");
    answers.list = found([wells], { setAside: [other], setAsideCount: 50 });

    return view;
  };

  const settingAside = async () => {
    const theirs = { ...wells, fundName: null };
    answers.list = found([theirs]);
    const view = await show();
    click(view, /^Set aside April 2, 2026/u);
    fireEvent.click(
      view.getByRole("radio", { name: /doesn’t cover this expense/u }),
    );
    type(view, "Why isn’t it released?", "Not a well.");
    answers.list = found([theirs], {
      setAside: [
        {
          ...setAside,
          finding: "not_released",
          fundId: FUND,
          restrictionKey: WELLS,
          entryId: PIPES,
          ordinal: 2,
          reason: null,
        },
      ],
    });

    return view;
  };

  it.each([
    [
      "takes back one of more than the page has read",
      takingBack,
      "Take back",
      "This was taken back",
    ],
    [
      "sets aside in a missionary's fund, where no reason is shown",
      settingAside,
      "Set aside",
      "This was set aside",
    ],
  ])(
    "%s without saying that the page couldn't load it",
    async (_, start, button, title) => {
      const view = await start();
      click(view, button);
      await view.findByText(title);
      await waitFor(() => expect(client.isFetching()).toBe(0));
      expect(view.queryByText(NOT_LOADED)).toBeNull();
    },
  );

  it.each([
    ["taken back", takingBack, "Take back"],
    ["set aside", settingAside, "Set aside"],
  ])(
    "still says that it isn't confirmed when the answer to what was %s got lost",
    async (_, start, button) => {
      const view = await start();
      answers.review = lost;
      click(view, button);
      await expect(
        view.findByText("This isn’t confirmed"),
      ).resolves.toBeTruthy();
    },
  );

  it("keeps the words and says so when the review was refused", async () => {
    const view = await show();
    click(view, /^Set aside April 2, 2026/u);
    fireEvent.click(
      view.getByRole("radio", { name: /doesn’t cover this expense/u }),
    );
    type(view, "Why isn’t it released?", "Not a well.");
    answers.review = json(
      { code: "evidence_unknown", error: ENTRY_REFUSED.evidence_unknown },
      { status: 422, headers: { "x-asym-route-refusal": "1" } },
    );
    click(view, "Set aside");
    await view.findByText("This wasn’t set aside");
    expect(view.getByText(ENTRY_REFUSED.evidence_unknown)).toBeTruthy();
    expect(view.getByDisplayValue("Not a well.")).toBeTruthy();
  });
});

const INTEREST: Account = {
  accountId: "cccccccc-0000-4000-8000-000000000000",
  accountRole: "other_income",
  number: "4200",
  name: "Interest",
  revision: 1,
  retiredAt: null,
  kindIsFixed: false,
  fixedByBankAccount: null,
};

describe("AL-3702: income by hand that belongs to a restriction", () => {
  const NO_LONGER = /School desks · no longer restricts · holds \$1,000\.00/u;

  const writing = async () => {
    const list: AccountingEntries = {
      legalEntityId: ENTITY,
      state: "native",
      today: TODAY,
      activityLocation: "not_decided",
      rolesByHand: [
        { accountRole: "bank", donorRestrictions: ["not_applicable"] },
        {
          accountRole: "other_income",
          donorRestrictions: [
            "with_donor_restrictions",
            "without_donor_restrictions",
          ],
        },
      ],
      entries: [],
      more: false,
    };

    answers.entries = json({ state: "found", entries: list });
    answers.list = found([
      quiet,
      {
        ...quiet,
        restrictionKey: "opening:4",
        purpose: "Old desks",
        restricted: false,
        heldCents: 0,
      },
      {
        ...quiet,
        restrictionKey: "opening:3",
        purpose: "School desks",
        restricted: false,
      },
    ]);

    const view = render(
      <QueryClientProvider client={client}>
        <Entries
          chart={{ ...chart, accounts: [...ACCOUNTS, INTEREST] }}
          canManage
        />
      </QueryClientProvider>,
    );

    await view.findByText("These books have no entries yet.");
    click(view, "New entry");
    const [account] = view.getAllByLabelText("Account");
    const [fund] = view.getAllByLabelText("Fund");

    await pick(account, /^4200 Interest/u);
    await pick(fund, /^Clean water/u);
    await pick(
      view.getByLabelText("Did donors restrict it?"),
      /^With donor restrictions/u,
    );

    const which = await view.findByLabelText(
      "Which restriction does it belong to?",
    );

    return { view, which };
  };

  const optionsOf = async (which: HTMLElement) => {
    await act(async () => {
      fireEvent.click(which);
    });

    const options = await within(document.body).findAllByRole("option");
    const texts = options.map(({ textContent }) => textContent);

    await act(async () => {
      fireEvent.keyDown(document.activeElement ?? which, { key: "Escape" });
    });

    return texts;
  };

  it("asks which restriction it belongs to, and sends it", async () => {
    const { view, which } = await writing();

    type(view, "Credit", "10.50");
    await pick(view.getAllByLabelText("Account")[1], /Bank account/u);
    await pick(view.getAllByLabelText("Fund")[1], /^Clean water/u);
    type(view, "Debit", "10.50", 1);
    type(
      view,
      "Why are you making this entry?",
      "Interest on the wells money.",
    );
    click(view, "Check entry");
    expect(
      view.getAllByRole("link").map(({ textContent }) => textContent),
    ).toEqual([expect.stringContaining(ENTRY_REFUSED.restriction_not_named)]);
    await pick(which, /Wells in the north · holds \$1,000\.00/u);
    click(view, "Check entry");
    await waitFor(() => expect(sent).toHaveBeenCalledOnce());
    expect(sent.mock.calls[0]?.[1]).toMatchObject({
      entry: {
        lines: [
          {
            donorRestriction: "with_donor_restrictions",
            restrictionKey: WELLS,
            creditCents: 1050,
          },
          { donorRestriction: null, restrictionKey: null, debitCents: 1050 },
        ],
      },
    });
  });

  it("offers a restriction that no longer restricts only to take its money out", async () => {
    const { view, which } = await writing();
    await expect(optionsOf(which)).resolves.toEqual([
      expect.stringMatching(/Wells in the north/u),
    ]);
    type(view, "Debit", "10.50");
    await expect(optionsOf(which)).resolves.toEqual([
      expect.stringMatching(/Wells in the north/u),
      expect.stringMatching(NO_LONGER),
    ]);
    await pick(which, NO_LONGER);
    type(view, "Debit", "");
    type(view, "Credit", "10.50");
    click(view, "Check entry");
    expect(
      view.getAllByRole("link").map(({ textContent }) => textContent),
    ).toContain(
      "Line 1: This restriction no longer restricts, so it takes no new money. Enter a debit, or choose another one.",
    );
    expect(sent).not.toHaveBeenCalled();
  });

  it("forgets the chosen restriction when the fund changes", async () => {
    const { view, which } = await writing();
    await pick(which, /Wells in the north/u);
    expect(which.textContent).toContain("Wells in the north");
    await pick(view.getAllByLabelText("Fund")[0], /^General/u);

    const now = await view.findByLabelText(
      "Which restriction does it belong to?",
    );

    expect(now.textContent).toContain("Choose a restriction");
  });
});
