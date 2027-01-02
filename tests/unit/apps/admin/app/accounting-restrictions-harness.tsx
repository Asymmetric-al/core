import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, vi } from "vitest";
import { z } from "zod";

import { Restrictions } from "../../../../../apps/admin/app/(app)/accounting/restrictions";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import type { AccountingChart } from "../../../../../packages/api/src/admin/accounting/chart-answer";
import type {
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
import { CHECKED_BOOKS } from "./accounting-book-check-fixture";
import { ACCOUNTS, ENTITY, NO_BOOKS } from "./accounting-chart-fixture";

configure({ asyncUtilTimeout: 10_000 });

export const ROUTE = "/api/admin/accounting/restrictions";
export const TODAY = "2026-06-10";
export const FUND = "eeeeeeee-0000-4000-8000-000000000000";
export const OTHER_FUND = "eeeeeeee-0000-4000-8000-000000000001";
export const RENT = "aaaaaaaa-0000-4000-8000-000000000001";
export const PIPES = "aaaaaaaa-0000-4000-8000-000000000002";
export const PUMP = "aaaaaaaa-0000-4000-8000-000000000003";
export const RELEASED = "aaaaaaaa-0000-4000-8000-000000000009";
export const SHA = "a".repeat(64);
export const WELLS = "b".repeat(64);
export const TITLE = "Donor restrictions";
export const WHY = "We built what they asked for.";

export const chart: AccountingChart = {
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
      holdsAddedFees: false,
    },
    {
      fundId: OTHER_FUND,
      name: "General",
      restrictionClass: "unrestricted",
      isActive: true,
      holdsAddedFees: false,
    },
  ],
  policy: { confirmed: true, notDecided: [] },
};

export const rent: DueRelease = {
  entryId: RENT,
  ordinal: 1,
  amountCents: 30_050,
  since: "2026-03-05",
  entryDate: "2026-03-05",
  reference: "INV-204",
  accountNumber: "5000",
  accountName: "Expenses",
};

export const pipes: DueRelease = {
  ...rent,
  entryId: PIPES,
  ordinal: 2,
  amountCents: 1050,
  entryDate: "2026-04-02",
  since: "2026-04-02",
};

export const wells: Restriction = {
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

export const quiet: Restriction = {
  ...wells,
  dueCount: 0,
  dueCents: 0,
  dueSince: null,
  due: [],
};

export const setAside: SetAside = {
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

export const answerOf = (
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

export const terms: DonorTerms = {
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
      wordsKeptBack: false,
      waiting: [],
      decisions: [],
    },
  ],
  otherWaiting: [],
};

export const evidenceLine: EvidenceLine = {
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

export const pump: EvidenceLine = {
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

export const LINES: Pick<EntryPreview, "lines" | "funds"> = {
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

export const releaseDetail: EntryDetail = {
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

export type Answer = () => Promise<Response>;

export const json =
  (...answer: Parameters<typeof Response.json>): Answer =>
  () =>
    Promise.resolve(Response.json(...answer));

export const found = (
  restrictions: Restriction[] = [wells],
  extra: Partial<DonorRestrictions> = {},
) => json({ state: "found", restrictions: answerOf(restrictions, extra) });

export const preview = (
  refusals: Partial<EntryPreview["refusals"][number]>[] = [],
) =>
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

export const evidence = (
  lines: EvidenceLine[] = [evidenceLine],
  more = false,
) => json({ state: "found", evidence: { fundId: FUND, lines, more } });

export const failed = json({ error: "No" }, { status: 503 });

export const lost: Answer = () =>
  Promise.reject(new TypeError("Failed to fetch"));

const sentSchema = z.looseObject({ commandId: z.uuid().optional() });

export type SentBody = z.infer<typeof sentSchema>;

export const ANY_ID: unknown = expect.any(String);

export const RELEASE =
  "Release from Clean water, Gifts to the fund: Wells in the north";

export const REASON = "Why can this be released?";

export const asked = {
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

export const usual = {
  bookCheck: json({ state: "found", check: CHECKED_BOOKS }),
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

export function createRestrictionsHarness() {
  const answers = { ...usual };

  const sent = vi.fn<(path: string, body: SentBody) => void>();

  const read = vi.fn<(url: string) => void>();

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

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

    if (url.endsWith("/accounting/book-check")) {
      return answers.bookCheck();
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

  const mount = (canManage = true) =>
    render(
      <QueryClientProvider client={client}>
        <Restrictions chart={chart} canManage={canManage} />
      </QueryClientProvider>,
    );

  const show = async (canManage = true) => {
    const view = mount(canManage);
    await view.findByRole("list", { name: TITLE });
    await waitFor(() => expect(client.isFetching()).toBe(0));

    return view;
  };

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

  const end = () => {
    cleanup();
    client.clear();
    vi.unstubAllGlobals();
  };

  return {
    answers,
    sent,
    read,
    client,
    mount,
    show,
    releasing,
    checking,
    bodyTo,
    end,
  };
}

export type RestrictionsHarness = ReturnType<typeof createRestrictionsHarness>;

export type View = ReturnType<RestrictionsHarness["mount"]>;

export const click = (view: Pick<View, "getByRole">, name: string | RegExp) =>
  fireEvent.click(view.getByRole("button", { name }));

export const type = (view: View, label: string, value: string, place = 0) => {
  const field = view.getAllByLabelText(label)[place];

  if (!field) {
    throw new Error(`Expected ${label}`);
  }

  fireEvent.change(field, { target: { value } });
};

export async function pick(
  field: HTMLElement | undefined,
  option: string | RegExp,
) {
  if (!field) {
    throw new Error("Expected a field to choose in");
  }

  await act(async () => {
    fireEvent.click(field);
  });

  const chosen = await within(document.body).findByRole("option", {
    name: option,
  });

  await act(async () => {
    fireEvent.pointerDown(chosen);
    fireEvent.click(chosen);
  });
}

export const item = (view: View) => {
  const [first] = view.getAllByRole("listitem");

  if (!first) {
    throw new Error("Expected a restriction");
  }

  return first;
};
