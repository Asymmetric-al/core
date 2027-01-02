import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { z } from "zod";

import AccountingPage from "../../../../../apps/admin/app/(app)/accounting/page-client";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { ACCOUNTING_AUTHORITIES } from "../../../../../packages/api/src/admin/accounting/answer";
import type {
  DonorTerms,
  DonorTermsSet,
  TermsDecision,
} from "../../../../../packages/api/src/admin/accounting/terms-answer";
import { STARTER } from "./accounting-chart-fixture";
import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";

export const ENTITY = "aaaaaaaa-0000-4000-8000-00000000000a";
export const WATER = "f0000000-0000-4000-8000-000000000001";
export const RELIEF = "f1000000-0000-4000-8000-000000000002";
export const DIGEST = "a".repeat(64);
export const URL = "/api/admin/accounting";
export const TITLE = "Donor terms";
export const REASON = "The words name one use.";

export const doorway = {
  state: "found",
  doorway: {
    view: "ready_for_accounting",
    legalEntity: { id: ENTITY, name: "Quiet Org Inc." },
    setup: {
      status: "started",
      revision: 1,
      startedAt: "2026-12-22T10:00:00Z",
    },
    freshness: { observedAt: "2026-12-22T10:05:00Z", basis: "projection" },
    authorities: ACCOUNTING_AUTHORITIES,
    sources: [{ source: "posted_contributions", status: "ready" }],
  },
};

export const water: DonorTermsSet = {
  fundId: WATER,
  fundName: "Clean water",
  fundState: "open",
  termsKey: DIGEST,
  towardMissionaries: false,
  words: "Clean water\n<b>Wells</b> in the north",
  wordsState: "shown",
  wordsKeptBack: false,
  waiting: [{ currency: "usd", gifts: 4, amount: 120_050 }],
  decisions: [],
};

export const wordless: DonorTermsSet = {
  ...water,
  fundId: RELIEF,
  fundName: "Relief",
  termsKey: "no_words_saved",
  words: null,
  wordsState: "none_saved",
  waiting: [{ currency: "usd", gifts: 1, amount: 2500 }],
};

export const towardMissionaries: DonorTermsSet = {
  ...wordless,
  termsKey: "missionary:no_words_saved",
  towardMissionaries: true,
  waiting: [{ currency: "usd", gifts: 3, amount: 17_500 }],
};

export const keptBack: DonorTermsSet = {
  ...water,
  words: null,
  wordsState: "removed",
  wordsKeptBack: true,
};

export const KEPT_BACK =
  "These words name somebody whose name Asym keeps back, so they aren’t shown here. Decide from what your organization knows about them.";

export const versionOne: TermsDecision = {
  version: 1,
  donorRestriction: "with_donor_restrictions",
  supportCondition: "unconditional",
  heldAs: "own",
  endsBy: null,
  endsOn: null,
  reason: REASON,
  reasonKeptBack: false,
  decidedAt: "2026-12-23T10:00:00Z",
  decidedByName: "Cy Finance",
};

export const REASON_KEPT_BACK = "The reason isn’t shown here.";

export const versionTwo: TermsDecision = {
  ...versionOne,
  version: 2,
  donorRestriction: "without_donor_restrictions",
  reason: "Our accountant read it again.",
};

export const decided: DonorTermsSet = { ...water, decisions: [versionOne] };
const { endsBy: _endsBy, endsOn: _endsOn, ...legacyDecision } = versionOne;
export const beforeEndQuestion = { ...water, decisions: [legacyDecision] };

export const previousDecisions = [
  ["an earlier decision", beforeEndQuestion],
  ["an explicit unknown end", decided],
] as const;

export const decidedOutOfSight: DonorTermsSet = {
  ...water,
  decisions: [
    {
      ...versionOne,
      reason: null,
      reasonKeptBack: true,
      decidedByName: "Ada Finance",
    },
  ],
};

export const ASKING = "Checking whether this decision is yours…";

export const termsOf = (
  sets: DonorTermsSet[],
  extra: Partial<DonorTerms> = {},
): DonorTerms => ({
  legalEntityId: ENTITY,
  waitingSince: null,
  sets,
  otherWaiting: [],
  ...extra,
});

export const PREPARATION = {
  preparation: 1,
  answers: {
    outsideBooks: "none",
    basis: "accrual",
    currency: "usd",
    foreignItems: "none",
    fieldOffices: "none",
    fiscalYearFirstMonth: 1,
    openingDate: "2026-01-01",
    chart: STARTER,
  },
  attestation: "I confirm these answers.",
  acceptance: "We accept these books.",
  contentSha256: DIGEST,
  attestedAt: "2026-12-23T10:00:00Z",
  attestedByName: "Ada Finance",
  waitingFor: ["books_not_usable_yet"],
  path: "from_nothing",
  attested: true,
  decision: null,
};

export const BOOKS = {
  legalEntityId: ENTITY,
  state: "not_managed",
  kind: null,
  effectiveFrom: null,
  today: "2026-12-24",
  earlierActivity: [],
  refusal: null,
  canStart: false,
  attestation: { text: "I confirm these answers.", sha256: DIGEST },
  packageAttestations: {
    none: { text: "These are all its balances.", sha256: DIGEST },
    exist: { text: "The old books are closed.", sha256: DIGEST },
  },
  preparations: [],
};

export type Answer = () => Promise<Response>;

export const json =
  (...answer: Parameters<typeof Response.json>): Answer =>
  () =>
    Promise.resolve(Response.json(...answer));

export const found = (sets: DonorTermsSet[], extra: Partial<DonorTerms> = {}) =>
  json({ state: "found", terms: termsOf(sets, extra) });

export const lost: Answer = () =>
  Promise.reject(new TypeError("Failed to fetch"));

export const saved = (
  version: number,
  { fundId, termsKey }: Pick<DonorTermsSet, "fundId" | "termsKey"> = water,
  outcome: "applied" | "exact_replay" = "applied",
) =>
  json({
    outcome,
    legalEntityId: ENTITY,
    fundId,
    termsKey,
    version,
    decidedAt: "2026-12-24T10:00:00Z",
  });

export const refused = (code: string, error: string, status: number) =>
  json({ code, error }, { status, headers: { "x-asym-route-refusal": "1" } });

export const inTurn = (...each: Answer[]): Answer => {
  const left = each.values();

  return () => (left.next().value ?? lost)();
};

interface Answers {
  capabilities: string[];
  terms: Answer;
  write: Answer;
  books: Answer;
}

export const usual: Answers = {
  capabilities: ["accounting.view", "accounting.confirm_policy"],
  terms: found([water, wordless]),
  write: saved(1),
  books: json({ state: "blocked", reason: "setup_not_started" }),
};

export const answers = { ...usual };

export const sentSchema = z.looseObject({ commandId: z.uuid() });

export const sent = vi.fn<(body: z.infer<typeof sentSchema>) => void>();

export const client = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});

configure({ asyncUtilTimeout: 10_000 });

export function resetTermsEachTest() {
  beforeEach(() => {
    Object.assign(answers, usual);
    sent.mockReset();
    vi.stubGlobal("matchMedia", (media: string) => ({
      media,
      matches: false,
      addEventListener: vi.fn<() => void>(),
      removeEventListener: vi.fn<() => void>(),
    }));
  });

  afterEach(() => {
    cleanup();
    client.clear();
    vi.unstubAllGlobals();
  });
}

export function show() {
  const user = { id: "staff", email: "staff@example.test" };
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url === "/api/auth/session") {
      return Response.json({ user });
    }

    if (init?.method === "POST") {
      sent(sentSchema.parse(JSON.parse(z.string().parse(init.body))));

      return await answers.write();
    }

    if (url === `${URL}/books`) {
      return await answers.books();
    }

    if (url === `${URL}/terms/placed`) {
      return Response.json({
        state: "found",
        found: {
          legalEntityId: ENTITY,
          waitingSince: null,
          funds: [],
          more: false,
          lines: [],
        },
      });
    }

    if (url === `${URL}/terms`) {
      return await answers.terms();
    }

    return url === URL
      ? Response.json(doorway)
      : Response.json({ state: "blocked", reason: "setup_not_started" });
  });

  return render(
    <QueryClientProvider client={client}>
      <MCProvider
        initialState={createMCBootstrapState({
          userId: user.id,
          tenantId: "11111111-1111-4111-8111-111111111111",
          email: user.email,
          role: "finance",
          capabilities: answers.capabilities,
        })}
      >
        <AccountingPage />
      </MCProvider>
    </QueryClientProvider>,
  );
}

export async function section() {
  const region = await show().findByRole("region", { name: TITLE });

  await waitFor(() => {
    expect(region.getAttribute("aria-busy")).toBe("false");
  });

  return within(region);
}

export type Section = Awaited<ReturnType<typeof section>>;

export const click = (view: Section, name: string) =>
  fireEvent.click(view.getByRole("button", { name }));

export const pick = (view: Pick<Section, "getByRole">, name: string) =>
  fireEvent.click(view.getByRole("radio", { name }));

export function openFirst(view: Section, name = /^Decide for /u) {
  const [button] = view.getAllByRole("button", { name });

  if (!button) {
    throw new Error(`Expected a button ${name.source}`);
  }

  fireEvent.click(button);
}

export function answerAll(
  view: Pick<Section, "getByRole">,
  restriction = "Yes, with donor restrictions",
) {
  pick(view, restriction);

  if (restriction.startsWith("Yes")) {
    pick(view, "We don’t know yet");
  }

  pick(view, "No, it’s unconditional");
  pick(view, "Your organization’s own");
  fireEvent.change(view.getByRole("textbox"), {
    target: { value: `  ${REASON} ` },
  });
}

export async function deciding() {
  const view = await section();
  openFirst(view);
  answerAll(view);

  return view;
}

export const save = (view: Section) => click(view, "Save decision");

export const focused = (text: string) =>
  waitFor(() => {
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.textContent).toContain(text);
  });

export const reread = () =>
  act(() => client.invalidateQueries({ queryKey: ["admin", "accounting"] }));

export const list = (view: Section, name: string) =>
  within(view.getByRole("list", { name }));

export const TOWARD = "Relief: gifts toward missionaries";

export async function twoCards() {
  answers.terms = found([wordless, towardMissionaries]);
  const view = await section();

  const cardOf = (name: string) => {
    const card = view.getByRole("heading", { level: 4, name }).closest("li");

    if (!card) {
      throw new Error(`Expected the card of ${name}`);
    }

    return within(card);
  };

  return { view, cardOf };
}
