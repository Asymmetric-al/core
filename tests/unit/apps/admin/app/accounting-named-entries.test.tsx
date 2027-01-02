// @vitest-environment jsdom
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { WAITS } from "../../../../../apps/admin/app/(app)/accounting/book-check-words";
import { Entries } from "../../../../../apps/admin/app/(app)/accounting/entries";
import { EvidenceUploadsAllowed } from "../../../../../apps/admin/app/(app)/accounting/evidence-file";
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
  ListedEntry,
} from "../../../../../packages/api/src/admin/accounting/entries-answer";
import {
  askedNamedEntrySchema,
  namedChoicesSchema,
} from "../../../../../packages/api/src/admin/accounting/named-entries-answer";
import type {
  GiftPart,
  HistoryGift,
  NamedPreview,
} from "../../../../../packages/api/src/admin/accounting/named-entries-answer";
import type { NamedFact } from "../../../../../packages/api/src/admin/accounting/named-facts";
import type { DonorRestrictions } from "../../../../../packages/api/src/admin/accounting/restrictions-answer";
import type {
  DonorTerms,
  DonorTermsSet,
  TermsChoices,
} from "../../../../../packages/api/src/admin/accounting/terms-answer";
import { CHECKED_BOOKS, HELD_BOOKS } from "./accounting-book-check-fixture";
import { ENTITY, KINDS, NO_BOOKS } from "./accounting-chart-fixture";

const TODAY = "2026-06-10";
const WATER = "eeeeeeee-0000-4000-8000-000000000000";
const RELIEF = "eeeeeeee-0000-4000-8000-000000000001";
const BANK = "bbbbbbbb-0000-4000-8000-000000000000";
const SPENT = "bbbbbbbb-0000-4000-8000-000000000001";
const GOODS = "bbbbbbbb-0000-4000-8000-000000000002";
const OWN = "aaaaaaaa-0000-4000-8000-000000000001";
const MADE = "aaaaaaaa-0000-4000-8000-000000000009";
const LINE = "cccccccc-0000-4000-8000-000000000001";
const OTHER_LINE = "cccccccc-0000-4000-8000-000000000002";
const FILE = "dddddddd-0000-4000-8000-000000000001";
const FIRST = "ffffffff-0000-4000-8000-000000000001";
const SECOND = "ffffffff-0000-4000-8000-000000000002";
const LATER = "ffffffff-0000-4000-8000-000000000003";
const SHA = "a".repeat(64);
const WHY = "The donor’s letter says so.";
const PART = "Clean water, gift of May 12, 2026";

const accountOf = (
  accountId: string,
  accountRole: Account["accountRole"],
  number: string,
  name: string,
): Account => ({
  accountId,
  accountRole,
  number,
  name,
  revision: 1,
  retiredAt: null,
  kindIsFixed: false,
  fixedByBankAccount: null,
});

const fundOf = (fundId: string, name: string) => ({
  fundId,
  name,
  restrictionClass: "purpose_restricted" as const,
  isActive: true,
  holdsAddedFees: false,
});

const chart: AccountingChart = {
  ...NO_BOOKS,
  state: "native",
  today: TODAY,
  accounts: [
    accountOf(BANK, "bank", "1000", "Bank account"),
    accountOf(SPENT, "expense", "5000", "Expenses"),
    accountOf(GOODS, "other_asset", "1500", "Goods to give away"),
  ],
  kinds: KINDS,
  funds: [fundOf(WATER, "Clean water"), fundOf(RELIEF, "Relief")],
  policy: { confirmed: true, notDecided: [] },
};

const listed: ListedEntry = {
  entryId: OWN,
  entryDate: "2026-05-12",
  entryKind: "ordinary",
  origin: "source_fact",
  amountCents: 10_000,
  reason: null,
  reference: null,
  correction: null,
  correctsEntryId: null,
  source: {
    event: "gift_posted",
    contributionId: null,
    releaseId: "release",
    releaseSequence: 3,
    giftEntryId: null,
    returnsEntryId: null,
    cost: null,
    payout: null,
    money: null,
    dates: null,
    dispute: null,
  },
  postedAt: "2026-05-13T10:00:00Z",
  postedByName: "Ada Finance",
  correctedByEntryId: null,
  expenses: [],
};

const { correctedByEntryId: _, expenses: __, ...ofTheGift } = listed;

const giftEntry: EntryDetail = {
  ...ofTheGift,
  legalEntityId: ENTITY,
  lines: [],
  funds: [],
  correctedBy: null,
  contentSha256: SHA,
};

const madeEntry = (named: NamedFact): EntryDetail => ({
  ...giftEntry,
  entryId: MADE,
  entryDate: TODAY,
  origin: "by_hand",
  source: null,
  reason: WHY,
  reference: "LETTER-7",
  named,
});

const entries: AccountingEntries = {
  legalEntityId: ENTITY,
  state: "native",
  today: TODAY,
  activityLocation: "where_the_work_was_done",
  rolesByHand: [],
  entries: [listed],
  more: false,
};

const partOf = (extra: Partial<GiftPart> = {}): GiftPart => ({
  act: "condition_met",
  giftLineId: LINE,
  openingLine: null,
  reference: null,
  giftDate: "2026-05-12",
  fundId: WATER,
  fundName: "Clean water",
  standsCents: 6000,
  towardMissionary: false,
  termsKnown: true,
  donorRestriction: "without_donor_restrictions",
  restrictionKey: null,
  ...extra,
});

const NO_WORDS = "no_words_saved";

const shareOf = (
  extra: Partial<HistoryGift["funds"][number]> = {},
): HistoryGift["funds"][number] => ({
  fundId: WATER,
  fundName: "Clean water",
  amountCents: 5000,
  towardMissionary: false,
  termsKey: NO_WORDS,
  termsDecided: true,
  ownMoney: true,
  ...extra,
});

const giftOf = (extra: Partial<HistoryGift> = {}): HistoryGift => ({
  giftId: FIRST,
  date: "2026-05-28",
  amountCents: 6500,
  state: "gift_recorded_outside_asym",
  entryId: null,
  inKind: false,
  funds: [
    shareOf(),
    shareOf({ fundId: RELIEF, fundName: "Relief", amountCents: 1500 }),
  ],
  ...extra,
});

const OWN_MONEY: TermsChoices = {
  donorRestriction: "without_donor_restrictions",
  supportCondition: "unconditional",
  heldAs: "own",
  endsBy: null,
  endsOn: null,
};

const RESTRICTED: TermsChoices = {
  ...OWN_MONEY,
  donorRestriction: "with_donor_restrictions",
  endsBy: "purpose",
};

const decidedAs = (
  choices: TermsChoices,
  fundId = WATER,
  fundName = "Clean water",
): DonorTermsSet => ({
  fundId,
  fundName,
  fundState: "open",
  termsKey: NO_WORDS,
  towardMissionaries: false,
  words: null,
  wordsState: "none_saved",
  wordsKeptBack: false,
  waiting: [],
  decisions: [
    {
      ...choices,
      version: 1,
      reason: "The donor’s letter says so.",
      reasonKeptBack: false,
      decidedAt: "2026-06-10T10:00:00Z",
      decidedByName: "Ada Finance",
    },
  ],
});

type Answer = () => Promise<Response>;

const json =
  (...answer: Parameters<typeof Response.json>): Answer =>
  () =>
    Promise.resolve(Response.json(...answer));

const choicesWith = (
  parts: GiftPart[],
  gifts: HistoryGift[] = [],
  nextGiftId: string | null = null,
  feeFunds = [
    { fundId: ENTITY, name: "General" },
    { fundId: WATER, name: "Clean water" },
  ],
) =>
  json({
    state: "found",
    choices: namedChoicesSchema.parse({
      legalEntityId: ENTITY,
      parts,
      gifts,
      nextGiftId,
      feeFunds,
      feeFundId: ENTITY,
    }),
  });

const termsWith = (...sets: DonorTermsSet[]) =>
  json({
    state: "found",
    terms: {
      legalEntityId: ENTITY,
      waitingSince: null,
      sets,
      otherWaiting: [],
    } satisfies DonorTerms,
  });

const restrictionsWith = (
  restrictions: DonorRestrictions["restrictions"] = [],
) =>
  json({
    state: "found",
    restrictions: {
      legalEntityId: ENTITY,
      state: "native",
      today: TODAY,
      earlierExpense: "can_release",
      dueCount: 0,
      dueCents: 0,
      restrictions,
      more: false,
      beyondEvidenceCount: 0,
      beyondEvidence: [],
      setAsideCount: 0,
      setAside: [],
    } satisfies DonorRestrictions,
  });

const NAMED: NamedFact = {
  act: "condition_met",
  given: null,
  valued: null,
  file: null,
  gifts: [
    {
      giftId: FIRST,
      date: "2026-05-12",
      amountCents: 2500,
      openingLine: null,
      reference: null,
    },
  ],
};

const GIVEN: NamedFact = {
  act: "gift_in_kind",
  given: "Two hundred blankets",
  valued: "Shop price",
  file: { fileId: FILE, contentType: "application/pdf" },
  gifts: [],
};

const previewWith = (
  extra: Omit<Partial<NamedPreview>, "refusals"> & {
    refusals?: Partial<NamedPreview["refusals"][number]>[];
  } = {},
) =>
  json({
    state: "found",
    preview: {
      lines: [],
      funds: [],
      previewSha256: SHA,
      amountCents: 2500,
      standing: [],
      named: NAMED,
      ...extra,
      refusals: (extra.refusals ?? []).map((refusal) => ({
        line: null,
        fundId: null,
        entryId: null,
        amountCents: null,
        part: null,
        giftId: null,
        ...refusal,
      })),
    },
  });

const usual = {
  choices: choicesWith([partOf()]),
  later: choicesWith([]),
  preview: previewWith(),
  post: json({ outcome: "applied", legalEntityId: ENTITY, entryId: MADE }),
  entry: json({ entry: giftEntry }),
  made: json({ entry: madeEntry(NAMED) }),
  entries: json({ state: "found", entries }),
  bookCheck: json({ state: "found", check: CHECKED_BOOKS }),
  uploadStart: json({
    fileId: FILE,
    uploadUrl: "https://storage.test/upload",
  }),
  uploadCheck: json({ fileId: FILE }),
  restrictions: restrictionsWith(),
  terms: termsWith(),
  decide: json({
    outcome: "applied",
    legalEntityId: ENTITY,
    fundId: WATER,
    termsKey: NO_WORDS,
    version: 1,
    decidedAt: "2026-06-10T10:00:00Z",
  }),
};

const answers = { ...usual };

const bodySchema = z.looseObject({
  commandId: z.uuid().optional(),
  act: askedNamedEntrySchema,
});

const sent = vi.fn<(path: string, body: z.infer<typeof bodySchema>) => void>();

const decisionSchema = z.looseObject({ commandId: z.uuid() });

const decided = vi.fn<(body: z.infer<typeof decisionSchema>) => void>();

const NAMED_ROUTE = "/api/admin/accounting/named-entries";

const none = json({ error: "No" }, { status: 503 });

function reading(url: string) {
  if (url.startsWith(NAMED_ROUTE)) {
    return url.includes("afterGiftId") ? answers.later() : answers.choices();
  }

  if (url.endsWith("/accounting/book-check")) {
    return answers.bookCheck();
  }

  if (url.endsWith("/accounting/terms")) {
    return answers.terms();
  }

  if (url.includes("/accounting/restrictions?")) {
    return answers.restrictions();
  }

  if (url.includes("/accounting/entries?")) {
    return answers.entries();
  }

  if (url.includes(`/accounting/entries/${MADE}`)) {
    return answers.made();
  }

  return url.includes("/accounting/entries/") ? answers.entry() : none();
}

function writing(url: string, init: RequestInit) {
  if (url.endsWith("/files")) {
    return answers.uploadStart();
  }

  if (url.endsWith("/files/check")) {
    return answers.uploadCheck();
  }

  if (url.endsWith("/accounting/terms")) {
    decided(decisionSchema.parse(JSON.parse(z.string().parse(init.body))));

    return answers.decide();
  }

  sent(
    url.slice(NAMED_ROUTE.length),
    bodySchema.parse(JSON.parse(z.string().parse(init.body))),
  );

  return url.endsWith("/preview") ? answers.preview() : answers.post();
}

let client: QueryClient;

configure({ asyncUtilTimeout: 10_000 });

beforeEach(() => {
  Object.assign(answers, usual);
  sent.mockReset();
  decided.mockReset();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    if (init?.method === "PUT") {
      return Promise.resolve(new Response());
    }

    return init?.method === "POST" ? writing(url, init) : reading(url);
  });
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
});

const mount = ({
  canManage = true,
  canDecide = true,
  filesCanBeAdded = true,
} = {}) =>
  render(
    <QueryClientProvider client={client}>
      <EvidenceUploadsAllowed value={filesCanBeAdded}>
        <Entries chart={chart} canManage={canManage} canDecide={canDecide} />
      </EvidenceUploadsAllowed>
    </QueryClientProvider>,
  );

type View = ReturnType<typeof mount>;

const click = (view: Pick<View, "getByRole">, name: string | RegExp) =>
  fireEvent.click(view.getByRole("button", { name }));

const type = (view: View, label: string | RegExp, value: string) =>
  fireEvent.change(view.getByLabelText(label), { target: { value } });

async function offeredIn(view: View, label: string | RegExp) {
  await act(async () => {
    fireEvent.click(view.getByLabelText(label));
  });

  return await within(document.body).findAllByRole("option");
}

const choose = (option: HTMLElement) =>
  act(async () => {
    fireEvent.pointerDown(option);
    fireEvent.click(option);
  });

async function pick(view: View, label: string | RegExp, option: string) {
  const found = (await offeredIn(view, label)).find(
    ({ textContent }) => textContent === option,
  );

  if (!found) {
    throw new Error(`Expected ${option} in ${label}`);
  }

  await choose(found);
}

const openGift = async (options = {}) => {
  const view = mount(options);
  await view.findByText(/From a gift in release/u);
  click(view, /^Open the entry of/u);
  await view.findByText("Back to all entries");

  return view;
};

const startsWith = async (name: string, options = {}) => {
  const view = mount(options);
  await view.findByText(/From a gift in release/u);
  click(view, name);
  await view.findByRole("heading", { name });

  return view;
};

const reasoned = (view: View) => {
  type(view, "Reference", "LETTER-7");
  type(view, /^(?:Why|How do you know|What shows)/u, WHY);
};

const decides = async (view: View, restricted: string) => {
  for (const answer of [
    restricted,
    "No, it’s unconditional",
    "Your organization’s own",
    "When you spend it for what the donor asked",
  ]) {
    fireEvent.click(await view.findByRole("radio", { name: answer }));
  }

  type(view, "Why did you decide this?", WHY);
};

const told = {
  entryDate: TODAY,
  entryKind: "ordinary",
  reason: WHY,
  reference: "LETTER-7",
  fileId: null,
};

const ANY_ID: unknown = expect.any(String);

describe("AL-3702: entries that name the gift they are about", () => {
  it("says from the gift’s own entry what waits, takes the amount whose condition was met, and shows what stands afterwards before it posts", async () => {
    answers.preview = previewWith({
      standing: [
        {
          part: 1,
          kind: "conditional_gift_liability",
          fundId: WATER,
          fundName: "Clean water",
          nowCents: 6000,
          afterCents: 3500,
        },
      ],
    });
    const view = await openGift();
    fireEvent.click(
      await view.findByRole("button", { name: "A condition was met" }),
    );
    await view.findByText(/\$60\.00 still waits/u);
    click(view, "Check entry");
    expect(
      view.getAllByText("Enter an amount for at least one part.").length,
    ).toBeGreaterThan(0);
    expect(
      view.getAllByText(ENTRY_REFUSED.evidence_missing).length,
    ).toBeGreaterThan(0);
    expect(sent).not.toHaveBeenCalled();

    type(view, PART, "60.01");
    reasoned(view);
    click(view, "Check entry");
    expect(
      view.getAllByText(ENTRY_REFUSED.more_than_stands).length,
    ).toBeGreaterThan(0);
    expect(sent).not.toHaveBeenCalled();

    type(view, PART, "25");
    click(view, "Check entry");
    await view.findByRole("heading", { name: "Check this entry" });
    expect(sent.mock.calls).toStrictEqual([
      [
        "/preview",
        {
          legalEntityId: ENTITY,
          act: {
            ...told,
            act: "condition_met",
            parts: [
              {
                giftLineId: LINE,
                openingLine: null,
                amountCents: 2500,
                donorRestriction: null,
                restrictionKey: null,
              },
            ],
          },
        },
      ],
    ]);
    expect(
      view.getByText(`${PART}: $60.00 now, $35.00 after this entry`),
    ).toBeTruthy();

    click(view, "Post entry");
    await view.findByText("The entry was posted");
    expect(sent.mock.calls[1]?.[1]).toMatchObject({
      previewSha256: SHA,
      commandId: ANY_ID,
    });
    await view.findByText("A condition was met");
    expect(view.getByText(/\$25\.00/u)).toBeTruthy();
  });

  it("offers on a gift only what it still holds, and nothing to people who can only look", async () => {
    answers.choices = choicesWith([partOf({ act: "agent_money_passed_on" })]);
    const view = await openGift();
    await view.findByRole("button", { name: "This money was passed on" });
    expect(
      view.queryByRole("button", { name: "A condition was met" }),
    ).toBeNull();
    view.unmount();
    client.clear();

    const reader = await openGift({ canManage: false });
    await reader.findByText("Ordinary");
    expect(
      reader.queryByRole("button", { name: "This money was passed on" }),
    ).toBeNull();
  });

  it("says when what waits for a gift couldn’t load, and reads it again", async () => {
    answers.choices = none;
    const view = await openGift();
    await view.findByText("What still waits for this gift couldn’t load.");
    answers.choices = usual.choices;
    click(view, "Try again");
    await expect(
      view.findByRole("button", { name: "A condition was met" }),
    ).resolves.toBeTruthy();
  });

  it("starts nothing while the books wait for a check, and says why", async () => {
    answers.bookCheck = json({ state: "found", check: HELD_BOOKS });
    const view = mount();
    await view.findAllByText(WAITS);

    for (const name of [
      "Record a gift in kind",
      "Record gifts from another system",
    ]) {
      const button = view.getByRole("button", { name });
      expect(button.getAttribute("aria-disabled")).toBe("true");
      fireEvent.click(button);
    }

    expect(view.queryByRole("button", { name: "Check entry" })).toBeNull();
  });

  it("passes money on from the only bank account, for several parts of one gift", async () => {
    answers.choices = choicesWith([
      partOf({ act: "agent_money_passed_on" }),
      partOf({
        act: "agent_money_passed_on",
        giftLineId: OTHER_LINE,
        fundId: RELIEF,
        fundName: null,
        towardMissionary: true,
        standsCents: 4000,
      }),
    ]);
    const view = await openGift();
    fireEvent.click(
      await view.findByRole("button", { name: "This money was passed on" }),
    );
    type(view, PART, "60");
    type(
      view,
      "A missionary’s fund, toward a missionary’s support, gift of May 12, 2026",
      "10.50",
    );
    reasoned(view);
    click(view, "Check entry");
    await view.findByRole("heading", { name: "Check this entry" });
    expect(sent.mock.calls[0]?.[1].act).toMatchObject({
      act: "agent_money_passed_on",
      accountId: BANK,
      parts: [
        { giftLineId: LINE, amountCents: 6000 },
        { giftLineId: OTHER_LINE, amountCents: 1050 },
      ],
    });
  });

  it("asks what the donor said only for an amount that the opening holds by a reference alone", async () => {
    answers.entry = json({
      entry: { ...giftEntry, origin: "opening", source: null },
    });
    answers.choices = choicesWith([
      partOf({
        giftLineId: null,
        openingLine: 4,
        reference: "Card 12",
        giftDate: null,
        termsKnown: false,
        donorRestriction: null,
      }),
    ]);
    const view = await openGift();
    fireEvent.click(
      await view.findByRole("button", { name: "A condition was met" }),
    );
    type(view, "Card 12, Clean water", "60");
    reasoned(view);
    click(view, "Check entry");
    expect(
      view.getAllByText("Say whether donors restricted it.").length,
    ).toBeGreaterThan(0);
    await pick(view, "Did donors restrict it?", "Without donor restrictions");
    click(view, "Check entry");
    await view.findByRole("heading", { name: "Check this entry" });
    expect(sent.mock.calls[0]?.[1].act).toMatchObject({
      parts: [
        {
          giftLineId: null,
          openingLine: 4,
          amountCents: 6000,
          donorRestriction: "without_donor_restrictions",
          restrictionKey: null,
        },
      ],
    });
  });

  it("lets a person pick from the many gifts of an opening instead of showing them all", async () => {
    answers.entry = json({
      entry: { ...giftEntry, origin: "opening", source: null },
    });
    answers.choices = choicesWith(
      Array.from({ length: 30 }, (_unused, index) =>
        partOf({
          giftLineId: null,
          openingLine: index + 1,
          reference: `Card ${index + 1}`,
          giftDate: null,
        }),
      ),
    );
    const view = await openGift();
    fireEvent.click(
      await view.findByRole("button", { name: "A condition was met" }),
    );
    expect(view.queryByLabelText("Card 7, Clean water")).toBeNull();
    await pick(view, "Add a gift", "Card 7, Clean water · $60.00");
    type(view, "Card 7, Clean water", "60");
    await pick(view, "Add another gift", "Card 9, Clean water · $60.00");
    click(view, "Remove Card 9, Clean water");
    expect(view.queryByLabelText("Card 9, Clean water")).toBeNull();
    reasoned(view);
    click(view, "Check entry");
    await view.findByRole("heading", { name: "Check this entry" });
    expect(sent.mock.calls[0]?.[1].act).toMatchObject({
      parts: [{ openingLine: 7, amountCents: 6000 }],
    });
  });

  it("keeps the reference available and offers no upload while files are closed", async () => {
    const view = await startsWith("Record a gift in kind", {
      filesCanBeAdded: false,
    });

    expect(view.queryByLabelText("File (optional)")).toBeNull();
    expect(view.getByText(/Files can’t be added yet/u)).toBeTruthy();
    type(view, "Reference", "LETTER-7");
    click(view, "Check entry");
    expect(view.queryByText(ENTRY_REFUSED.evidence_missing)).toBeNull();
  });

  it("remembers a gift in kind after Cancel and another check", async () => {
    answers.made = json({ entry: madeEntry(GIVEN) });
    const view = await startsWith("Record a gift in kind");

    for (const repeat of [false, true]) {
      if (repeat) {
        fireEvent.click(
          await view.findByRole("button", { name: "Record a gift in kind" }),
        );
      }

      type(view, "What was given?", "Two hundred blankets");
      type(view, "How did you find its value?", "Shop price");
      type(view, "Value", "450");
      await pick(view, "Fund", "Clean water");
      await pick(view, "What is it in your books?", "1500 Goods to give away");
      await pick(view, "Did donors restrict it?", "Without donor restrictions");
      type(view, "Why are you making this entry?", WHY);
      type(view, "Reference", "LETTER-7");
      answers.preview = previewWith({
        named: GIVEN,
        previewSha256: repeat ? "b".repeat(64) : SHA,
      });
      answers.post = repeat
        ? json({
            outcome: "exact_replay",
            legalEntityId: ENTITY,
            entryId: MADE,
          })
        : () => Promise.reject(new TypeError("Failed to fetch"));
      click(view, "Check entry");
      await view.findByRole("heading", { name: "Check this entry" });
      click(view, "Post entry");

      if (!repeat) {
        await view.findByText("The entry isn’t confirmed");
        click(view, "Cancel");
      }
    }

    const ids = () =>
      sent.mock.calls.flatMap(([, body]) =>
        body.commandId ? [body.commandId] : [],
      );

    await vi.waitFor(() => expect(ids()).toHaveLength(2));
    expect(new Set(ids()).size).toBe(1);
    await view.findByText("The entry was already posted");
  });

  it("records a gift in kind with what was given, how its value was found and a file, and asks what an expense was for only of an expense", async () => {
    answers.made = json({ entry: madeEntry(GIVEN) });
    const view = await startsWith("Record a gift in kind");
    expect(view.getByText(/not scanned for viruses/u)).toBeTruthy();
    expect(view.getByText(/Don’t write the names of donors/u)).toBeTruthy();
    click(view, "Check entry");

    for (const problem of [
      ENTRY_REFUSED.given_missing,
      ENTRY_REFUSED.valued_missing,
      "Choose a fund.",
      "Choose an account.",
      "Enter an amount in dollars and cents.",
      "Say whether donors restricted it.",
    ]) {
      expect(view.getAllByText(problem).length, problem).toBeGreaterThan(0);
    }

    type(view, "What was given?", "Two hundred  blankets");
    type(view, "How did you find its value?", "Shop price");
    type(view, "Value", "450");
    await pick(view, "Fund", "Clean water");
    await pick(view, "What is it in your books?", "5000 Expenses");
    await pick(view, "What was it for?", "Program: the ministry work itself");
    await pick(view, "What is it in your books?", "1500 Goods to give away");
    expect(view.queryByLabelText("What was it for?")).toBeNull();
    await pick(view, "Did donors restrict it?", "Without donor restrictions");
    type(view, "Why are you making this entry?", WHY);

    fireEvent.change(view.getByLabelText("File (optional)"), {
      target: {
        files: [new File(["bill"], "bill.pdf", { type: "application/pdf" })],
      },
    });
    await view.findByText("bill.pdf was added.");
    answers.preview = previewWith({ named: GIVEN });
    click(view, "Check entry");
    await view.findByRole("heading", { name: "Check this entry" });
    expect(view.getByText("A file is attached.")).toBeTruthy();
    expect(view.queryByRole("button", { name: "Download file" })).toBeNull();
    expect(sent.mock.calls[0]?.[1].act).toStrictEqual({
      ...told,
      reference: null,
      fileId: FILE,
      act: "gift_in_kind",
      amountCents: 45_000,
      fundId: WATER,
      accountId: GOODS,
      expenseFunction: null,
      activityRegion: null,
      donorRestriction: "without_donor_restrictions",
      restrictionKey: null,
      given: "Two hundred blankets",
      valued: "Shop price",
    });
    click(view, "Post entry");
    await view.findByText("The entry was posted");
    await view.findByText("Two hundred blankets");
    expect(view.getByText("Shop price")).toBeTruthy();
    expect(view.getByRole("button", { name: "Download file" })).toBeTruthy();
    expect(view.getByText(/not scanned for viruses/u)).toBeTruthy();
  });

  it("explains how to record a fee when there is no open Fund without restrictions", async () => {
    answers.choices = choicesWith([], [giftOf()], null, []);
    const view = await startsWith("Record gifts from another system");
    fireEvent.click(await view.findByRole("checkbox", { name: /\$65\.00/u }));
    fireEvent.click(
      view.getByRole("checkbox", { name: "The other system kept a fee" }),
    );
    expect(view.getByText(/open a fund without restrictions/iu)).toBeTruthy();
    click(view, "Check entry");
    expect(sent).not.toHaveBeenCalled();
  });

  it("lists gifts of another system by day and amount, books the chosen ones, and takes what that system kept as an expense", async () => {
    answers.choices = choicesWith(
      [],
      [
        giftOf(),
        giftOf({
          giftId: SECOND,
          date: "2026-06-02",
          amountCents: 2000,
          state: "gift_in_other_currency",
        }),
      ],
      SECOND,
    );
    answers.later = choicesWith(
      [],
      [
        giftOf({
          giftId: LATER,
          date: "2026-06-03",
          amountCents: 2000,
          funds: [shareOf({ amountCents: 2000 })],
        }),
      ],
    );
    const view = await startsWith("Record gifts from another system");
    const first = await view.findByRole("checkbox", { name: /\$65\.00/u });
    expect(view.getByText(ENTRY_REFUSED.gift_in_other_currency)).toBeTruthy();
    expect(view.getAllByRole("checkbox", { name: /\$/u })).toHaveLength(1);

    click(view, "Check entry");
    expect(
      view.getAllByText("Choose at least one gift.").length,
    ).toBeGreaterThan(0);

    fireEvent.click(first);
    click(view, "Show more gifts");
    fireEvent.click(
      await view.findByRole("checkbox", { name: /June 3|Jun 3/u }),
    );
    expect(view.getByText("2 gifts, $85.00 together.")).toBeTruthy();
    expect(
      view.getByText(/some of these gifts are from an earlier month/iu),
    ).toBeTruthy();

    fireEvent.click(
      view.getByRole("checkbox", { name: "The other system kept a fee" }),
    );
    type(view, "Fee", "2.10");
    expect(
      view.getByRole("combobox", { name: "Which fund pays the fee?" })
        .textContent,
    ).toContain("General");
    await pick(view, "Which fund pays the fee?", "Clean water");
    await pick(view, "Account for the fee", "5000 Expenses");
    await pick(
      view,
      "What was it for?",
      "Management: running the organization",
    );
    await pick(
      view,
      "Where was the activity?",
      "United States (the 50 states, D.C., Puerto Rico, the U.S. Virgin Islands, Guam, American Samoa and the Northern Mariana Islands)",
    );
    expect(view.getByText("$82.90 arrives after the fee.")).toBeTruthy();
    expect(view.queryByText(/Did donors restrict|has decided yet/u)).toBeNull();
    reasoned(view);
    click(view, "Check entry");
    await view.findByRole("heading", { name: "Check this entry" });
    expect(sent.mock.calls[0]?.[1].act).toStrictEqual({
      ...told,
      act: "gift_from_history",
      giftIds: [FIRST, LATER],
      accountId: BANK,
      fee: {
        amountCents: 210,
        fundId: WATER,
        accountId: SPENT,
        expenseFunction: "management",
        activityRegion: "united_states",
      },
      expenseFunction: null,
      activityRegion: null,
    });
  });

  it("asks there and then for donor terms that nobody decided, with the form of Donor terms, and keeps what was entered", async () => {
    const undecided = shareOf({ termsDecided: false });
    answers.choices = choicesWith(
      [],
      [
        giftOf({ amountCents: 5000, funds: [undecided] }),
        giftOf({
          giftId: SECOND,
          date: "2026-06-02",
          amountCents: 900,
          funds: [shareOf({ amountCents: 900 })],
        }),
      ],
    );
    const view = await startsWith("Record gifts from another system");
    reasoned(view);
    expect(view.queryByText(/Nobody has decided yet/u)).toBeNull();
    fireEvent.click(await view.findByRole("checkbox", { name: /\$50\.00/u }));
    click(view, "Check entry");
    expect(
      view.getAllByText(
        "Nobody has decided yet how your books treat gifts to Clean water.",
      ).length,
    ).toBeGreaterThan(1);
    expect(sent).not.toHaveBeenCalled();

    const ask = () => click(view, /^Decide now/u);
    ask();
    await view.findByRole("heading", {
      name: "How should your books treat gifts to Clean water?",
    });
    expect(view.queryByRole("button", { name: "Check entry" })).toBeNull();
    click(view, "Cancel");
    expect(view.getByRole("button", { name: "Check entry" })).toBeTruthy();

    ask();
    await decides(view, "Yes, with donor restrictions");
    answers.choices = choicesWith(
      [],
      [giftOf({ amountCents: 5000, funds: [shareOf()] })],
    );
    answers.decide = none;
    click(view, "Save decision");
    await view.findByText("Your decision isn’t confirmed");
    answers.decide = usual.decide;
    click(view, "Save decision");
    await view.findByRole("button", { name: "Check entry" });
    expect(decided.mock.lastCall?.[0]).toMatchObject({
      legalEntityId: ENTITY,
      fundId: WATER,
      termsKey: NO_WORDS,
      expectedVersion: 0,
      ...RESTRICTED,
      reason: WHY,
    });
    expect(decided.mock.calls[0]).toStrictEqual(decided.mock.lastCall);
    expect(view.queryByText(/Nobody has decided yet/u)).toBeNull();

    click(view, "Check entry");
    await view.findByRole("heading", { name: "Check this entry" });
    expect(sent.mock.calls[0]?.[1].act).toMatchObject({
      reason: WHY,
      giftIds: [FIRST],
    });
  });

  it("tells who may decide the donor terms instead of asking someone who may not", async () => {
    answers.choices = choicesWith(
      [],
      [
        giftOf({
          funds: [
            shareOf({
              termsKey: `missionary:${NO_WORDS}`,
              towardMissionary: true,
              termsDecided: false,
            }),
          ],
        }),
      ],
    );

    const view = await startsWith("Record gifts from another system", {
      canDecide: false,
    });

    fireEvent.click(await view.findByRole("checkbox", { name: /\$65\.00/u }));
    expect(
      view.getByText(
        "Nobody has decided yet how your books treat gifts toward missionaries that go into Clean water.",
      ),
    ).toBeTruthy();
    expect(
      view.getByText(
        "Finance staff and administrators of this organization can decide these terms.",
      ),
    ).toBeTruthy();
    expect(view.queryByRole("button", { name: /^Decide now/u })).toBeNull();
    reasoned(view);
    click(view, "Check entry");
    expect(sent).not.toHaveBeenCalled();
  });

  it("records a gift in kind of another system as goods, never as money and never beside money", async () => {
    answers.choices = choicesWith(
      [],
      [
        giftOf(),
        giftOf({
          giftId: SECOND,
          date: "2026-06-02",
          amountCents: 900,
          inKind: true,
          funds: [shareOf({ amountCents: 900 })],
        }),
      ],
    );
    const view = await startsWith("Record gifts from another system");
    const money = await view.findByRole("checkbox", { name: /\$65\.00/u });
    fireEvent.click(money);
    fireEvent.click(
      view.getByRole("checkbox", { name: "The other system kept a fee" }),
    );
    fireEvent.click(view.getByRole("checkbox", { name: /Gift in kind/u }));
    reasoned(view);
    click(view, "Check entry");
    expect(
      view.getAllByText(ENTRY_REFUSED.gift_in_kind_beside_money).length,
    ).toBeGreaterThan(0);
    expect(sent).not.toHaveBeenCalled();

    fireEvent.click(money);
    expect(view.queryByLabelText("Where did the money arrive?")).toBeNull();
    expect(
      view.queryByRole("checkbox", { name: "The other system kept a fee" }),
    ).toBeNull();
    click(view, "Check entry");
    expect(view.getAllByText("Choose an account.").length).toBeGreaterThan(0);
    await pick(view, "What is it in your books?", "5000 Expenses");
    click(view, "Check entry");
    expect(
      view.getAllByText(ENTRY_REFUSED.expense_function_needed).length,
    ).toBeGreaterThan(0);
    await pick(view, "What was it for?", "Program: the ministry work itself");
    await pick(
      view,
      "Where was the activity?",
      "United States (the 50 states, D.C., Puerto Rico, the U.S. Virgin Islands, Guam, American Samoa and the Northern Mariana Islands)",
    );
    click(view, "Check entry");
    await view.findByRole("heading", { name: "Check this entry" });
    expect(sent.mock.calls[0]?.[1].act).toMatchObject({
      act: "gift_from_history",
      giftIds: [SECOND],
      accountId: SPENT,
      fee: null,
      expenseFunction: "program",
      activityRegion: "united_states",
    });
  });

  it("gives a fund its first restriction from the same question, and chooses it", async () => {
    const view = await startsWith("Record a gift in kind");
    await pick(view, "Did donors restrict it?", "With donor restrictions");
    click(view, "Check entry");
    expect(view.queryByText(ENTRY_REFUSED.restriction_not_named)).toBeNull();
    await pick(view, "Fund", "Clean water");
    await view.findByText(/This fund has no donor restriction yet/u);
    expect(
      view.getAllByText(ENTRY_REFUSED.restriction_not_named).length,
    ).toBeGreaterThan(0);
    expect(view.queryByText(/restricted gift earns/u)).toBeNull();

    click(view, /^Decide now/u);
    await decides(view, "Yes, with donor restrictions");
    answers.terms = termsWith(decidedAs(RESTRICTED));
    click(view, "Save decision");

    const which = await view.findByLabelText(
      "Which restriction does it belong to?",
    );

    expect(which.textContent).toContain("Gifts to the fund, no words saved");
    expect(view.queryByText(ENTRY_REFUSED.restriction_not_named)).toBeNull();

    type(view, "What was given?", "Two hundred blankets");
    type(view, "How did you find its value?", "Shop price");
    type(view, "Value", "450");
    await pick(view, "What is it in your books?", "1500 Goods to give away");
    reasoned(view);
    click(view, "Check entry");
    await view.findByRole("heading", { name: "Check this entry" });
    expect(sent.mock.calls[0]?.[1].act).toMatchObject({
      donorRestriction: "with_donor_restrictions",
      restrictionKey: NO_WORDS,
    });
  });

  it("says what is missing when the fund’s terms were already decided as unrestricted", async () => {
    answers.terms = termsWith(decidedAs(OWN_MONEY));
    const view = await startsWith("Record a gift in kind");
    await pick(view, "Fund", "Clean water");
    await pick(view, "Did donors restrict it?", "With donor restrictions");
    await view.findByText(/This fund has no donor restriction to choose/u);
    expect(view.queryByRole("button", { name: /^Decide now/u })).toBeNull();
  });

  it("offers a restriction that was decided but holds nothing yet, and reads the terms again when they couldn’t load", async () => {
    answers.terms = none;
    const view = await startsWith("Record a gift in kind");
    await pick(view, "Fund", "Clean water");
    await pick(view, "Did donors restrict it?", "With donor restrictions");
    await view.findByText("The donor terms of this fund couldn’t load.");
    answers.terms = termsWith(
      decidedAs(RESTRICTED, RELIEF, "Relief"),
      decidedAs(RESTRICTED),
    );
    click(view, "Try again");
    await view.findByLabelText("Which restriction does it belong to?");
    await pick(
      view,
      "Which restriction does it belong to?",
      "Gifts to the fund, no words saved · holds $0.00",
    );
    expect(
      view.getByLabelText("Which restriction does it belong to?").textContent,
    ).toContain("no words saved");
  });

  it("tells gifts of an opening apart by their day and line, and points to no field that isn’t there", async () => {
    answers.entry = json({
      entry: { ...giftEntry, origin: "opening", source: null },
    });
    answers.choices = choicesWith(
      Array.from({ length: 11 }, (_unused, index) =>
        partOf({
          giftLineId: null,
          openingLine: index + 2,
          giftDate: index === 0 ? null : "2025-12-10",
          termsKnown: false,
          donorRestriction: null,
        }),
      ),
    );
    const view = await openGift();
    fireEvent.click(
      await view.findByRole("button", { name: "A condition was met" }),
    );
    const options = await offeredIn(view, "Add a gift");
    const labels = options.map(({ textContent }) => textContent);
    expect(new Set(labels).size).toBe(11);
    expect(labels[0]).toBe(
      "Clean water, line 2 of your opening balances · $60.00",
    );
    expect(labels[1]).toMatch(
      /^Clean water, gift of .*2025.*, line 3 of your opening balances · \$60\.00$/u,
    );
    await Promise.all(options.slice(0, 1).map(choose));
    click(view, "Check entry");
    expect(
      view.getAllByText("Enter an amount in dollars and cents.").length,
    ).toBeGreaterThan(0);

    for (const link of view.getAllByRole("link")) {
      const field = link.getAttribute("href")?.slice(1);

      expect(
        view.container.querySelector(`[id="${field}"]`),
        link.textContent,
      ).not.toBeNull();
    }

    expect(view.queryByText("Say whether donors restricted it.")).toBeNull();
  });

  it("says that no gift of another system waits", async () => {
    answers.choices = choicesWith([]);
    const view = await startsWith("Record gifts from another system");
    await view.findByText(
      "No gift from another system waits for an entry here.",
    );
    expect(view.queryByRole("button", { name: "Check entry" })).toBeNull();
  });

  it("names the part refused when checking an unconfirmed posting again", async () => {
    const view = await openGift();

    const check = async () => {
      fireEvent.click(
        await view.findByRole("button", { name: "A condition was met" }),
      );
      type(view, PART, "25");
      reasoned(view);
      click(view, "Check entry");
    };

    answers.post = () => Promise.reject(new TypeError("Failed to fetch"));
    await check();
    fireEvent.click(await view.findByRole("button", { name: "Post entry" }));
    await view.findByText("The entry isn’t confirmed");
    click(view, "Cancel");
    answers.preview = previewWith({
      previewSha256: null,
      refusals: [{ reason: "more_than_stands", part: 1, amountCents: 1000 }],
    });
    await check();
    await view.findByText("An earlier posting isn’t confirmed");
    expect(
      view.getByText(
        `${PART}: ${ENTRY_REFUSED.more_than_stands} At most $10.00 can be used.`,
      ),
    ).toBeTruthy();
  });

  it("names the part a refusal is about, and opens the entry that stands in the way", async () => {
    answers.preview = previewWith({
      previewSha256: null,
      refusals: [
        { reason: "more_than_stands", part: 1, amountCents: 1000 },
        { reason: "gift_moved_since", entryId: MADE },
      ],
    });
    const view = await openGift();
    fireEvent.click(
      await view.findByRole("button", { name: "A condition was met" }),
    );
    type(view, PART, "25");
    reasoned(view);
    click(view, "Check entry");
    await view.findByText("This can’t be posted yet");
    expect(
      view.getByText(
        `${PART}: ${ENTRY_REFUSED.more_than_stands} At most $10.00 can be used.`,
      ),
    ).toBeTruthy();
    expect(view.queryByRole("button", { name: "Post entry" })).toBeNull();
    click(view, "Open that entry");
    await view.findByText("A condition was met");
  });

  it("offers only a reversal of an entry that names a gift", async () => {
    answers.entry = json({ entry: madeEntry(NAMED) });
    const view = await openGift();
    await view.findByText(/An entry that names a gift can’t be changed/u);
    expect(view.getByRole("button", { name: "Reverse entry" })).toBeTruthy();
    expect(
      view.queryByRole("button", { name: "Post a correction" }),
    ).toBeNull();
  });

  it("lets an undo of such an entry stay, and says how the gift comes back", async () => {
    answers.entry = json({
      entry: {
        ...madeEntry(NAMED),
        correction: "reversal",
        correctsEntryId: MADE,
      },
    });
    const view = await openGift();
    await view.findByText(/To bring it back, record the gift again/u);
    expect(view.queryByRole("button", { name: "Reverse entry" })).toBeNull();
  });

  it("offers on the entry of a gift from another system what still waits there, and not on its undo", async () => {
    const booked = madeEntry({ ...NAMED, act: "gift_from_history" });
    answers.entry = json({ entry: booked });
    answers.choices = choicesWith([partOf({ act: "agent_money_passed_on" })]);
    const view = await openGift();
    await view.findByRole("button", { name: "This money was passed on" });
    view.unmount();
    client.clear();

    answers.entry = json({
      entry: { ...booked, correction: "reversal", correctsEntryId: MADE },
    });
    const undone = await openGift();
    await undone.findByText(/To bring it back, record the gift again/u);
    expect(
      undone.queryByRole("button", { name: "This money was passed on" }),
    ).toBeNull();
  });

  it("offers the file of a posted entry only to people who may open it", async () => {
    answers.entry = json({ entry: madeEntry(GIVEN) });
    const view = await openGift({ canManage: false });
    await view.findByText(/A file is attached/u);
    expect(
      view.getByText(/Finance staff and administrators can open it/u),
    ).toBeTruthy();
    expect(view.queryByRole("button", { name: "Download file" })).toBeNull();
  });
});
