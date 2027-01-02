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

import {
  BookCheckSection,
  EarlierBookChecks,
  ReportsHeldNotice,
} from "../../../../../apps/admin/app/(app)/accounting/book-check";
import {
  NOTICE,
  WAITS,
  WHO_CAN,
} from "../../../../../apps/admin/app/(app)/accounting/book-check-words";
import { EntryPage } from "../../../../../apps/admin/app/(app)/accounting/entry-page";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import {
  BOOK_CHECK_CHANGED,
  bookFaultSchema,
} from "../../../../../packages/api/src/admin/accounting/book-check-answer";
import type {
  BookCheck,
  BookFinding,
  BookResult,
  EarlierBookCheck,
} from "../../../../../packages/api/src/admin/accounting/book-check-answer";
import { ENTITY } from "./accounting-chart-fixture";

const SHA = "a".repeat(64);

const ENTRY = "eeeeeeee-0000-4000-8000-000000000001";

const result: BookResult = {
  entries: 100_000,
  periodChanges: 3,
  lastEntry: {
    entryId: ENTRY,
    entryDate: "2026-03-10",
    amountCents: 5000,
    postedAt: "2026-04-01T10:00:00Z",
    postedByName: "Ada Finance",
  },
  months: [
    {
      periodStart: "2026-02-01",
      state: "soft_closed",
      entries: 2,
      newest: {
        entryId: ENTRY,
        entryDate: "2026-02-20",
        amountCents: 12_500,
        postedAt: "2026-03-01T10:00:00Z",
      },
    },
    { periodStart: "2026-03-01", state: "open", entries: 0, newest: null },
  ],
  closedMonth: "refuses",
  findings: [],
  findingsTotal: 0,
  settledBefore: 0,
  canPass: true,
};

const finding = (extra: Partial<BookFinding> = {}): BookFinding => ({
  fault: "text_changed",
  canSettle: false,
  entryId: ENTRY,
  entryDate: "2026-02-20",
  amountCents: 12_500,
  releaseId: null,
  postingIntentId: null,
  periodStart: null,
  toState: null,
  guard: null,
  fundId: null,
  decisionId: null,
  ...extra,
});

const broken: BookResult = {
  ...result,
  findings: [finding()],
  findingsTotal: 1,
  canPass: false,
};

const lossy: BookResult = {
  ...result,
  findings: [finding({ fault: "entry_missing", canSettle: true })],
  findingsTotal: 1,
};

const due: BookCheck = {
  legalEntityId: ENTITY,
  state: "native",
  hold: "restore_check_due",
  mayCheck: true,
  progress: {
    sequence: 2,
    entries: 100_000,
    checked: 0,
    lastEntryId: null,
    complete: false,
  },
  result: null,
  earlier: [],
};

const complete = (extra: BookResult = result): BookCheck => ({
  ...due,
  progress: {
    sequence: 2,
    entries: 100_000,
    checked: 100_000,
    lastEntryId: ENTRY,
    complete: true,
  },
  result: { ...extra, resultSha256: SHA },
});

const earlier = (extra: Partial<EarlierBookCheck> = {}): EarlierBookCheck => ({
  ...result,
  sequence: 3,
  ended: "passed",
  reason: "All agrees.",
  recordedAt: "2026-04-02T10:00:00Z",
  recordedByName: "Ada Finance",
  commandId: "aaaaaaaa-0000-4000-8000-000000000000",
  ...extra,
});

const passed = (extra: Partial<EarlierBookCheck> = {}): BookCheck => ({
  ...due,
  hold: null,
  progress: null,
  earlier: [earlier(extra)],
});

const failedCheck: BookCheck = {
  ...due,
  hold: "restore_check_failed",
  progress: {
    sequence: 3,
    entries: 100_000,
    checked: 0,
    lastEntryId: null,
    complete: false,
  },
  earlier: [earlier({ ...broken, ended: "failed", reason: null })],
};

type Answer = () => Promise<Response>;

const json =
  (...answer: Parameters<typeof Response.json>): Answer =>
  () =>
    Promise.resolve(Response.json(...answer));

const lost: Answer = () => Promise.reject(new TypeError("Failed to fetch"));

const sentSchema = z.looseObject({ commandId: z.uuid() });

const sent = vi.fn<(route: string, body: z.infer<typeof sentSchema>) => void>();

interface Served {
  check: BookCheck;
  readable: boolean;
  part: Answer;
  confirm: Answer;
}

const state: Served = {
  check: due,
  readable: true,
  part: lost,
  confirm: lost,
};

const part = (lastEntryId: string, entries: number, more: boolean) =>
  json({
    outcome: "applied",
    legalEntityId: ENTITY,
    sequence: 2,
    lastEntryId,
    entries,
    findings: 0,
    more,
  });

const ended =
  (how: "passed" | "failed", then: BookCheck): Answer =>
  () => {
    state.check = then;

    return json({
      outcome: "applied",
      legalEntityId: ENTITY,
      sequence: 3,
      ended: how,
    })();
  };

let client: QueryClient;

configure({ asyncUtilTimeout: 10_000 });

beforeEach(() => {
  Object.assign(state, {
    check: due,
    readable: true,
    part: lost,
    confirm: lost,
  });
  sent.mockReset();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    if (init?.method !== "POST") {
      return state.readable
        ? json({ state: "found", check: state.check })()
        : lost();
    }

    sent(url, sentSchema.parse(JSON.parse(z.string().parse(init.body))));

    return url.endsWith("/parts") ? state.part() : state.confirm();
  });
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
});

const mount = (what = <BookCheckSection />) =>
  render(<QueryClientProvider client={client}>{what}</QueryClientProvider>);

type View = ReturnType<typeof mount>;

const TITLE = "Check these books";

async function show() {
  const view = mount();
  await view.findByRole("heading", { name: TITLE });

  return view;
}

const click = (view: View, name: string) =>
  fireEvent.click(view.getByRole("button", { name }));

const readAgain = async () => await act(() => client.refetchQueries());

const shownState = () => client.getQueryCache().getAll()[0]?.state.status;

const LOOKED = "I looked at these months.";

const CHECKED = "What did you check?";

const type = (view: View, label: string, value: string) =>
  fireEvent.change(view.getByLabelText(label), { target: { value } });

const confirming = async (label = CHECKED) => {
  const view = await show();
  click(view, "Confirm this check");
  type(view, label, "All agrees.");

  return view;
};

describe("AL-3702: the check of books that came out of a backup", () => {
  it.each(["not_managed", "external"] as const)(
    "says nothing to an organization whose books are %s, also while they are held",
    async (books) => {
      state.check = {
        ...complete({ ...result, entries: 0, months: [], lastEntry: null }),
        state: books,
      };

      const view = mount(
        <>
          <BookCheckSection />
          <ReportsHeldNotice />
        </>,
      );

      await waitFor(() =>
        expect(client.getQueryCache().getAll()[0]?.state.status).toBe(
          "success",
        ),
      );
      expect(view.container.textContent).toBe("");
    },
  );

  it("asks for no look at months when the result lists none", async () => {
    state.check = complete({ ...result, months: [] });
    state.confirm = ended("passed", passed());
    const view = await confirming();
    expect(view.queryByRole("checkbox")).toBeNull();
    click(view, "Confirm the check");
    await view.findByRole("heading", { name: "These books are checked" });
    expect(sent.mock.lastCall?.[1]).toMatchObject({ lookedAtMonths: false });
  });

  it("says what a check can’t see, whether a closed month was tried, and asks for no names", async () => {
    state.check = complete();
    const view = await confirming();
    expect(view.container.textContent).toContain(
      "The newest entries, closes and reopenings may be missing, and Asym can’t tell which. Compare the last entries and the months with your own records.",
    );
    expect(view.container.textContent).toContain(
      "A hard-closed month still refuses entries.",
    );
    expect(view.container.textContent).toContain(
      "Don’t name a donor or a missionary here.",
    );
    cleanup();
    client.clear();
    state.check = complete({ ...result, closedMonth: "none_to_test" });
    const other = await show();
    expect(other.container.textContent).toContain(
      "No month is hard closed yet, so Asym couldn’t test whether a closed month refuses entries.",
    );
  });

  it.each([
    [
      result,
      "Every entry is checked. Look at the months below.",
      "Confirm this check",
    ],
    [
      lossy,
      "Every entry is checked. Something is missing: see the list below.",
      "Confirm this check",
    ],
    [broken, "The check found something wrong.", "Check the books again"],
  ])(
    "tells a screen reader in one standing region how the check ended (%#)",
    async (then, words, next) => {
      state.part = () => {
        state.check = complete(then);

        return part("last", 100_000, false)();
      };

      state.confirm = ended("failed", failedCheck);
      const view = await show();
      const [region] = view.getAllByRole("status");
      expect(region?.textContent).toBe("");
      click(view, "Check the books");
      await view.findByRole("button", { name: next });
      await waitFor(() => expect(region?.textContent).toBe(words));
      expect(region?.isConnected).toBe(true);
    },
  );

  it("says in its own words that a failed check couldn’t be saved", async () => {
    state.check = complete(broken);
    const view = await show();
    click(view, "Finish the check");
    await view.findByText("The check stopped");
    expect(view.container.textContent).toContain(
      "The result couldn’t be saved. Try again.",
    );
    expect(view.container.textContent).not.toContain("confirmed");
  });

  it("says nothing while the books need no check", async () => {
    state.check = { ...due, hold: null, progress: null };
    const view = mount();
    await waitFor(() => expect(client.isFetching()).toBe(0));
    await waitFor(() =>
      expect(client.getQueryCache().getAll()[0]?.state.status).toBe("success"),
    );
    expect(view.container.textContent).toBe("");
  });

  it("names the restore and the move in the notice", () => {
    expect(NOTICE).toBe(
      "The database of these books was restored or moved. Asym checks every entry before anything can be posted.",
    );
  });

  it("says why nothing can be posted and lets the person start", async () => {
    const view = await show();
    expect(view.container.textContent).toContain(NOTICE);
    expect(view.getByRole("button", { name: "Check the books" })).toBeTruthy();
    expect(view.container.textContent).not.toMatch(/restore_check|sequence/u);
  });

  it("tells somebody without the right who can check, and offers no button", async () => {
    state.check = { ...due, mayCheck: false };
    const view = await show();
    expect(view.container.textContent).toContain(NOTICE);
    expect(view.container.textContent).toContain(WHO_CAN);
    expect(view.queryByRole("button")).toBeNull();
  });

  it("checks part after part, counts the entries and then shows the result", async () => {
    const parts = [part(ENTRY, 5000, true), part("last", 95_000, false)];
    const gate = Promise.withResolvers<boolean>();
    state.part = async () => {
      const next = parts.shift() ?? lost;

      if (parts.length === 0) {
        await gate.promise;
        state.check = complete();
      }

      return await next();
    };

    const view = await show();
    click(view, "Check the books");
    await view.findByText("5,000 of 100,000 entries checked");
    expect(view.getByRole("progressbar").getAttribute("aria-valuenow")).toBe(
      "5",
    );
    gate.resolve(true);
    await view.findByRole("button", { name: "Confirm this check" });
    expect(sent.mock.calls).toMatchObject([
      [
        "/api/admin/accounting/book-check/parts",
        { legalEntityId: ENTITY, expectedSequence: 2, afterEntryId: null },
      ],
      [
        "/api/admin/accounting/book-check/parts",
        { expectedSequence: 2, afterEntryId: ENTRY },
      ],
    ]);
    const { textContent } = view.container;
    expect(textContent).toContain(
      "These books hold 100,000 entries and 3 closes and reopenings of months.",
    );
    expect(textContent).toMatch(
      /The last one posted: March 10, 2026, \$50\.00, posted .* by Ada Finance\./u,
    );

    const months = within(
      view.getByRole("list", { name: "Months that aren’t hard closed" }),
    ).getAllByRole("listitem");

    expect(months.map((one) => one.textContent)).toEqual([
      expect.stringMatching(
        /^February 2026Soft closed2 entries\. Newest: February 20, 2026, \$125\.00/u,
      ),
      "March 2026OpenNo entries.",
    ]);
  });

  it("keeps what was checked when the connection is lost, and goes on from there", async () => {
    state.part = () => {
      state.check = {
        ...due,
        progress: {
          sequence: 2,
          entries: 100_000,
          checked: 5000,
          lastEntryId: ENTRY,
          complete: false,
        },
      };

      return lost();
    };

    const view = await show();
    click(view, "Check the books");
    await view.findByText("The check stopped");
    expect(view.container.textContent).toContain(
      "This part didn’t finish. What was checked so far is kept.",
    );
    state.part = () => {
      state.check = complete();

      return part("last", 95_000, false)();
    };

    click(view, "Continue the check");
    await view.findByRole("button", { name: "Confirm this check" });
    expect(sent.mock.lastCall?.[1]).toMatchObject({ afterEntryId: ENTRY });
  });

  it("asks for the months and a reason, sends what was shown, and opens the books", async () => {
    state.check = complete();
    state.confirm = ended("passed", passed());
    const view = await show();
    click(view, "Confirm this check");
    click(view, "Confirm the check");
    expect(sent).not.toHaveBeenCalled();
    expect(view.getByRole("alert").textContent).toContain(
      "Confirm that you looked at the months.",
    );
    fireEvent.click(view.getByRole("checkbox", { name: LOOKED }));
    type(view, CHECKED, "All agrees.");
    click(view, "Confirm the check");
    await view.findByRole("heading", { name: "These books are checked" });
    expect(sent.mock.calls).toMatchObject([
      [
        "/api/admin/accounting/book-check/confirm",
        {
          legalEntityId: ENTITY,
          expectedSequence: 2,
          resultSha256: SHA,
          lookedAtMonths: true,
          settled: false,
          reason: "All agrees.",
        },
      ],
    ]);
    expect(view.container.textContent).toContain("Posting works again");
    expect(view.container.textContent).not.toContain(NOTICE);
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe(
        "These books are checked",
      ),
    );
  });

  it("asks what the team will do about a lost entry before it can be confirmed", async () => {
    state.check = complete(lossy);
    state.confirm = ended("passed", passed(lossy));
    const view = await confirming("What will you do about what is missing?");
    expect(
      view.getByRole("list", { name: "What is missing" }).textContent,
    ).toContain("The audit log names an entry that these books don’t have.");
    fireEvent.click(view.getByRole("checkbox", { name: LOOKED }));
    click(view, "Confirm the check");
    expect(view.getByRole("alert").textContent).toContain(
      "Confirm what your team will do about what is missing.",
    );
    expect(sent).not.toHaveBeenCalled();
    fireEvent.click(
      view.getByRole("checkbox", {
        name: /^Your team will enter these again/u,
      }),
    );
    click(view, "Confirm the check");
    await view.findByRole("heading", { name: "These books are checked" });
    expect(sent.mock.lastCall?.[1]).toMatchObject({ settled: true });
    expect(
      view.getByRole("list", {
        name: "1 entry or close was missing when these books were checked.",
      }).textContent,
    ).toContain(`Entry ${ENTRY}`);
    expect(view.container.textContent).toContain(
      "Enter it again once. This list doesn’t change when you do. It stays under “Earlier checks of these books”, under the books.",
    );
    cleanup();
    const books = mount(<EarlierBookChecks />);
    await books.findByText("Earlier checks of these books");
    expect(books.getByText("What was missing").tagName).toBe("H3");
  });

  it("still names what an earlier check missed when the newest one finds nothing", async () => {
    state.check = complete({ ...result, settledBefore: 3 });
    state.confirm = ended("passed", passed({ settledBefore: 3 }));
    const view = await confirming();

    const words =
      "3 entries or closes from an earlier check were missing too. See “Earlier checks of these books”";

    expect(view.container.textContent).toContain(words);
    fireEvent.click(view.getByRole("checkbox", { name: LOOKED }));
    click(view, "Confirm the check");
    await view.findByRole("heading", { name: "These books are checked" });
    expect(view.container.textContent).toContain(words);
  });

  it("shows the new result and says so when the shown one is no longer true", async () => {
    state.check = complete();
    state.confirm = () => {
      state.check = {
        ...complete({ ...result, entries: 99_999 }),
      };
      state.check.result = {
        ...result,
        entries: 99_999,
        resultSha256: "b".repeat(64),
      };

      return json(
        { code: "stale", error: BOOK_CHECK_CHANGED },
        { status: 409 },
      )();
    };

    const view = await confirming();
    fireEvent.click(view.getByRole("checkbox", { name: LOOKED }));
    click(view, "Confirm the check");
    await view.findByText(BOOK_CHECK_CHANGED);
    expect(view.container.textContent).toContain("99,999 entries");
    expect(
      view.getByRole("checkbox", { name: LOOKED }).getAttribute("aria-checked"),
    ).toBe("false");
  });

  it("asks what is stored after a lost answer", async () => {
    state.check = complete();
    state.confirm = () => {
      state.check = passed({
        commandId: sent.mock.lastCall?.[1].commandId ?? "",
      });

      return lost();
    };

    const view = await confirming();
    fireEvent.click(view.getByRole("checkbox", { name: LOOKED }));
    click(view, "Confirm the check");
    await view.findByRole("heading", { name: "These books are checked" });
    expect(view.queryByRole("alert")).toBeNull();
    expect(sent).toHaveBeenCalledOnce();
    await waitFor(() =>
      expect(view.getAllByRole("status").map((one) => one.textContent)).toEqual(
        ["", "The check was confirmed"],
      ),
    );
    expect(document.activeElement?.textContent).toBe("These books are checked");
    state.check = complete();
    await readAgain();
    await view.findByRole("button", { name: "Confirm this check" });
    expect(view.queryByLabelText(CHECKED)).toBeNull();
    expect(view.container.textContent).not.toContain("The check was confirmed");
  });

  it.each([
    [409, "stale", BOOK_CHECK_CHANGED],
    [422, "books_not_held", "These books don’t need a check any more."],
  ])(
    "still says that a confirmation was refused when somebody else confirmed first (%s)",
    async (status, code, error) => {
      state.check = complete();
      state.confirm = () => {
        state.check = passed();

        return json({ code, error }, { status })();
      };

      const view = await confirming();
      fireEvent.click(view.getByRole("checkbox", { name: LOOKED }));
      click(view, "Confirm the check");
      await view.findByRole("heading", { name: "These books are checked" });
      const alert = await view.findByRole("alert");
      expect(alert.textContent).toContain("The check wasn’t confirmed");
      expect(alert.textContent).toContain(error);
    },
  );

  it("tells the end of a check only while that check stands", async () => {
    state.part = () => {
      state.check = complete();

      return part("last", 100_000, false)();
    };

    const view = await show();
    const [region] = view.getAllByRole("status");
    click(view, "Check the books");
    await waitFor(() =>
      expect(region?.textContent).toContain("Every entry is checked."),
    );
    state.check = due;
    await readAgain();
    await view.findByRole("button", { name: "Check the books" });
    expect(region?.textContent).toBe("");
  });

  it("doesn’t show the old failure as the last one once a new check can pass", async () => {
    state.check = { ...failedCheck, result: complete().result };
    const view = await show();
    expect(
      view.getByRole("button", { name: "Confirm this check" }),
    ).toBeTruthy();
    expect(view.container.textContent).not.toContain(
      "The last check found something wrong",
    );
    expect(view.getByText("Earlier checks of these books")).toBeTruthy();
    expect(view.container.textContent).toContain("What is wrong");
  });

  it("says nothing about a check when the books of an organization outside Asym can’t be read again", async () => {
    state.check = { ...due, state: "external", hold: null, progress: null };
    const view = mount();
    await waitFor(() => expect(shownState()).toBe("success"));
    state.readable = false;
    await readAgain();
    await waitFor(() => expect(shownState()).toBe("error"));
    expect(view.container.textContent).toBe("");
  });

  it("doesn’t call a check old that these books never needed", async () => {
    state.check = { ...due, hold: null, progress: null };
    const view = mount();
    await waitFor(() => expect(shownState()).toBe("success"));
    state.readable = false;
    await readAgain();
    await view.findByText("Whether these books need a check couldn’t be read");
    expect(view.container.textContent).not.toContain("This check may be old");
  });

  it("says that the confirmation was saved when only the page couldn’t read it again", async () => {
    state.check = complete();
    state.confirm = () => {
      state.readable = false;

      return ended("passed", passed())();
    };

    const view = await confirming();
    fireEvent.click(view.getByRole("checkbox", { name: LOOKED }));
    click(view, "Confirm the check");
    await view.findByText("The check was confirmed");
    expect(view.container.textContent).toContain(
      "This page couldn’t load the change",
    );
    expect(view.container.textContent).toContain("This check may be old");
    expect(
      view.getAllByRole("button").map(({ textContent }) => textContent),
    ).toEqual(["Try again"]);
    state.readable = true;
    click(view, "Try again");
    await view.findByRole("heading", { name: "These books are checked" });
  });

  it("keeps a result nobody may accept by itself, and says who has to repair the books", async () => {
    state.part = () => {
      state.check = complete(broken);

      return part("last", 100_000, false)();
    };

    state.confirm = ended("failed", failedCheck);
    const view = await show();
    click(view, "Check the books");
    await view.findByText("The last check found something wrong");
    expect(sent.mock.lastCall).toMatchObject([
      "/api/admin/accounting/book-check/confirm",
      {
        resultSha256: SHA,
        lookedAtMonths: false,
        settled: false,
        reason: null,
      },
    ]);
    expect(view.container.textContent).toContain(
      "Something about these books or their protection isn’t right.",
    );

    const list = view.getByRole("list", {
      name: "Send this list to the operator of Asym",
    });

    expect(list.textContent).toBe(
      `February 20, 2026 · $125.00The stored entry isn’t the one that was posted.Entry ${ENTRY}`,
    );
    expect(view.queryByRole("button", { name: /^Confirm/u })).toBeNull();
    expect(
      view.getByRole("button", { name: "Check the books again" }),
    ).toBeTruthy();
  });

  it.each([
    ["source_differs", "This entry doesn’t match what it was posted from."],
    [
      "terms_decision_differs",
      "The decision about the donor’s terms that this entry names is missing or says something else.",
    ],
    [
      "source_entry_missing",
      "The audit log names a posted entry that these books don’t have, and it wasn’t entered by hand.",
    ],
  ] as const)(
    "says what is wrong without naming a gift (%s)",
    async (fault, words) => {
      state.check = complete({ ...broken, findings: [finding({ fault })] });
      const view = await show();
      expect(
        view.getByRole("list", { name: "What is wrong" }).textContent,
      ).toContain(words);
    },
  );

  it("names a decision that differs by its Fund and its own ID", async () => {
    state.check = complete({
      ...broken,
      findings: [
        finding({
          fault: "terms_decision_differs",
          entryId: null,
          entryDate: null,
          amountCents: null,
          fundId: "0d7f3c5e-1111-4222-8333-944455556666",
          decisionId: "7a1b2c3d-1111-4222-8333-944455556666",
        }),
      ],
    });
    const view = await show();
    expect(view.getByRole("list", { name: "What is wrong" }).textContent).toBe(
      [
        "This saved decision about the donor’s terms doesn’t match the audit log or the donor’s words.",
        "Fund 0d7f3c5e-1111-4222-8333-944455556666",
        "Decision 7a1b2c3d-1111-4222-8333-944455556666",
      ].join(""),
    );
  });

  it("offers no confirmation of a result that can’t pass, also before the failure is kept", async () => {
    state.check = complete(broken);
    const view = await show();
    expect(view.getByRole("list", { name: "What is wrong" })).toBeTruthy();
    expect(
      view.queryByRole("button", { name: "Confirm this check" }),
    ).toBeNull();
    expect(view.getByRole("button", { name: "Finish the check" })).toBeTruthy();
  });

  it("has one plain sentence for every kind of fault, without its code", async () => {
    state.check = {
      ...failedCheck,
      earlier: [
        earlier({
          ...broken,
          ended: "failed",
          findings: bookFaultSchema.options.map((fault) =>
            finding({
              fault,
              entryId: fault === "guard_missing" ? null : ENTRY,
            }),
          ),
          findingsTotal: 60,
        }),
      ],
    };

    const view = await show();

    const list = view.getByRole("list", {
      name: "Send this list to the operator of Asym",
    });

    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(bookFaultSchema.options.length);

    for (const item of items) {
      expect(item.textContent).toMatch(/\$125\.00[A-Z][^_]+\./u);
    }

    expect(view.container.textContent).toContain(
      `And ${60 - bookFaultSchema.options.length} more.`,
    );
  });

  it("keeps an earlier result readable once the books are open", async () => {
    state.check = { ...passed(), earlier: [earlier(), ...failedCheck.earlier] };
    const view = mount(<EarlierBookChecks />);
    await view.findByText("Earlier checks of these books");
    expect(view.container.textContent).toMatch(
      /Confirmed .* by Ada FinanceWhy: All agrees\./u,
    );
    expect(view.container.textContent).toMatch(/Found something wrong .*Ada/u);
  });

  it("offers to try again when it couldn’t be read", async () => {
    state.readable = false;
    const view = mount();
    await view.findByText("Whether these books need a check couldn’t be read");
    state.readable = true;
    click(view, "Try again");
    await expect(
      view.findByRole("heading", { name: TITLE }),
    ).resolves.toBeDefined();
  });
});

describe("AL-3702: what waits while the books need a check", () => {
  it("shows the same notice above the reports with the way to the check", async () => {
    const view = mount(<ReportsHeldNotice />);
    await view.findByText(NOTICE);
    expect(
      view.getByRole("link", { name: "Go to the check" }).getAttribute("href"),
    ).toBe("/accounting");
  });

  it("says above the reports that the check couldn’t be read, and reads it again", async () => {
    state.readable = false;
    const view = mount(<ReportsHeldNotice />);
    await view.findByText("Whether these books need a check couldn’t be read");
    state.readable = true;
    click(view, "Try again");
    await expect(view.findByText(NOTICE)).resolves.toBeDefined();
  });

  it("warns above the reports once a check found something wrong", async () => {
    state.check = failedCheck;
    const view = mount(<ReportsHeldNotice />);
    await view.findByText(
      "The last check found something wrong in these books, so these figures may be wrong.",
    );
    expect(view.container.textContent).not.toContain(NOTICE);
  });

  it("keeps an entry readable and says why its corrections wait", async () => {
    vi.stubGlobal("fetch", (url: string) =>
      url.includes("book-check")
        ? json({ state: "found", check: due })()
        : json({
            entry: {
              entryId: ENTRY,
              origin: "by_hand",
              entryKind: "ordinary",
              entryDate: "2026-02-20",
              amountCents: 0,
              reason: "Rent.",
              reference: null,
              correction: null,
              correctsEntryId: null,
              correctedBy: null,
              postedAt: "2026-03-01T10:00:00Z",
              postedByName: "Ada Finance",
              source: null,
              lines: [],
              funds: [],
              legalEntityId: ENTITY,
              contentSha256: SHA,
            },
          })(),
    );
    const onCorrect = vi.fn<() => void>();

    const view = mount(
      <EntryPage
        legalEntityId={ENTITY}
        entryId={ENTRY}
        canManage
        onOpen={() => undefined}
        onCorrect={onCorrect}
        onBack={() => undefined}
      />,
    );

    await view.findByText(WAITS);
    const button = view.getByRole("button", { name: "Reverse entry" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(
      document.querySelector(
        `[id="${button.getAttribute("aria-describedby")}"]`,
      )?.textContent,
    ).toBe(WAITS);
    fireEvent.click(button);
    expect(onCorrect).not.toHaveBeenCalled();
  });
});
