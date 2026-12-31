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

import AccountingPage from "../../../../../apps/admin/app/(app)/accounting/page-client";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { ACCOUNTING_AUTHORITIES } from "../../../../../packages/api/src/admin/accounting/answer";
import {
  TERMS_CHANGED,
  TERMS_REFUSED,
} from "../../../../../packages/api/src/admin/accounting/terms-answer";
import type {
  DonorTerms,
  DonorTermsSet,
  TermsDecision,
} from "../../../../../packages/api/src/admin/accounting/terms-answer";

import { STARTER } from "./accounting-chart-fixture";

import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";

const ENTITY = "aaaaaaaa-0000-4000-8000-00000000000a";
const WATER = "f0000000-0000-4000-8000-000000000001";
const RELIEF = "f1000000-0000-4000-8000-000000000002";
const DIGEST = "a".repeat(64);
const URL = "/api/admin/accounting";
const TITLE = "Donor terms";
const REASON = "The words name one use.";

const doorway = {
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

const water: DonorTermsSet = {
  fundId: WATER,
  fundName: "Clean water",
  fundState: "open",
  termsKey: DIGEST,
  towardMissionaries: false,
  words: "Clean water\n<b>Wells</b> in the north",
  wordsState: "shown",
  waiting: [{ currency: "usd", gifts: 4, amount: 120_050 }],
  decisions: [],
};

const wordless: DonorTermsSet = {
  ...water,
  fundId: RELIEF,
  fundName: "Relief",
  termsKey: "no_words_saved",
  words: null,
  wordsState: "none_saved",
  waiting: [{ currency: "usd", gifts: 1, amount: 2500 }],
};

const towardMissionaries: DonorTermsSet = {
  ...wordless,
  termsKey: "missionary:no_words_saved",
  towardMissionaries: true,
  waiting: [{ currency: "usd", gifts: 3, amount: 17_500 }],
};

const versionOne: TermsDecision = {
  version: 1,
  donorRestriction: "with_donor_restrictions",
  supportCondition: "unconditional",
  heldAs: "own",
  endsBy: null,
  endsOn: null,
  reason: REASON,
  decidedAt: "2026-12-23T10:00:00Z",
  decidedByName: "Cy Finance",
};

const versionTwo: TermsDecision = {
  ...versionOne,
  version: 2,
  donorRestriction: "without_donor_restrictions",
  reason: "Our accountant read it again.",
};

const decided: DonorTermsSet = { ...water, decisions: [versionOne] };
const { endsBy: _endsBy, endsOn: _endsOn, ...legacyDecision } = versionOne;
const beforeEndQuestion = { ...water, decisions: [legacyDecision] };

const previousDecisions = [
  ["an earlier decision", beforeEndQuestion],
  ["an explicit unknown end", decided],
] as const;

const termsOf = (
  sets: DonorTermsSet[],
  extra: Partial<DonorTerms> = {},
): DonorTerms => ({
  legalEntityId: ENTITY,
  waitingSince: null,
  sets,
  otherWaiting: [],
  ...extra,
});

const PREPARATION = {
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

const BOOKS = {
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

type Answer = () => Promise<Response>;

const json =
  (...answer: Parameters<typeof Response.json>): Answer =>
  () =>
    Promise.resolve(Response.json(...answer));

const found = (sets: DonorTermsSet[], extra: Partial<DonorTerms> = {}) =>
  json({ state: "found", terms: termsOf(sets, extra) });

const lost: Answer = () => Promise.reject(new TypeError("Failed to fetch"));

const saved = (
  version: number,
  { fundId, termsKey }: Pick<DonorTermsSet, "fundId" | "termsKey"> = water,
) =>
  json({
    outcome: "applied",
    legalEntityId: ENTITY,
    fundId,
    termsKey,
    version,
    decidedAt: "2026-12-24T10:00:00Z",
  });

const refused = (code: string, error: string, status: number) =>
  json({ code, error }, { status, headers: { "x-asym-route-refusal": "1" } });

interface Answers {
  capabilities: string[];
  terms: Answer;
  write: Answer;
  books: Answer;
}

const usual: Answers = {
  capabilities: ["accounting.view", "accounting.confirm_policy"],
  terms: found([water, wordless]),
  write: saved(1),
  books: json({ state: "blocked", reason: "setup_not_started" }),
};

const answers = { ...usual };

const sentSchema = z.looseObject({ commandId: z.uuid() });

const sent = vi.fn<(body: z.infer<typeof sentSchema>) => void>();

let client: QueryClient;

configure({ asyncUtilTimeout: 10_000 });

beforeEach(() => {
  Object.assign(answers, usual);
  sent.mockReset();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
});

function show() {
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

async function section() {
  const region = await show().findByRole("region", { name: TITLE });

  await waitFor(() => {
    expect(region.getAttribute("aria-busy")).toBe("false");
  });

  return within(region);
}

type Section = Awaited<ReturnType<typeof section>>;

const click = (view: Section, name: string) =>
  fireEvent.click(view.getByRole("button", { name }));

const pick = (view: Pick<Section, "getByRole">, name: string) =>
  fireEvent.click(view.getByRole("radio", { name }));

function openFirst(view: Section, name = /^Decide for /u) {
  const [button] = view.getAllByRole("button", { name });

  if (!button) {
    throw new Error(`Expected a button ${name.source}`);
  }

  fireEvent.click(button);
}

function answerAll(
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

async function deciding() {
  const view = await section();
  openFirst(view);
  answerAll(view);

  return view;
}

const save = (view: Section) => click(view, "Save decision");

const focused = (text: string) =>
  waitFor(() => {
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.textContent).toContain(text);
  });

const reread = () =>
  act(() => client.invalidateQueries({ queryKey: ["admin", "accounting"] }));

const list = (view: Section, name: string) =>
  within(view.getByRole("list", { name }));

describe("AL-3702: the terms of the donors", () => {
  it("shows the words as they were shown, as text, with how many gifts wait", async () => {
    const view = await section();
    expect(view.getByText("2 to decide")).toBeTruthy();
    const words = view.getByRole("blockquote");
    expect(words.textContent).toBe("Clean water\n<b>Wells</b> in the north");
    expect(words.querySelector("b")).toBeNull();
    expect(view.getByText("4 gifts are waiting: $1,200.50")).toBeTruthy();
    expect(view.getByText("1 gift is waiting: $25.00")).toBeTruthy();
    expect(view.getByText("No words saved")).toBeTruthy();
  });

  it("puts what is undecided first, apart from what is decided", async () => {
    answers.terms = found([decided, wordless]);
    const view = await section();
    expect(
      view
        .getAllByRole("list")
        .map((one) => one.getAttribute("aria-labelledby")),
    ).toHaveLength(2);
    expect(
      view.getAllByRole("heading", { level: 3 }).map((one) => one.textContent),
    ).toEqual(["To decide", "Decided"]);
    expect(list(view, "To decide").getByText("Relief")).toBeTruthy();
    expect(list(view, "Decided").getByText("Clean water")).toBeTruthy();
    expect(
      list(view, "Decided").getByText(
        "4 gifts aren’t in your books yet: $1,200.50",
      ),
    ).toBeTruthy();
  });

  it("answers nothing beforehand, for a new decision and for a change", async () => {
    answers.terms = found([decided]);
    const view = await section();
    openFirst(view, /^Change decision for /u);
    const radios = view.getAllByRole("radio");
    expect(radios).toHaveLength(6);
    expect(
      radios.filter((radio) => radio.getAttribute("aria-checked") === "true"),
    ).toEqual([]);
    expect(view.queryByText(/recommend|suggest/iu)).toBeNull();
    await focused("How should your books treat gifts to Clean water?");
  });

  it("says that a conditional gift and money held for others are owed, and never both at once", async () => {
    const view = await section();
    openFirst(view);
    expect(view.queryByText(/money you owe/u)).toBeNull();
    pick(view, "Yes, it’s conditional");
    expect(
      view.getByText(/not as income, until the condition is met/u),
    ).toBeTruthy();
    pick(view, "Someone else’s, and you hold it as an agent");
    expect(
      view.getByText(/money you owe to someone else, never as income/u),
    ).toBeTruthy();
    expect(view.queryByText(/until the condition is met/u)).toBeNull();
  });

  it("asks for every answer and a reason before it sends anything", async () => {
    const view = await section();
    openFirst(view);
    save(view);
    await focused("Your decision isn’t saved yet");
    expect(view.getAllByRole("alert")).toHaveLength(1);
    expect(
      view.getAllByText("Say whether the donor restricted this money."),
    ).toHaveLength(2);
    expect(
      view.getAllByText("Say whether the gift was made with a condition."),
    ).toHaveLength(2);
    expect(view.getAllByText("Say whose money it is.")).toHaveLength(2);
    expect(view.getAllByText(TERMS_REFUSED.reason_missing)).toHaveLength(2);
    answerAll(view);
    fireEvent.change(view.getByRole("textbox"), {
      target: { value: "a".repeat(501) },
    });
    save(view);
    expect(view.getAllByText(TERMS_REFUSED.reason_too_long)).toHaveLength(2);
    expect(sent).not.toHaveBeenCalled();
  });

  it("sends the decision on exactly the words shown, and then shows it as decided", async () => {
    const view = await deciding();
    answers.terms = found([decided, wordless]);
    save(view);
    await waitFor(() => {
      expect(view.getByText("Your decision is saved")).toBeTruthy();
    });
    expect(sent).toHaveBeenCalledOnce();
    const { commandId, ...body } = sent.mock.calls[0]?.[0] ?? {};
    expect(commandId).toBeTruthy();
    expect(body).toEqual({
      legalEntityId: ENTITY,
      fundId: WATER,
      termsKey: DIGEST,
      expectedVersion: 0,
      donorRestriction: "with_donor_restrictions",
      supportCondition: "unconditional",
      heldAs: "own",
      endsBy: null,
      endsOn: null,
      reason: REASON,
    });
    await focused(TITLE);
    const now = list(view, "Decided");
    expect(now.getByText("Yes, with donor restrictions")).toBeTruthy();
    expect(now.getByText(/by Cy Finance/u)).toBeTruthy();
    expect(now.getByText(`Why: ${REASON}`)).toBeTruthy();
    expect(view.queryByRole("button", { name: "Save decision" })).toBeNull();
    expect(view.queryByText(/what you see below is older/u)).toBeNull();
  });

  it("distinguishes a decision before the end was asked from an explicit unknown end", async () => {
    answers.terms = found([
      beforeEndQuestion,
      { ...wordless, decisions: [versionOne] },
    ]);

    const view = await section();
    const savedTerms = list(view, "Decided");
    expect(
      savedTerms.getByText("Not recorded with this decision"),
    ).toBeTruthy();
    expect(savedTerms.getByText("Not decided yet")).toBeTruthy();
    expect(sent).not.toHaveBeenCalled();
  });

  it("asks how a restriction ends and for its last day, and sends both", async () => {
    const view = await section();
    openFirst(view);
    pick(view, "No, without donor restrictions");
    expect(
      view.queryByRole("radiogroup", { name: "How does the restriction end?" }),
    ).toBeNull();
    answerAll(view);
    expect(
      view.getByRole("radiogroup", { name: "How does the restriction end?" }),
    ).toBeTruthy();
    pick(view, "When a certain day has passed");
    save(view);
    await focused("Your decision isn’t saved yet");
    expect(
      view.getAllByText("Enter the last day of the restriction."),
    ).toHaveLength(2);
    expect(sent).not.toHaveBeenCalled();
    fireEvent.change(view.getByLabelText("Last day of the restriction"), {
      target: { value: "2026-12-31" },
    });
    answers.terms = found([
      {
        ...water,
        decisions: [{ ...versionOne, endsBy: "date", endsOn: "2026-12-31" }],
      },
      wordless,
    ]);
    save(view);
    await waitFor(() => {
      expect(view.getByText("Your decision is saved")).toBeTruthy();
    });
    expect(sent.mock.calls[0]?.[0]).toMatchObject({
      endsBy: "date",
      endsOn: "2026-12-31",
    });
    expect(
      list(view, "Decided").getByText("When December 31, 2026 has passed"),
    ).toBeTruthy();
  });

  it("sends no last day once the restriction ends another way", async () => {
    const view = await deciding();
    pick(view, "When a certain day has passed");
    fireEvent.change(view.getByLabelText("Last day of the restriction"), {
      target: { value: "2026-12-31" },
    });
    pick(view, "When you spend it for what the donor asked");
    expect(view.queryByLabelText("Last day of the restriction")).toBeNull();
    save(view);
    await waitFor(() => {
      expect(sent).toHaveBeenCalledOnce();
    });
    expect(sent.mock.calls[0]?.[0]).toMatchObject({
      endsBy: "purpose",
      endsOn: null,
    });
  });

  it("does not offer the same step again when only the reload failed", async () => {
    const view = await deciding();
    answers.terms = lost;
    save(view);
    await waitFor(() => {
      expect(view.getByText(/what you see below is older/u)).toBeTruthy();
    });
    expect(view.getAllByRole("button", { name: /^Decide for /u })).toHaveLength(
      1,
    );
    expect(
      list(view, "To decide")
        .getByRole("button", { name: /^Decide for /u })
        .closest("li")?.textContent,
    ).toContain("Relief");
  });

  it("says that a decided gift may still wait for another reason, and not who decided first", async () => {
    const view = await deciding();
    expect(
      view.getByText(/Some of these gifts may still wait for another reason/u),
    ).toBeTruthy();
    expect(TERMS_CHANGED).toBe(
      "These terms were already decided, so this decision wasn’t saved. Check what it says now.",
    );
  });

  it.each(previousDecisions)(
    "does not save the same answers again for %s",
    async (_, previous) => {
      answers.terms = found([previous]);
      const view = await section();
      openFirst(view, /^Change decision for /u);
      answerAll(view);
      save(view);
      expect(view.getAllByText(TERMS_REFUSED.nothing_changed)).toHaveLength(2);
      expect(sent).not.toHaveBeenCalled();
      pick(view, "No, without donor restrictions");
      answers.write = saved(2);
      save(view);
      await waitFor(() => {
        expect(sent).toHaveBeenCalledOnce();
      });
      expect(sent.mock.calls[0]?.[0]).toMatchObject({ expectedVersion: 1 });
    },
  );

  it("keeps the answers when a decision is refused, and says why", async () => {
    const view = await deciding();
    answers.write = refused(
      "reason_not_plain",
      TERMS_REFUSED.reason_not_plain,
      422,
    );
    save(view);
    await waitFor(() => {
      expect(view.getByText("Your decision wasn’t saved")).toBeTruthy();
    });
    expect(view.getByText(TERMS_REFUSED.reason_not_plain)).toBeTruthy();
    expect(
      view
        .getByRole("radio", { name: "Yes, with donor restrictions" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("tries a lost answer again with the same key, and only once more", async () => {
    const view = await deciding();
    answers.write = lost;
    save(view);
    await waitFor(() => {
      expect(view.getByText("Your decision isn’t confirmed")).toBeTruthy();
    });
    answers.write = saved(1);
    answers.terms = found([decided, wordless]);
    save(view);
    await waitFor(() => {
      expect(view.getByText("Your decision is saved")).toBeTruthy();
    });
    expect(sent).toHaveBeenCalledTimes(2);
    expect(sent.mock.calls[1]?.[0]).toEqual(sent.mock.calls[0]?.[0]);
  });

  it.each(previousDecisions)(
    "finds a decision whose answer was lost for %s",
    async (_, previous) => {
      const view = await deciding();
      answers.write = lost;
      answers.terms = found([previous, wordless]);
      save(view);
      await waitFor(() => {
        expect(view.getByText("Your decision is saved")).toBeTruthy();
      });
      expect(view.queryByText("Your decision isn’t confirmed")).toBeNull();
      await focused(TITLE);
    },
  );

  it("closes the form and says so when somebody else decided first", async () => {
    const view = await deciding();
    answers.write = refused("stale", TERMS_CHANGED, 409);
    answers.terms = found([
      { ...decided, decisions: [{ ...versionOne, reason: "Another" }] },
      wordless,
    ]);
    save(view);
    await focused(TERMS_CHANGED);
    expect(view.queryByRole("radio")).toBeNull();
    expect(view.queryByText("Your decision is saved")).toBeNull();
    expect(view.getByText("Why: Another")).toBeTruthy();
  });

  it("says that somebody else came first when the answer was lost too", async () => {
    const view = await deciding();
    answers.write = lost;
    answers.terms = found([
      { ...decided, decisions: [{ ...versionOne, reason: "Another" }] },
      wordless,
    ]);
    save(view);
    await focused(TERMS_CHANGED);
    expect(view.queryByRole("radio")).toBeNull();
  });

  it("closes the form the moment the terms under it change", async () => {
    const view = await deciding();
    answers.terms = found([
      { ...water, words: null, wordsState: "removed" },
      wordless,
    ]);
    await reread();
    await focused("These terms changed");
    expect(view.queryByRole("radio")).toBeNull();
    expect(view.getByText("Words removed")).toBeTruthy();
    expect(view.getAllByRole("button", { name: /^Decide for /u })).toHaveLength(
      1,
    );
    expect(sent).not.toHaveBeenCalled();
  });

  it("goes back to the fund when somebody cancels", async () => {
    const view = await deciding();
    click(view, "Cancel");
    await focused("Clean water");
    expect(view.queryByRole("radio")).toBeNull();
    expect(sent).not.toHaveBeenCalled();
  });

  it("keeps every earlier decision", async () => {
    answers.terms = found([{ ...water, decisions: [versionTwo, versionOne] }]);
    const view = await section();
    expect(view.getByText("All decided")).toBeTruthy();
    const earlier = view.getByText("Earlier decisions (1)").closest("details");
    expect(earlier?.textContent).toContain("Yes, with donor restrictions");
    expect(earlier?.textContent).toContain(REASON);
    expect(earlier?.textContent).not.toContain("read it again");
  });

  it("names no fund of a missionary and takes no decision on it", async () => {
    answers.terms = found([
      {
        ...decided,
        fundName: null,
        fundState: "missionary",
        words: null,
        wordsState: "removed",
        waiting: [],
        decisions: [{ ...versionOne, reason: null }],
      },
    ]);
    const view = await section();
    expect(view.getByText("A missionary’s fund")).toBeTruthy();
    expect(view.queryByText(/gift is waiting|books yet/u)).toBeNull();
    expect(view.queryByText(/Why:/u)).toBeNull();
    expect(view.queryByRole("button")).toBeNull();
  });

  it("says since when gifts count, and which gifts nobody can decide here", async () => {
    answers.terms = found([water], {
      waitingSince: "2027-01-01",
      otherWaiting: [
        { currency: "eur", gifts: 1, amount: 1000 },
        { currency: "usd", gifts: 2, amount: 2000 },
      ],
    });
    const view = await section();
    expect(view.getByText(/or later are counted/u).textContent).toContain(
      "January 1, 2027",
    );
    expect(
      view.getByText("3 gifts can’t be decided here: €10.00 and $20.00"),
    ).toBeTruthy();
  });

  it("lets somebody who may only look read everything and decide nothing", async () => {
    answers.capabilities = ["accounting.view"];
    const view = await section();
    expect(view.getByRole("blockquote")).toBeTruthy();
    expect(view.queryByRole("button", { name: /^Decide for /u })).toBeNull();
    expect(view.getByText(/can decide these terms/u)).toBeTruthy();
  });

  it("says so when there is nothing to decide, and when the terms can't load", async () => {
    answers.terms = found([]);
    const view = await section();
    expect(
      view.getByText("There are no donor terms to decide yet."),
    ).toBeTruthy();
    expect(view.queryByText("All decided")).toBeNull();
    cleanup();
    client.clear();
    answers.terms = refused("unavailable", "no", 503);
    const failed = await section();
    expect(failed.getByText("These terms couldn’t load")).toBeTruthy();
    answers.terms = found([water]);
    click(failed, "Try again");
    await waitFor(() => {
      expect(failed.getByText("1 to decide")).toBeTruthy();
    });
  });

  const TOWARD = "Relief: gifts toward missionaries";

  async function twoCards() {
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

  it("asks about the gifts toward missionaries apart from the fund's own gifts, suggests nothing and names nobody", async () => {
    const { cardOf } = await twoCards();
    const own = cardOf("Relief");
    const toward = cardOf(TOWARD);
    expect(own.getByText("No words saved")).toBeTruthy();
    expect(own.queryByText("Toward missionaries")).toBeNull();
    expect(toward.getByText("Toward missionaries")).toBeTruthy();
    expect(toward.getByText("3 gifts are waiting: $175.00")).toBeTruthy();
    expect(
      toward.getByText(/By itself, that restricts nothing/u).textContent,
    ).toContain("Checkout shows no words with a gift toward a missionary yet");
    expect(toward.queryByText(/only the fund’s name/u)).toBeNull();
    expect(
      own.getByRole("button", {
        name: "Decide for Relief: gifts to the fund itself",
      }).textContent,
    ).toBe("Decide");

    fireEvent.click(
      toward.getByRole("button", { name: `Decide for ${TOWARD}` }),
    );
    await focused(
      "How should your books treat gifts toward missionaries that go into Relief?",
    );

    const form = within(
      toward.getByRole("form", {
        name: "How should your books treat gifts toward missionaries that go into Relief?",
      }),
    );

    const radios = form.getAllByRole("radio");
    expect(radios).toHaveLength(6);
    expect(
      radios.filter((radio) => radio.getAttribute("aria-checked") === "true"),
    ).toEqual([]);
  });

  it("says which gifts the decision covers while checkout shows no words, and how the books then show them", async () => {
    const { cardOf } = await twoCards();
    const toward = cardOf(TOWARD);
    fireEvent.click(
      toward.getByRole("button", { name: `Decide for ${TOWARD}` }),
    );
    expect(
      toward.getByText(/toward any missionary whose gifts go into Relief/u)
        .textContent,
    ).toContain("for as long as checkout shows no words with them");
    expect(
      toward.getByText(/doesn’t cover gifts to Relief itself/u).textContent,
    ).toContain("later gifts once checkout shows words");
    expect(
      toward.getByText(/go by what your organization told its donors/u),
    ).toBeTruthy();
    expect(toward.queryByText(/exactly these terms/u)).toBeNull();
    expect(toward.queryByText(/^Your books show/u)).toBeNull();

    pick(toward, "Yes, with donor restrictions");
    expect(
      toward.getByText(/^Your books show these gifts as income/u).textContent,
    ).toMatch(/only for what the donor .*called “with donor restrictions”/u);
    pick(toward, "No, without donor restrictions");
    expect(
      toward.getByText(/^Your books show these gifts as income/u).textContent,
    ).toMatch(/as it decides.*called “without donor restrictions”/u);

    pick(toward, "Yes, it’s conditional");
    expect(toward.queryByText(/called “without/u)).toBeNull();
    expect(toward.getByText(/^Your books show/u).textContent).toContain(
      "until the condition is met",
    );
    pick(toward, "No, it’s unconditional");
    pick(toward, "Someone else’s, and you hold it as an agent");
    expect(toward.queryByText(/called “without/u)).toBeNull();
  });

  it("says for the fund's own gifts that the decision covers those alone", async () => {
    const { cardOf } = await twoCards();
    const own = cardOf("Relief");
    fireEvent.click(own.getByRole("button", { name: /^Decide for Relief/u }));
    await focused("How should your books treat gifts to Relief?");
    expect(
      own.getByText(/gifts to Relief under exactly these terms/u),
    ).toBeTruthy();
    expect(own.queryByText(/any missionary/u)).toBeNull();
    expect(own.queryByText(/told its donors/u)).toBeNull();
  });

  it("goes back to the gifts toward missionaries when somebody cancels there", async () => {
    const { cardOf } = await twoCards();
    const toward = cardOf(TOWARD);
    fireEvent.click(
      toward.getByRole("button", { name: `Decide for ${TOWARD}` }),
    );
    fireEvent.click(toward.getByRole("button", { name: "Cancel" }));
    expect(document.activeElement?.textContent).toBe(TOWARD);
    expect(toward.queryByRole("form")).toBeNull();
    expect(sent).not.toHaveBeenCalled();
  });

  it("sends the decision on the gifts toward missionaries, and only those are decided then", async () => {
    const { view, cardOf } = await twoCards();
    const toward = cardOf(TOWARD);
    answers.write = saved(1, towardMissionaries);
    fireEvent.click(
      toward.getByRole("button", { name: `Decide for ${TOWARD}` }),
    );
    answerAll(toward);
    answers.terms = found([
      wordless,
      { ...towardMissionaries, decisions: [versionOne] },
    ]);
    fireEvent.click(toward.getByRole("button", { name: "Save decision" }));
    await view.findByText("Your decision is saved");
    expect(sent).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        fundId: RELIEF,
        termsKey: "missionary:no_words_saved",
        expectedVersion: 0,
        donorRestriction: "with_donor_restrictions",
        supportCondition: "unconditional",
        heldAs: "own",
        endsBy: null,
        endsOn: null,
        reason: REASON,
      }),
    );
    await waitFor(() =>
      expect(list(view, "Decided").getByText(TOWARD)).toBeTruthy(),
    );
    expect(
      list(view, "To decide")
        .getAllByRole("heading", { level: 4 })
        .map(({ textContent }) => textContent),
    ).toEqual(["Relief"]);
  });

  it.each([
    ["Kept in Asym", { state: "native", kind: "core_ledger" }, true],
    [
      "Kept in QuickBooks Online",
      { state: "external", kind: "quickbooks_online" },
      false,
    ],
    ["Not managed in Asym", { preparations: [PREPARATION] }, false],
  ] as const)(
    "for books that are “%s” says that gifts toward missionaries are decided apart only if it is so",
    async (words, books, said) => {
      answers.books = json({ state: "found", books: { ...BOOKS, ...books } });
      const page = show();
      await page.findAllByText(new RegExp(words, "u"));
      const region = await page.findByRole("region", { name: TITLE });

      await waitFor(() => {
        expect(region.getAttribute("aria-busy")).toBe("false");
      });

      expect(
        region.textContent.includes(
          "Gifts toward your missionaries are decided apart",
        ),
      ).toBe(said);
    },
  );

  it("tells two funds of one name apart", async () => {
    answers.terms = found([water, { ...wordless, fundName: "Clean water" }]);
    const view = await section();
    expect(view.getByText("Clean water (f0000000)")).toBeTruthy();
    expect(view.getByText("Clean water (f1000000)")).toBeTruthy();
  });

  it("marks every mandatory donor terms control required", async () => {
    const view = await section();
    fireEvent.click(
      view.getByRole("button", { name: /^Decide for Clean water/u }),
    );

    for (const q of [
      "Did the donor restrict this money?",
      "Was the gift made with a condition?",
      "Whose money is it?",
    ]) {
      expect(
        view.getByRole("radiogroup", { name: q }).getAttribute("aria-required"),
      ).toBe("true");
    }

    fireEvent.click(view.getByRole("radio", { name: /Yes, with donor/u }));
    expect(
      view
        .getByRole("radiogroup", { name: "How does the restriction end?" })
        .getAttribute("aria-required"),
    ).toBe("true");
    fireEvent.click(
      view.getByRole("radio", { name: "When a certain day has passed" }),
    );
    expect(
      view
        .getByLabelText("Last day of the restriction")
        .hasAttribute("required"),
    ).toBe(true);
    expect(
      view.getByLabelText("Why did you decide this?").hasAttribute("required"),
    ).toBe(true);
  });
});
