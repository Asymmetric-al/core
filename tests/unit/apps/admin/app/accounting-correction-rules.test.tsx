// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { CorrectionRules } from "../../../../../apps/admin/app/(app)/accounting/correction-rules";
import { outcomeInWords } from "../../../../../apps/admin/app/(app)/accounting/correction-rules-words";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import {
  CORRECTION_REASONS,
  correctionChoicesSchema,
} from "../../../../../packages/api/src/admin/accounting/corrections-answer";
import type {
  CorrectionChoices,
  CorrectionOutcome,
} from "../../../../../packages/api/src/admin/accounting/corrections-answer";

const ENTITY = "aaaaaaaa-0000-4000-8000-00000000000a";

const FIRST_OPEN: CorrectionChoices = {
  hardClosedMonth: "first_open_month",
  beforeOpening: "accountant_decides",
};

const ACCOUNTANT: CorrectionChoices = {
  hardClosedMonth: "accountant_decides",
  beforeOpening: "accountant_decides",
};

const ACCEPTANCE = "We confirm these rules for later events.";

const HARD_CLOSED = /month it belongs to is hard closed/u;

const BEFORE = /from before your books began in Asym/u;

const FIRST_OPEN_WORDS = "Book it in the first open month";

const ACCOUNTANT_WORDS = "Leave it to our accountant each time";

const digestOf = (choices: CorrectionChoices) =>
  createHash("sha256").update(JSON.stringify(choices)).digest("hex");

const rules = (choices: CorrectionChoices) => ({
  choices,
  acceptance: ACCEPTANCE,
  contentSha256: digestOf(choices),
});

const outcome = (given: Partial<CorrectionOutcome>): CorrectionOutcome => ({
  status: "accountant",
  because: "policy_names_no_treatment",
  treatments: [],
  recommended: null,
  firstOpenMonth: null,
  accountingEffectiveDate: null,
  ...given,
});

const hardClosed = (choices: CorrectionChoices | null) =>
  choices &&
  (choices.hardClosedMonth === "first_open_month"
    ? outcome({
        status: "recommended",
        because: "own_month_takes_nothing",
        treatments: ["first_open_month"],
        recommended: "first_open_month",
        firstOpenMonth: "2026-11-01",
        accountingEffectiveDate: "2026-11-01",
      })
    : outcome({}));

interface Stored {
  choices: CorrectionChoices;
  reason: string | null;
}

const server = {
  versions: new Array<Stored>(),
  readable: true,
  started: true,
  askedReadable: true,
  write: (): Response | null => null,
};

const commandSchema = z.strictObject({
  legalEntityId: z.string(),
  choices: correctionChoicesSchema,
  expectedVersion: z.number(),
  contentSha256: z.string(),
  accepted: z.literal(true),
  reason: z.string().nullable(),
  commandId: z.uuid(),
});

const sent: z.infer<typeof commandSchema>[] = [];

function answer(search: URLSearchParams) {
  const asked = correctionChoicesSchema.safeParse(Object.fromEntries(search));
  const current = server.versions.at(-1)?.choices ?? null;
  const proposed = asked.data ?? current;

  return Response.json({
    state: "found",
    setup: {
      legalEntityId: ENTITY,
      version: server.versions.length,
      proposed: proposed && rules(proposed),
      versions: server.versions
        .map(({ choices, reason }, index) => ({
          ...rules(choices),
          version: index + 1,
          reason,
          effectiveFrom: `2026-12-2${index}T10:00:00Z`,
          confirmedByName: "Ada Finance",
        }))
        .toReversed(),
      preview: server.started
        ? [
            {
              example: "refund_hard_closed",
              happenedOn: "2026-09-30",
              active: hardClosed(current),
              proposed: hardClosed(proposed),
            },
          ]
        : [],
    },
  });
}

function store(body: z.infer<typeof commandSchema>) {
  server.versions.push({ choices: body.choices, reason: body.reason });

  return Response.json({
    outcome: "applied",
    legalEntityId: ENTITY,
    version: server.versions.length,
    effectiveFrom: "2026-12-23T10:00:00Z",
  });
}

function dropFocusAsBrowsersDo() {
  const other = document.createElement("input");
  document.body.append(other);
  other.focus();
  other.remove();
}

let client: QueryClient;

beforeEach(() => {
  server.versions = [];
  server.readable = true;
  server.started = true;
  server.askedReadable = true;
  server.write = () => null;
  sent.length = 0;
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const address = new URL(url, "https://admin.example.test");

    if (address.pathname !== "/api/admin/accounting/policy/corrections") {
      throw new Error(`Unexpected request ${url}`);
    }

    if (init?.method === "POST") {
      const body = commandSchema.parse(JSON.parse(z.string().parse(init.body)));
      sent.push(body);

      await vi.waitUntil(
        () =>
          document.querySelector("[type=submit]")?.textContent ===
          "Confirming…",
      );
      dropFocusAsBrowsersDo();

      return server.write() ?? store(body);
    }

    const readable =
      server.readable &&
      (server.askedReadable || address.searchParams.size === 0);

    return readable
      ? answer(address.searchParams)
      : Response.json({ error: "Not now." }, { status: 503 });
  });
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
});

const show = (canConfirm = true) =>
  render(
    <QueryClientProvider client={client}>
      <CorrectionRules canConfirm={canConfirm} />
    </QueryClientProvider>,
  );

type View = ReturnType<typeof show>;

const confirmButton = async (view: View) =>
  await view.findByRole("button", { name: "Confirm rules" });

const choose = (view: View, group: RegExp, name: string) =>
  fireEvent.click(
    within(view.getByRole("radiogroup", { name: group })).getByRole("radio", {
      name,
    }),
  );

async function press(view: View) {
  const confirm = await confirmButton(view);
  confirm.focus();
  fireEvent.click(confirm);
}

const button = (view: View) =>
  view.getByRole("button", { name: "Confirm rules" });

const settled = (view: View) =>
  waitFor(() => {
    expect(document.activeElement?.textContent).toBe(
      "When something changes later",
    );
    expect(view.getByText("The rules are confirmed")).toBeTruthy();
  });

async function answerBoth(view: View) {
  await confirmButton(view);
  choose(view, HARD_CLOSED, FIRST_OPEN_WORDS);
  choose(view, BEFORE, ACCOUNTANT_WORDS);

  return await view.findByRole("checkbox", { name: ACCEPTANCE });
}

describe("AL-1090: the correction rules on the Accounting page", () => {
  it("says what always holds, what follows the rules by now and what doesn’t yet, and chooses nothing for the person", async () => {
    const view = show();
    await confirmButton(view);
    expect(view.getByText("Not confirmed yet")).toBeTruthy();
    expect(
      view.getByText(/Review them with your accountant/u).textContent,
    ).toContain(
      "Refunds and failed refunds follow these rules when you release them. Lost disputes, corrected gifts and late gifts aren’t recorded in your books yet.",
    );

    for (const words of [
      "It goes into your books on its own date.",
      "It waits until finance staff or an administrator lets it into the month. A correction of your own rules or accounts needs a reason too.",
      "Nothing crosses into a later fiscal year by itself. A person decides each time and says why.",
      "Your accountant always decides. Asym never judges whether an error matters.",
    ]) {
      expect(view.getByText(words)).toBeTruthy();
    }

    for (const radio of view.getAllByRole("radio")) {
      expect(radio.getAttribute("aria-checked")).toBe("false");
    }

    expect(view.getAllByRole("radio")).toHaveLength(6);
    expect(view.queryByRole("checkbox")).toBeNull();
    expect(view.container.textContent).not.toMatch(
      /_month|treatment|materiality|digest|phase|provider/iu,
    );
  });

  it("links each unanswered question from the summary, by keyboard, and sends nothing", async () => {
    const view = show();
    fireEvent.click(await confirmButton(view));
    await view.findByText("Can’t be confirmed yet");
    await waitFor(() =>
      expect(document.activeElement).toBe(view.getByRole("alert")),
    );

    for (const [link, group] of [
      [/^The month is hard closed: Choose/u, HARD_CLOSED],
      [/^It’s from before your books began: Choose/u, BEFORE],
    ] as const) {
      fireEvent.click(view.getByRole("link", { name: link }));
      const radios = view.getByRole("radiogroup", { name: group });
      expect(radios.contains(document.activeElement)).toBe(true);
      expect(radios.getAttribute("aria-invalid")).toBe("true");
      const described = radios.getAttribute("aria-describedby") ?? "";
      expect(document.querySelector(`[id="${described}"]`)?.textContent).toBe(
        "Choose what should happen.",
      );
    }

    expect(sent).toEqual([]);
  });

  it("shows what the evaluator says once both questions have an answer, and sends what was shown", async () => {
    const view = show();
    const box = await answerBoth(view);
    const example = view.getByText(/A refund in a hard closed month, dated/u);
    expect(example.textContent).toContain("September 30, 2026");
    expect(
      view.getByText(
        "Goes into your books on November 1, 2026, the first day of the first open month.",
      ),
    ).toBeTruthy();
    expect(view.queryByText("With your rules")).toBeNull();
    fireEvent.click(await confirmButton(view));
    fireEvent.click(await view.findByRole("link", { name: /Tick the box/u }));
    expect(document.activeElement).toBe(box);
    expect(sent).toEqual([]);
    fireEvent.click(box);
    fireEvent.click(await confirmButton(view));
    await view.findByText("Confirmed");
    expect(sent).toMatchObject([
      {
        legalEntityId: ENTITY,
        choices: FIRST_OPEN,
        expectedVersion: 0,
        contentSha256: digestOf(FIRST_OPEN),
        reason: null,
      },
    ]);
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe(
        "When something changes later",
      ),
    );
    expect(view.queryByRole("button", { name: "Confirm rules" })).toBeNull();
    expect(view.getByText("The rules are confirmed")).toBeTruthy();
  });

  it("puts the confirmed and the proposed answer beside each other, clears the tick, and asks why", async () => {
    server.versions = [{ choices: FIRST_OPEN, reason: null }];
    const view = show();
    fireEvent.click(await view.findByRole("button", { name: "Change rules" }));
    fireEvent.click(await view.findByRole("checkbox", { name: ACCEPTANCE }));
    choose(view, HARD_CLOSED, ACCOUNTANT_WORDS);
    await view.findByText("Your accountant decides.");
    expect(
      view
        .getByRole("checkbox", { name: ACCEPTANCE })
        .getAttribute("aria-checked"),
    ).toBe("false");
    const now = view.getByText("With your rules").parentElement;

    const then = view.getByText(
      "With the rules you’re confirming",
    ).parentElement;

    expect(now?.textContent).toContain("November 1, 2026");
    expect(then?.textContent).toContain("Your accountant decides.");
    expect(now?.parentElement).toBe(then?.parentElement);
    expect(
      view.getByText(
        `The month is hard closed: from “${FIRST_OPEN_WORDS}” to “${ACCOUNTANT_WORDS}”.`,
      ),
    ).toBeTruthy();
    fireEvent.click(view.getByRole("checkbox", { name: ACCEPTANCE }));
    fireEvent.click(await confirmButton(view));
    fireEvent.click(
      await view.findByRole("link", { name: "Say why the rules change." }),
    );
    const reason = view.getByLabelText("Why are the rules changing?");
    expect(document.activeElement).toBe(reason);
    fireEvent.change(reason, { target: { value: " New accountant " } });
    fireEvent.click(await confirmButton(view));
    const earlier = await view.findByRole("list", { name: "Earlier versions" });
    expect(earlier.textContent).toContain("Version 1");
    expect(sent).toMatchObject([
      { choices: ACCOUNTANT, expectedVersion: 1, reason: "New accountant" },
    ]);
    expect(view.getByText("Why it changed: New accountant")).toBeTruthy();
  });

  it("shows the newer rules when somebody else confirmed first", async () => {
    server.write = () => {
      server.versions = [{ choices: ACCOUNTANT, reason: null }];

      return Response.json(
        { code: "stale", error: "The rules changed.", currentVersion: 1 },
        { status: 409 },
      );
    };

    const view = show();
    fireEvent.click(await answerBoth(view));
    fireEvent.click(await confirmButton(view));
    await view.findByText("The rules weren’t confirmed");
    expect(view.getByText("The rules changed.")).toBeTruthy();
    await view.findByText("Confirmed");
    expect(view.queryByRole("button", { name: "Confirm rules" })).toBeNull();
    expect(view.getByRole("button", { name: "Change rules" })).toBeTruthy();
  });

  it("doesn't offer the step again when it was saved but the page can't be read", async () => {
    server.write = () => {
      server.readable = false;

      return null;
    };

    const view = show();
    fireEvent.click(await answerBoth(view));
    fireEvent.click(await confirmButton(view));
    await view.findByText(
      "This page couldn’t load the change, so what you see below is older.",
    );
    expect(view.queryByRole("button", { name: "Confirm rules" })).toBeNull();
    expect(view.queryByRole("button", { name: "Change rules" })).toBeNull();
    server.readable = true;
    fireEvent.click(view.getByRole("button", { name: "Try again" }));
    await view.findByText("Confirmed");
    expect(sent).toHaveLength(1);
  });

  it("sends the same request again after an unknown outcome", async () => {
    server.write = () => Response.json({ error: "Gone" }, { status: 503 });
    const view = show();
    fireEvent.click(await answerBoth(view));
    await press(view);
    await view.findByText("No answer came back");
    await waitFor(() => expect(document.activeElement).toBe(button(view)));
    server.write = () => null;
    fireEvent.click(await confirmButton(view));
    await view.findByText("Confirmed");
    expect(sent).toHaveLength(2);
    expect(sent[1]?.commandId).toBe(sent[0]?.commandId);
  });

  it("finds out by itself that an unanswered confirmation was made", async () => {
    server.write = () => {
      const body = sent.at(-1);

      if (body) {
        store(body);
      }

      return Response.json({ error: "Gone" }, { status: 503 });
    };

    const view = show();
    fireEvent.click(await answerBoth(view));
    await press(view);
    await view.findByRole("button", { name: "Change rules" });
    await settled(view);
    expect(view.queryByRole("button", { name: "Confirm rules" })).toBeNull();
    expect(view.queryByText("No answer came back")).toBeNull();
    server.write = () => {
      const body = sent.at(-1);

      if (body) {
        store(body);
      }

      return Response.json({ error: "Gone" }, { status: 503 });
    };

    fireEvent.click(view.getByRole("button", { name: "Change rules" }));
    choose(view, HARD_CLOSED, ACCOUNTANT_WORDS);
    fireEvent.change(view.getByLabelText("Why are the rules changing?"), {
      target: { value: "New accountant" },
    });
    fireEvent.click(await view.findByRole("checkbox", { name: ACCEPTANCE }));
    await press(view);
    await view.findByRole("list", { name: "Earlier versions" });
    await view.findByRole("button", { name: "Change rules" });
    await settled(view);
    expect(sent).toHaveLength(2);
  });

  it("finds a lost confirmation when the page is read again, and keeps other answers apart from it", async () => {
    server.write = () => {
      const body = sent.at(-1);

      if (body) {
        store(body);
        server.versions.pop();
      }

      return Response.json({ error: "Gone" }, { status: 503 });
    };

    const view = show();
    fireEvent.click(await answerBoth(view));
    await press(view);
    await view.findByText("No answer came back");
    choose(view, HARD_CLOSED, ACCOUNTANT_WORDS);
    server.versions = [{ choices: FIRST_OPEN, reason: null }];
    await act(() =>
      client.invalidateQueries({ queryKey: ["admin", "accounting"] }),
    );
    await view.findByText(/^Your first answers were confirmed\./u);
    expect(view.queryByText("No answer came back")).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "Keep current rules" }));
    expect(view.getByRole("button", { name: "Change rules" })).toBeTruthy();
    expect(view.getByText(`${FIRST_OPEN_WORDS}.`)).toBeTruthy();
  });

  it("keeps the focus on the button after a refusal", async () => {
    server.write = () =>
      Response.json({ error: "Not possible now." }, { status: 422 });
    const view = show();
    fireEvent.click(await answerBoth(view));
    await press(view);
    await view.findByText("The rules weren’t confirmed");
    await waitFor(() => expect(document.activeElement).toBe(button(view)));
  });

  it("offers to try again when the examples can't load, and confirms nothing meanwhile", async () => {
    server.askedReadable = false;
    const view = show();
    await confirmButton(view);
    choose(view, HARD_CLOSED, FIRST_OPEN_WORDS);
    choose(view, BEFORE, ACCOUNTANT_WORDS);
    await view.findByText("These rules couldn’t load");
    fireEvent.click(await confirmButton(view));
    expect(sent).toEqual([]);
    server.askedReadable = true;
    fireEvent.click(view.getByRole("button", { name: "Try again" }));
    await view.findByRole("checkbox", { name: ACCEPTANCE });
  });

  it("says when the examples will come before the books have started", async () => {
    server.started = false;
    const view = show();
    await answerBoth(view);
    expect(
      view.getByText(
        "Examples appear here once your books in Asym have started.",
      ),
    ).toBeTruthy();
  });

  it("shows a person who can only look the rules and who can confirm them", async () => {
    server.versions = [{ choices: FIRST_OPEN, reason: null }];
    const view = show(false);
    await view.findByText("Confirmed");
    expect(view.getByText(`${FIRST_OPEN_WORDS}.`)).toBeTruthy();
    expect(view.getByText("With your rules")).toBeTruthy();
    expect(view.queryByText("With the rules you’re confirming")).toBeNull();
    expect(
      view.getByText(
        "Finance staff and administrators of this organization can change these rules.",
      ),
    ).toBeTruthy();
    expect(view.queryByRole("button")).toBeNull();
  });

  it("asks a person who can only look nothing before there are rules", async () => {
    const view = show(false);
    await view.findByText("Not confirmed yet");
    expect(
      view.getByText(
        "Finance staff and administrators of this organization can confirm these rules.",
      ),
    ).toBeTruthy();
    expect(view.queryByRole("radio")).toBeNull();
    expect(view.queryByRole("button")).toBeNull();
  });

  it("keeps the current rules when the person changes nothing", async () => {
    server.versions = [{ choices: FIRST_OPEN, reason: null }];
    const view = show();
    fireEvent.click(await view.findByRole("button", { name: "Change rules" }));
    fireEvent.click(
      await view.findByRole("button", { name: "Keep current rules" }),
    );
    expect(view.getByRole("button", { name: "Change rules" })).toBeTruthy();
    expect(document.activeElement?.textContent).toBe(
      "When something changes later",
    );
    expect(sent).toEqual([]);
  });

  it("has different words for every answer, with the reopening only where it's possible", () => {
    const names = { day: (on: string) => on, month: (on: string) => on };

    const said = CORRECTION_REASONS.map((because) =>
      outcomeInWords(
        outcome({
          because,
          firstOpenMonth: "2026-11-01",
          accountingEffectiveDate: "2026-11-01",
        }),
        names,
      ),
    );

    expect(new Set(said).size).toBe(CORRECTION_REASONS.length);

    const later = (treatments: CorrectionOutcome["treatments"]) =>
      outcomeInWords(
        outcome({
          because: "later_fiscal_year",
          treatments,
          recommended: "first_open_month",
          firstOpenMonth: "2026-11-01",
        }),
        names,
      );

    expect(later(["first_open_month"])).not.toContain("Reopening");
    expect(later(["first_open_month"])).toContain(
      "Booking it there is suggested.",
    );
    expect(later(["first_open_month", "reopen_own_month"])).toContain(
      "Reopening its own month is possible too.",
    );
  });
});
