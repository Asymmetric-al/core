// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import AccountingPage from "../../../../../apps/admin/app/(app)/accounting/page-client";
import {
  EARLIER_RECORDS,
  openingDates,
} from "../../../../../apps/admin/app/(app)/accounting/books-words";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import {
  ACCOUNTING_AUTHORITIES,
  BOOKS_CHANGED,
  BOOKS_OVERTAKEN,
  BOOKS_REFUSED,
  booksActivitySchema,
} from "../../../../../packages/api/src/admin/accounting/answer";
import type {
  AccountingBooks,
  BooksPreparation,
} from "../../../../../packages/api/src/admin/accounting/answer";

import { CHART_LIMIT } from "../../../../../packages/api/src/admin/accounting/native-choices";
import { ENTITY, NO_BOOKS, STARTER } from "./accounting-chart-fixture";

import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";

const URL = "/api/admin/accounting";
const STATEMENT = "It has no books and nothing to bring into them.";
const ACCEPTANCE = "I may approve this, and these books open at zero.";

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

const nothing: AccountingBooks = {
  legalEntityId: ENTITY,
  state: "not_managed",
  kind: null,
  effectiveFrom: null,
  today: "2026-12-24",
  earlierActivity: [],
  refusal: null,
  canStart: false,
  attestation: { text: STATEMENT, sha256: "a".repeat(64) },
  packageAttestations: {
    none: { text: "These are all its balances.", sha256: "c".repeat(64) },
    exist: { text: "The old books are closed.", sha256: "d".repeat(64) },
  },
  preparations: [],
};

const prepared: BooksPreparation = {
  preparation: 1,
  path: "from_nothing",
  attested: true,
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
  attestation: STATEMENT,
  acceptance: ACCEPTANCE,
  contentSha256: "b".repeat(64),
  attestedAt: "2026-12-23T10:00:00Z",
  attestedByName: "Ada Finance",
  waitingFor: ["books_not_usable_yet"],
  decision: null,
};

const ready: BooksPreparation = { ...prepared, waitingFor: [] };

const decided = (
  outcome: "approved" | "abandoned",
  preparation = 1,
): BooksPreparation => ({
  ...prepared,
  preparation,
  waitingFor: [],
  decision: {
    outcome,
    reason: "Our board agreed.",
    decidedAt: "2026-12-24T10:00:00Z",
    decidedByName: "Ben Finance",
  },
});

const found = (books: Partial<AccountingBooks> = {}) => ({
  state: "found",
  books: { ...nothing, ...books },
});

type Answer = () => Promise<Response>;

const json =
  (...answer: Parameters<typeof Response.json>): Answer =>
  () =>
    Promise.resolve(Response.json(...answer));

const lost: Answer = () => Promise.reject(new TypeError("Failed to fetch"));

const saved = json({
  outcome: "applied",
  legalEntityId: ENTITY,
  preparation: 1,
});

interface Answers {
  capabilities: string[];
  books: Answer;
  chart: Answer;
  write: Answer;
}

const usual: Answers = {
  capabilities: ["accounting.view", "accounting.manage_setup"],
  books: json(found()),
  chart: json({ state: "found", chart: NO_BOOKS }),
  write: saved,
};

const answers = { ...usual };

const sentSchema = z.looseObject({ commandId: z.uuid() });

const sent = vi.fn<(route: string, body: z.infer<typeof sentSchema>) => void>();

let client: QueryClient;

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
      sent(url, sentSchema.parse(JSON.parse(z.string().parse(init.body))));

      return await answers.write();
    }

    if (url === `${URL}/policy`) {
      return Response.json({ state: "blocked", reason: "setup_not_started" });
    }

    if (url === `${URL}/chart`) {
      return await answers.chart();
    }

    return url === `${URL}/books`
      ? await answers.books()
      : Response.json(doorway);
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
  const view = show();

  const region = await view.findByRole("region", {
    name: "Where your books are kept",
  });

  await waitFor(() => {
    expect(region.getAttribute("aria-busy")).toBe("false");
  });

  return within(region);
}

type Section = Awaited<ReturnType<typeof section>>;

const click = (view: Section, name: string) =>
  fireEvent.click(view.getByRole("button", { name }));

const choose = (view: Section, question: string, option: string) =>
  fireEvent.click(
    within(view.getByRole("radiogroup", { name: question })).getByRole(
      "radio",
      { name: option },
    ),
  );

async function pickMonth(view: Section, month: string) {
  const trigger = view.getByRole("combobox");
  await act(async () => {
    fireEvent.click(trigger);
  });

  const option = await waitFor(() =>
    within(document.body).getByRole("option", { name: month }),
  );

  await act(async () => {
    fireEvent.click(option);
  });
}

const QUESTION = {
  books: "Does this legal entity already have books?",
  basis: "Which accounting basis will the books use?",
  currency: "Which currency will the books use?",
  foreign: "Does it hold, owe or expect money in another currency?",
  offices: "Does it have field offices?",
  opening: "On which day should the books open?",
};

async function prepare(view: Section) {
  click(view, "Prepare books in Asym");
  await view.findByRole("button", { name: "Change numbers and names" });
}

async function fill(view: Section) {
  await prepare(view);
  choose(view, QUESTION.books, "No, it never kept books");
  choose(view, QUESTION.basis, "Accrual");
  choose(view, QUESTION.currency, "U.S. dollars");
  choose(view, QUESTION.foreign, "No");
  choose(view, QUESTION.offices, "No field offices");
  await pickMonth(view, "January");
  choose(view, QUESTION.opening, "January 1, 2026");
  fireEvent.click(view.getByRole("checkbox", { name: STATEMENT }));
}

const unread = json({ error: "No" }, { status: 503 });

const reread = () =>
  act(() => client.invalidateQueries({ queryKey: ["admin", "accounting"] }));

const ticked = (view: Section, name: string) =>
  view.getByRole("checkbox", { name }).getAttribute("aria-checked");

const nextFrame = () =>
  act(
    () =>
      new Promise((resolve) => {
        requestAnimationFrame(resolve);
      }),
  );

const giveReason = (view: Section, value = "Our board agreed.") =>
  fireEvent.change(view.getByRole("textbox"), { target: { value } });

async function approving() {
  answers.books = json(found({ canStart: true, preparations: [ready] }));
  const view = await section();
  await view.findByRole("button", { name: "Approve and start" });
  click(view, "Approve and start");
  giveReason(view);
  fireEvent.click(view.getByRole("checkbox", { name: ACCEPTANCE }));

  return view;
}

const commandIds = () => sent.mock.calls.map(([, body]) => body.commandId);

const focused = () =>
  waitFor(() => {
    expect(document.activeElement?.textContent).toBe(
      "Where your books are kept",
    );
  });

describe("AL-3702: where a legal entity's books are kept", () => {
  it("shows Not managed as a complete state, never as unfinished setup", async () => {
    const view = await section();
    expect(view.getByText("Not managed in Asym")).toBeTruthy();
    expect(
      view.getByText(/That’s fine: you can keep them where you do today/u),
    ).toBeTruthy();
    expect(
      within(document.body).getByLabelText("Books: Not managed in Asym"),
    ).toBeTruthy();
    expect(document.body.textContent).not.toMatch(
      /books aren’t set up|Books: Not set up|can’t set up your books/iu,
    );
    expect(view.getByText(/can’t start them yet/u)).toBeTruthy();
    expect(view.queryByRole("alert")).toBeNull();
  });

  it("asks how later changes reach the books only for books in Asym", async () => {
    const later = { name: "When something changes later" };
    const without = await section();
    expect(without.getByText("Not managed in Asym")).toBeTruthy();
    expect(within(document.body).queryByRole("region", later)).toBeNull();
    cleanup();
    client.clear();
    answers.books = json(found({ preparations: [prepared] }));
    await section();
    expect(within(document.body).getByRole("region", later)).toBeTruthy();
  });

  it("says before the preparation what the entity can't do afterwards", async () => {
    const view = await section();
    click(view, "Prepare books in Asym");
    expect(
      view.getByText(/can’t move to other accounting software yet/u),
    ).toBeTruthy();
    expect(
      view.getByText(
        "If this legal entity receives gifts by cash, check, wire, bank transfer straight to its own account, church remittance or stock, Asym can’t close a year for it until Asym can record them.",
      ),
    ).toBeTruthy();
    await focused();
  });

  it("sends what was answered and attested, then moves focus to the heading", async () => {
    const view = await section();
    await fill(view);
    answers.books = json(found({ preparations: [prepared] }));
    click(view, "Save preparation");
    await view.findByText("Prepared, but can’t start yet");
    expect(sent).toHaveBeenCalledOnce();
    expect(sent.mock.calls[0]).toEqual([
      `${URL}/books`,
      {
        legalEntityId: ENTITY,
        answers: prepared.answers,
        expectedPreparation: 0,
        attested: true,
        attestationSha256: "a".repeat(64),
        commandId: sent.mock.calls[0]?.[1].commandId,
      },
    ]);
    await focused();
  });

  it("sends nothing while an answer is missing, and takes the person to each", async () => {
    const view = await section();
    await prepare(view);
    click(view, "Save preparation");
    const links = view.getAllByRole("link");
    await waitFor(() => {
      expect(document.activeElement).toBe(links[0]?.closest("[role=alert]"));
    });
    expect(links).toHaveLength(7);

    for (const link of links) {
      const target = link.getAttribute("href")?.slice(1) ?? "";
      expect(document.querySelector(`[id="${target}"]`)).not.toBeNull();
    }

    expect(sent).not.toHaveBeenCalled();
  });

  it.each([
    [QUESTION.books, "Yes", BOOKS_REFUSED.existing_books],
    [
      QUESTION.basis,
      "Another one, such as cash",
      BOOKS_REFUSED.basis_not_accrual,
    ],
    [QUESTION.currency, "Another currency", BOOKS_REFUSED.currency_not_usd],
    [QUESTION.foreign, "Yes", BOOKS_REFUSED.foreign_items],
    [
      QUESTION.offices,
      "Yes, but we haven’t confirmed that for each one",
      BOOKS_REFUSED.field_office_not_confirmed,
    ],
  ])(
    "says at once why “%s: %s” stops it, and doesn't send",
    async (question, option, why) => {
      const view = await section();
      await fill(view);
      choose(view, question, option);
      expect(view.getByText(why)).toBeTruthy();
      expect(
        view
          .getByRole("checkbox", { name: STATEMENT })
          .getAttribute("aria-checked"),
      ).toBe("false");
      fireEvent.click(view.getByRole("checkbox", { name: STATEMENT }));
      click(view, "Save preparation");
      expect(sent).not.toHaveBeenCalled();
    },
  );

  it("has one row for every kind of activity the server can report", () => {
    expect(
      EARLIER_RECORDS.flatMap(({ activity }) => activity ?? []).toSorted(),
    ).toEqual(booksActivitySchema.options.toSorted());
  });

  it("offers the first day of this and the next fiscal year only", () => {
    expect(openingDates("2026-12-24", 1)).toEqual(["2026-01-01", "2027-01-01"]);
    expect(openingDates("2026-06-30", 7)).toEqual(["2025-07-01", "2026-07-01"]);
    expect(openingDates("2026-07-01", 7)).toEqual(["2026-07-01", "2027-07-01"]);
  });

  it("shows why an entity with gifts can't open from nothing, and offers its own balances instead", async () => {
    answers.books = json(
      found({ earlierActivity: ["gifts"], refusal: "earlier_activity" }),
    );
    const view = await section();
    expect(view.getByText(BOOKS_REFUSED.earlier_activity)).toBeTruthy();
    expect(view.getByText("Gifts").nextElementSibling?.textContent).toBe(
      "Found",
    );
    expect(view.getByText("Deposits").nextElementSibling?.textContent).toBe(
      "None",
    );
    expect(
      view.getAllByRole("button").map((button) => button.textContent),
    ).toEqual(["Prepare opening balances"]);
    expect(view.queryByRole("note")).toBeNull();
    expect(view.queryByRole("alert")).toBeNull();
  });

  it("doesn't tell people who can only look why it can't open from nothing", async () => {
    answers.capabilities = ["accounting.view"];
    answers.books = json(
      found({ earlierActivity: ["gifts"], refusal: "earlier_activity" }),
    );
    const view = await section();
    expect(view.getByText("Not managed in Asym")).toBeTruthy();
    expect(view.queryByText(BOOKS_REFUSED.earlier_activity)).toBeNull();
    expect(view.queryByText("Gifts")).toBeNull();
  });

  it("shows a preparation that Asym can't start yet, with who stated what, and no way to approve", async () => {
    answers.books = json(found({ preparations: [prepared] }));
    const view = await section();
    expect(view.getByText(BOOKS_REFUSED.books_not_usable_yet)).toBeTruthy();
    expect(view.getByText(/Asym doesn’t keep these books/u)).toBeTruthy();
    expect(view.getByText(STATEMENT)).toBeTruthy();
    expect(view.getByText(/by Ada Finance/u)).toBeTruthy();
    expect(view.getByText("Not managed in Asym")).toBeTruthy();
    expect(
      view.queryByRole("button", { name: "Approve and start" }),
    ).toBeNull();
  });

  it("lists everything a preparation waits for", async () => {
    answers.books = json(
      found({
        preparations: [
          {
            ...prepared,
            waitingFor: [
              "opening_date_not_reached",
              "second_person_needed",
              "books_not_usable_yet",
            ],
          },
        ],
      }),
    );
    const view = await section();
    expect(view.getByText("These books can’t start yet")).toBeTruthy();
    expect(view.getByText(BOOKS_REFUSED.opening_date_not_reached)).toBeTruthy();
    expect(view.getByText(BOOKS_REFUSED.second_person_needed)).toBeTruthy();
  });

  it.each(["cost_fund_missing", "cost_fund_not_usable"] as const)(
    "leads to the question about processing fees, and never says that nobody has to do anything (%s)",
    async (reason) => {
      answers.books = json(
        found({
          preparations: [
            { ...prepared, waitingFor: [reason, "books_not_usable_yet"] },
          ],
        }),
      );
      const view = await section();
      expect(view.getByText("These books can’t start yet")).toBeTruthy();
      expect(view.getByText(BOOKS_REFUSED[reason])).toBeTruthy();
      expect(view.queryByText(/Nobody has to do anything/u)).toBeNull();
      expect(
        view
          .getByRole("link", { name: "Choose the fund for processing fees" })
          .getAttribute("href"),
      ).toBe("#accounting-gift-rules");
    },
  );

  it("approves with a reason and an acceptance, then shows that Asym keeps the books", async () => {
    answers.books = json(found({ canStart: true, preparations: [ready] }));
    const view = await section();
    await view.findByRole("button", { name: "Approve and start" });
    click(view, "Approve and start");
    click(view, "Approve and start");
    const [reasonLink, ...others] = view.getAllByRole("link");
    expect(others).toHaveLength(1);
    await waitFor(() => {
      expect(document.activeElement).toBe(reasonLink?.closest("[role=alert]"));
    });

    if (reasonLink) {
      fireEvent.click(reasonLink);
    }

    expect(document.activeElement).toBe(view.getByRole("textbox"));
    expect(sent).not.toHaveBeenCalled();
    fireEvent.change(view.getByRole("textbox"), {
      target: { value: "  Our board agreed. " },
    });
    fireEvent.click(view.getByRole("checkbox", { name: ACCEPTANCE }));
    answers.books = json(
      found({
        state: "native",
        kind: "core_ledger",
        refusal: "native_books_started",
        earlierActivity: ["gifts", "books"],
        preparations: [decided("approved")],
      }),
    );
    click(view, "Approve and start");
    await view.findByText("Kept in Asym");
    expect(sent.mock.calls).toEqual([
      [
        `${URL}/books/approve`,
        {
          legalEntityId: ENTITY,
          preparation: 1,
          contentSha256: "b".repeat(64),
          accepted: true,
          reason: "Our board agreed.",
          commandId: sent.mock.calls[0]?.[1].commandId,
        },
      ],
    ]);
    expect(view.getByText(/the opening includes none of them/u)).toBeTruthy();
    expect(
      within(document.body).getByLabelText("Books: Kept in Asym"),
    ).toBeTruthy();
    await focused();
  });

  it("abandons with a reason, and then offers a new preparation beside the old one", async () => {
    answers.books = json(found({ preparations: [prepared] }));
    const view = await section();
    click(view, "Abandon preparation");
    fireEvent.change(view.getByRole("textbox"), {
      target: { value: "Our board agreed." },
    });
    answers.books = json(found({ preparations: [decided("abandoned")] }));
    click(view, "Abandon preparation");
    await view.findByText("Abandoned preparations");
    expect(sent.mock.calls[0]?.[0]).toBe(`${URL}/books/abandon`);
    expect(view.getByText("Why: Our board agreed.")).toBeTruthy();
    expect(
      view.getByRole("button", { name: "Prepare books in Asym" }),
    ).toBeTruthy();
    await focused();
  });

  it("repeats the same request after a lost answer, keeps the answers, and uses a new one after a refusal", async () => {
    const view = await section();
    await fill(view);
    answers.write = lost;
    click(view, "Save preparation");

    const title = await view.findByText("Preparation not confirmed");

    expect(
      view
        .getByRole("checkbox", { name: STATEMENT })
        .compareDocumentPosition(title),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    answers.write = json(
      { code: "stale", error: BOOKS_CHANGED },
      { status: 409 },
    );
    click(view, "Save preparation");
    await view.findByText(BOOKS_CHANGED);
    click(view, "Save preparation");
    await waitFor(() => {
      expect(sent).toHaveBeenCalledTimes(3);
    });

    const [first, second, third] = sent.mock.calls.map(
      ([, body]) => body.commandId,
    );

    expect(second).toBe(first);
    expect(third).not.toBe(first);
  });

  it("says beside the button that the books may have started, and keeps the reason", async () => {
    const view = await approving();
    answers.write = lost;
    click(view, "Approve and start");
    const title = await view.findByText("Your approval isn’t confirmed");
    const form = view.getByRole("form", { name: "Start these books in Asym?" });
    expect(form.contains(title)).toBe(true);
    expect(view.getByRole("textbox")).toHaveProperty(
      "value",
      "Our board agreed.",
    );
  });

  it("says that a colleague was first when the version it approved was replaced", async () => {
    const view = await approving();
    answers.write = () => {
      answers.books = json(
        found({ canStart: true, preparations: [{ ...ready, preparation: 2 }] }),
      );

      return lost();
    };

    click(view, "Approve and start");
    await view.findByText("Your approval wasn’t used");
    expect(view.getByText(BOOKS_OVERTAKEN)).toBeTruthy();
    expect(view.queryByText("Your approval isn’t confirmed")).toBeNull();
  });

  it.each([
    ["opening balances", { path: "opening_package" as const }],
    ["nobody's statement", { attested: false }],
  ])(
    "doesn't take a colleague's first preparation with %s for its own",
    async (_what, given) => {
      const view = await section();
      await fill(view);
      answers.write = () => {
        answers.books = json(
          found({ preparations: [{ ...prepared, ...given }] }),
        );

        return lost();
      };

      click(view, "Save preparation");
      await view.findByText("Your preparation wasn’t saved");
      expect(view.getByText(BOOKS_OVERTAKEN)).toBeTruthy();
    },
  );

  it("finds out by itself that a request without an answer was saved", async () => {
    const view = await section();
    await fill(view);
    answers.write = () => {
      answers.books = json(found({ preparations: [prepared] }));

      return lost();
    };

    click(view, "Save preparation");
    await view.findByText("Prepared, but can’t start yet");
    expect(view.queryByText("Preparation not confirmed")).toBeNull();
    await focused();
  });

  it("names the software that keeps the books, and offers only the opening balances", async () => {
    answers.books = json(
      found({
        state: "external",
        kind: "xero",
        refusal: "external_books_current",
        preparations: [decided("abandoned")],
      }),
    );
    const view = await section();
    expect(view.getByText("Kept in Xero")).toBeTruthy();
    expect(view.getByText("Why: Our board agreed.")).toBeTruthy();
    expect(
      view.getAllByRole("button").map(({ textContent }) => textContent),
    ).toEqual(["Prepare opening balances"]);
  });

  it.each([
    ["approve or abandon", ready],
    ["abandon", prepared],
  ])(
    "tells people who can only look that finance staff can %s it",
    async (what, preparation) => {
      answers.capabilities = ["accounting.view"];
      answers.books = json(found({ preparations: [preparation] }));
      const view = await section();
      expect(view.getByText(STATEMENT)).toBeTruthy();
      expect(view.queryByRole("button")).toBeNull();
      expect(
        view.getByText(
          `Finance staff and administrators of this organization can ${what} this.`,
        ),
      ).toBeTruthy();
    },
  );

  it("leaves the keyboard where the person is after a failed save", async () => {
    const view = await section();
    await prepare(view);
    click(view, "Save preparation");
    await waitFor(() => {
      expect(document.activeElement?.getAttribute("role")).toBe("alert");
    });

    const option = within(
      view.getByRole("radiogroup", { name: QUESTION.basis }),
    ).getByRole("radio", { name: "Accrual" });

    option.focus();
    fireEvent.click(option);
    await nextFrame();
    expect(view.getAllByRole("link")).toHaveLength(6);
    expect(document.activeElement).toBe(option);
  });

  it("leaves the keyboard in the reason after a failed approval", async () => {
    answers.books = json(found({ canStart: true, preparations: [ready] }));
    const view = await section();
    await view.findByRole("button", { name: "Approve and start" });
    click(view, "Approve and start");
    click(view, "Approve and start");
    await waitFor(() => {
      expect(document.activeElement?.getAttribute("role")).toBe("alert");
    });
    view.getByRole("textbox").focus();
    giveReason(view);
    await nextFrame();
    expect(view.getAllByRole("link")).toHaveLength(1);
    expect(document.activeElement).toBe(view.getByRole("textbox"));
  });

  it("asks again when the words of the statement changed after the tick", async () => {
    const view = await section();
    await fill(view);
    expect(ticked(view, STATEMENT)).toBe("true");
    const attestation = { text: "Other words.", sha256: "c".repeat(64) };
    answers.books = json(found({ attestation }));
    await reread();
    await view.findByText("Other words.");
    expect(ticked(view, "Other words.")).toBe("false");
    click(view, "Save preparation");
    expect(sent).not.toHaveBeenCalled();
    fireEvent.click(view.getByRole("checkbox", { name: "Other words." }));
    click(view, "Save preparation");
    await waitFor(() => {
      expect(sent).toHaveBeenCalledOnce();
    });
    expect(sent.mock.calls[0]?.[1]).toMatchObject({
      attestationSha256: attestation.sha256,
    });
  });

  it("asks for the opening date again when the fiscal year turned meanwhile", async () => {
    const view = await section();
    await fill(view);
    answers.books = json(found({ today: "2027-01-01" }));
    await reread();
    await view.findByRole("radio", { name: "January 1, 2028" });
    click(view, "Save preparation");
    await expect(
      view.findByRole("link", { name: /Choose an answer/u }),
    ).resolves.toBeTruthy();
    expect(sent).not.toHaveBeenCalled();
    choose(view, QUESTION.opening, "January 1, 2027");
    fireEvent.click(view.getByRole("checkbox", { name: STATEMENT }));
    click(view, "Save preparation");
    await waitFor(() => {
      expect(sent).toHaveBeenCalledOnce();
    });
    expect(sent.mock.calls[0]?.[1]).toMatchObject({
      answers: { openingDate: "2027-01-01" },
    });
  });

  it("asks the approver again when the content changed after the tick", async () => {
    const view = await approving();

    const changed = {
      ...ready,
      acceptance: "I approve other words.",
      contentSha256: "d".repeat(64),
    };

    answers.books = json(found({ canStart: true, preparations: [changed] }));
    await reread();
    await view.findByText(changed.acceptance);
    expect(ticked(view, changed.acceptance)).toBe("false");
    click(view, "Approve and start");
    expect(sent).not.toHaveBeenCalled();
    fireEvent.click(view.getByRole("checkbox", { name: changed.acceptance }));
    click(view, "Approve and start");
    await waitFor(() => {
      expect(sent).toHaveBeenCalledOnce();
    });
    expect(sent.mock.calls[0]?.[1]).toMatchObject({
      contentSha256: changed.contentSha256,
    });
  });

  it("says the preparation was saved when the page can't load it, and repeats it exactly", async () => {
    const view = await section();
    await fill(view);
    answers.books = unread;
    click(view, "Save preparation");
    const title = await view.findByText("Your preparation was saved");
    expect(title.closest("[role=status]")).not.toBeNull();
    expect(view.queryByRole("form")).toBeNull();
    expect(view.queryByRole("checkbox")).toBeNull();
    await focused();
    await fill(view);
    click(view, "Save preparation");
    await waitFor(() => {
      expect(sent).toHaveBeenCalledTimes(2);
    });
    expect(new Set(commandIds()).size).toBe(1);
    answers.books = json(found({ preparations: [prepared] }));
    await reread();
    await view.findByText("Prepared, but can’t start yet");
    expect(view.queryByText("Your preparation was saved")).toBeNull();
  });

  it("says the books started when the page can't load them, and repeats the approval exactly", async () => {
    const view = await approving();
    answers.books = unread;
    click(view, "Approve and start");
    await view.findByText("Asym keeps these books now");
    expect(view.queryByRole("form")).toBeNull();
    await focused();
    click(view, "Approve and start");
    giveReason(view);
    fireEvent.click(view.getByRole("checkbox", { name: ACCEPTANCE }));
    click(view, "Approve and start");
    await waitFor(() => {
      expect(sent).toHaveBeenCalledTimes(2);
    });
    expect(new Set(commandIds()).size).toBe(1);
  });

  const stale = json({ code: "stale", error: BOOKS_CHANGED }, { status: 409 });

  const somebodyElse: BooksPreparation = {
    ...prepared,
    answers: { ...prepared.answers, openingDate: "2027-01-01" },
    attestedByName: "Cy Finance",
  };

  it.each([
    ["refused", stale],
    ["lost", lost],
  ])(
    "says a %s preparation wasn't used when somebody else saved another one first",
    async (_, answer) => {
      const view = await section();
      await fill(view);
      answers.books = json(found({ preparations: [somebodyElse] }));
      answers.write = answer;
      click(view, "Save preparation");
      await view.findByText("Your preparation wasn’t saved");
      expect(view.getByText(BOOKS_OVERTAKEN)).toBeTruthy();
      expect(view.getByText(/by Cy Finance/u)).toBeTruthy();
      await focused();
    },
  );

  it.each([
    ["refused", "approved", stale, { state: "native", kind: "core_ledger" }],
    ["lost", "approved", lost, { state: "native", kind: "core_ledger" }],
    ["refused", "abandoned", stale, {}],
    ["lost", "abandoned", lost, {}],
  ] as const)(
    "says a %s approval wasn't used when somebody else %s them first",
    async (_, outcome, answer, books) => {
      const view = await approving();
      giveReason(view, "My own reason.");
      answers.books = json(
        found({ ...books, preparations: [decided(outcome)] }),
      );
      answers.write = answer;
      click(view, "Approve and start");
      await view.findByText("Your approval wasn’t used");
      expect(view.getByText(BOOKS_OVERTAKEN)).toBeTruthy();
      expect(view.queryByText(/books didn’t start/u)).toBeNull();
      expect(view.getByText("Why: Our board agreed.")).toBeTruthy();
      await focused();
    },
  );

  it("says in plain words that the person's assignment can't do this", async () => {
    const view = await section();
    await fill(view);
    answers.write = json(
      { error: "Missing capability accounting.manage_setup" },
      { status: 403 },
    );
    click(view, "Save preparation");
    await expect(
      view.findByText(
        "Your active assignment can’t do this. Ask an administrator of this organization.",
      ),
    ).resolves.toBeTruthy();
    expect(document.body.textContent).not.toContain("manage_setup");
  });

  const inGroup = (view: Section, name: string) =>
    within(view.getByRole("group", { name }));

  it("sends the accounts as the person changed them, and asks for the tick again", async () => {
    const view = await section();
    await fill(view);
    click(view, "Change numbers and names");
    const bank = inGroup(view, "Bank account");
    fireEvent.change(bank.getByLabelText("Number"), {
      target: { value: " 1010 " },
    });
    fireEvent.change(bank.getByLabelText("Name"), {
      target: { value: "First Bank" },
    });
    expect(ticked(view, STATEMENT)).toBe("false");
    fireEvent.click(view.getByRole("checkbox", { name: STATEMENT }));
    click(view, "Save preparation");
    await waitFor(() => {
      expect(sent).toHaveBeenCalledOnce();
    });
    expect(sent.mock.calls[0]?.[1]).toMatchObject({
      answers: {
        chart: [
          { accountRole: "bank", number: "1010", name: "First Bank" },
          ...STARTER.slice(1),
        ],
      },
    });
  });

  it("lets a use that takes several accounts have more, and keeps one of each", async () => {
    const view = await section();
    await fill(view);
    click(view, "Change numbers and names");
    expect(view.queryByRole("button", { name: /^Remove/u })).toBeNull();
    expect(
      view.queryByRole("button", { name: /another account for Bills/u }),
    ).toBeNull();
    click(view, "Add another account for Bank account");
    fireEvent.click(view.getByRole("checkbox", { name: STATEMENT }));
    click(view, "Save preparation");
    expect(sent).not.toHaveBeenCalled();
    expect(view.getAllByRole("link")).toHaveLength(2);
    click(view, "Remove this account");
    expect(view.queryByRole("button", { name: /^Remove/u })).toBeNull();
  });

  it("opens the accounts and takes the person to a number that is used twice", async () => {
    answers.books = json(
      found({
        preparations: [
          {
            ...decided("abandoned"),
            answers: {
              ...prepared.answers,
              chart: STARTER.map((entry) => ({ ...entry, number: "1000" })),
            },
          },
        ],
      }),
    );
    const view = await section();
    await fill(view);
    click(view, "Save preparation");
    expect(sent).not.toHaveBeenCalled();
    const [link] = view.getAllByRole("link");
    expect(link?.textContent).toBe(
      "Bank account: Another account already has this number.",
    );

    if (link) {
      fireEvent.click(link);
    }

    expect(document.activeElement).toBe(
      inGroup(view, "Bank account").getByLabelText("Number"),
    );
  });

  it("prepares after the preparation the form was opened with, never after a newer one", async () => {
    const view = await section();
    await fill(view);
    answers.books = json(found({ preparations: [decided("abandoned")] }));
    await reread();
    await view.findByText(/Our board agreed\./u);
    answers.write = json(
      { code: "stale", error: BOOKS_CHANGED },
      { status: 409 },
    );
    click(view, "Save preparation");
    await view.findByText("Your preparation wasn’t saved");
    expect(sent.mock.calls[0]?.[1]).toMatchObject({ expectedPreparation: 0 });
    expect(view.getByText(BOOKS_OVERTAKEN)).toBeTruthy();
  });

  it("takes no more accounts at the limit, and says so", async () => {
    const [bank] = STARTER;

    if (!bank) {
      throw new Error("Expected a bank account");
    }

    const extra = (index: number) => ({
      ...bank,
      number: String(7000 + index),
      name: `Bank ${index}`,
    });

    const chart = [
      ...STARTER,
      ...Array.from({ length: CHART_LIMIT - STARTER.length - 1 }, (_, index) =>
        extra(index),
      ),
    ];

    const last = decided("abandoned");
    answers.books = json(
      found({
        preparations: [{ ...last, answers: { ...last.answers, chart } }],
      }),
    );
    const view = await section();
    await prepare(view);
    click(view, "Change numbers and names");
    expect(view.queryByText(BOOKS_REFUSED.chart_too_long)).toBeNull();
    fireEvent.click(
      view.getByRole("button", { name: "Add another account for Expenses" }),
    );
    expect(view.getByText(BOOKS_REFUSED.chart_too_long)).toBeTruthy();
    expect(
      view.queryByRole("button", { name: /^Add another account/u }),
    ).toBeNull();
  }, 60_000);

  it("starts again from the accounts of the preparation that was abandoned", async () => {
    const [bank, ...others] = STARTER;

    if (!bank) {
      throw new Error("No bank account in the fixture");
    }

    answers.books = json(
      found({
        preparations: [
          {
            ...decided("abandoned"),
            answers: {
              ...prepared.answers,
              chart: [{ ...bank, name: "Mission Bank" }, ...others],
            },
          },
        ],
      }),
    );
    const view = await section();
    await prepare(view);
    expect(view.getByText("Mission Bank")).toBeTruthy();
    expect(view.getByText("For: Bank account")).toBeTruthy();
  });

  const openedWithoutBills = async (bankNumber: string) => {
    const [bank, bills, ...others] = STARTER;

    if (!bank || !bills) {
      throw new Error("Expected a bank account and bills in the fixture");
    }

    const last = decided("abandoned");
    const chart = [{ ...bank, number: bankNumber }, ...others];

    answers.books = json(
      found({
        preparations: [{ ...last, answers: { ...last.answers, chart } }],
      }),
    );

    const view = await section();
    await fill(view);
    click(view, "Change numbers and names");

    const value = inGroup(view, bills.name)
      .getByLabelText("Number")
      .getAttribute("value");

    click(view, "Save preparation");

    return { view, value, chart: [...chart, bills] };
  };

  it("adds an account that Asym asks for since the last answers", async () => {
    const { value, chart } = await openedWithoutBills("1099");
    expect(value).toBe("2000");
    await waitFor(() => {
      expect(sent).toHaveBeenCalledOnce();
    });
    expect(sent.mock.calls[0]?.[1]).toMatchObject({ answers: { chart } });
  });

  it("asks for a number of such an account when its usual one is taken", async () => {
    const { view, value } = await openedWithoutBills("2000");
    expect(value).toBe("");
    expect(sent).not.toHaveBeenCalled();
    expect(view.getAllByRole("link")).toHaveLength(1);
  });

  it("shows the approver the accounts, and offers no approval until they load", async () => {
    answers.books = json(found({ canStart: true, preparations: [ready] }));
    answers.chart = unread;
    const view = await section();
    await view.findByText("Your accounts couldn’t load");
    expect(
      view.queryByRole("button", { name: "Approve and start" }),
    ).toBeNull();
    expect(
      view.getByRole("button", { name: "Abandon preparation" }),
    ).toBeTruthy();
    answers.chart = usual.chart;
    click(view, "Try again");
    await view.findByRole("button", { name: "Approve and start" });
    expect(
      view.getByRole("region", { name: "Accounts these books start with" })
        .textContent,
    ).toContain("2000Bills to pay");
  });

  it("prepares nothing while the accounts can't load, and lets the person leave", async () => {
    answers.chart = unread;
    const view = await section();
    click(view, "Prepare books in Asym");
    await view.findByText("Your accounts couldn’t load");
    expect(view.queryByRole("button", { name: "Save preparation" })).toBeNull();
    click(view, "Cancel");
    expect(
      view.getByRole("button", { name: "Prepare books in Asym" }),
    ).toBeTruthy();
  });

  it("says it could not load, claims nothing meanwhile, and loads again on request", async () => {
    answers.books = json({ error: "No" }, { status: 503 });
    const view = await section();
    await expect(
      view.findByText("This section couldn’t load"),
    ).resolves.toBeTruthy();
    expect(view.queryByText("Not managed in Asym")).toBeNull();
    expect(
      within(document.body).getByLabelText("Books: Couldn’t check"),
    ).toBeTruthy();
    answers.books = usual.books;
    click(view, "Try again");
    await expect(view.findByText("Not managed in Asym")).resolves.toBeTruthy();
  });
});
