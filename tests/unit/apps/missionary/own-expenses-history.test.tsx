// @vitest-environment jsdom

import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import ExpensesPage from "../../../../apps/missionary/app/expenses/page-client";
import { AppShell } from "../../../../apps/missionary/components/app-shell";
import type { OwnExpense } from "@asym/api/field-accounts/expenses/claim-answer";
import {
  CHOICE,
  STORED,
  SENT,
  RESUBMITTED,
  CORRECTION,
  HIDDEN,
  APPROVED,
  found,
  historyResponse,
  saved,
  mount,
  type,
  press,
  world,
  freshOwnExpensesPage,
} from "./own-expenses-harness";

freshOwnExpensesPage();

describe("expense history during a rolling deployment (AL-1185)", () => {
  it("still reads earlier submissions, empty lists and unavailable pages on an older deployment", async () => {
    const sent = { version: 1, sentAt: SENT.sentAt, decision: null };
    world.answer = found([{ ...CORRECTION, sent }]);
    world.entry = () =>
      Response.json(
        world.answer.state === "found" ? { state: "offered" } : world.answer,
      );
    world.history = () => Response.json(world.answer);
    mount();
    await screen.findByText("Unsent $137.42");
    expect(screen.getByText(/^Last sent on/u)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Put away" })).toBeNull();

    world.answer = found([]);
    await world.client.invalidateQueries();
    await screen.findByText(/haven’t written down an expense/iu);

    world.answer = { state: "not_found" };
    await world.client.invalidateQueries();
    await screen.findByRole("heading", { name: "Page not found" });
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(world.commands).toEqual([]);
  });

  it("checks an unacknowledged direct visit before showing a missing page", async () => {
    const check = Promise.withResolvers<Response>();
    world.entry = () => check.promise;
    world.history = () => Response.json({ state: "not_found" });
    mount();
    await waitFor(() => expect(world.entryList).toBe("history"));
    expect(screen.getByText("Loading this page")).toBeTruthy();
    expect(screen.queryByText("Page not found")).toBeNull();
    check.resolve(historyResponse({ state: "offered" }));

    await screen.findByText(/couldn’t load your full expense history/iu);
    expect(screen.queryByText("Page not found")).toBeNull();
    expect(world.commands).toEqual([]);
  });

  it.each([200, 401, 403, 404])(
    "withdraws an older list when the entry check refuses access (HTTP %i)",
    async (status) => {
      world.history = () => Response.json(found([STORED]));
      world.entry = () => Response.json({ state: "not_found" }, { status });
      mount();
      await screen.findByRole("heading", { name: "Page not found" });
      expect(screen.queryByText("Corner Hardware")).toBeNull();
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      expect(world.commands).toEqual([]);
    },
  );

  it("waits for a slower menu check before accepting an older API’s empty list", async () => {
    const check = Promise.withResolvers<Response>();
    world.entry = () => check.promise;
    world.history = () => Response.json(found([]));
    mount(
      <AppShell role="missionary">
        <ExpensesPage />
      </AppShell>,
    );
    await waitFor(() => expect(world.requestedViews).toContain("history"));
    check.resolve(historyResponse({ state: "offered" }));

    await screen.findByText(/couldn’t load your full expense history/iu);
    expect(screen.queryByText(/haven’t written down/iu)).toBeNull();
    expect(
      world.requestedViews.filter((view) => view === "entry"),
    ).toHaveLength(1);
  });

  it("rechecks a legacy result when a later menu refresh first offers the full history", async () => {
    world.entry = () => Response.json({ state: "not_found" });
    world.history = () => Response.json({ state: "not_found" });
    mount(
      <AppShell role="missionary">
        <ExpensesPage />
      </AppShell>,
    );
    await screen.findByRole("heading", { name: "Page not found" });

    world.entry = () => historyResponse({ state: "offered" });
    await world.client.invalidateQueries({
      queryKey: ["missionary", "own-expenses", "entry"],
    });

    await screen.findByRole("link", { name: "Expenses" });
    await screen.findByText(/couldn’t load your full expense history/iu);
    expect(screen.queryByText("Page not found")).toBeNull();
    expect(world.commands).toEqual([]);
  });

  it("keeps the page anonymous when the updated menu and the older list both refuse it", async () => {
    world.answer = { state: "not_found" };
    world.history = () => Response.json(world.answer);
    mount(<AppShell role="missionary">{null}</AppShell>);
    await waitFor(() =>
      expect(
        world.client.getQueryState(["missionary", "own-expenses", "entry"])
          ?.status,
      ).toBe("success"),
    );
    const { container } = mount();
    await screen.findByRole("heading", { name: "Page not found" });
    expect(container.textContent).not.toMatch(/expens/iu);
    expect(screen.queryByRole("link", { name: "Expenses" })).toBeNull();
  });

  it.each(["not_found", "empty"])(
    "rejects a filtered %s response after an offer and recovers the correction on retry",
    async (filtered) => {
      world.answer = found([{ ...CORRECTION, sent: HIDDEN }], []);
      const current = world.history;
      world.history = () =>
        Response.json(
          filtered === "empty" ? found([]) : { state: "not_found" },
        );
      mount(<AppShell role="missionary">{null}</AppShell>);
      await screen.findByRole("link", { name: "Expenses" });
      mount();

      await screen.findByText(/couldn’t load your full expense history/iu);
      expect(
        screen.queryByText(/page not found|haven’t written down/iu),
      ).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Add an expense" }),
      ).toBeNull();

      world.history = current;
      press("Try again");
      await screen.findByText("Unsent $137.42");
      expect(screen.getByText(/last submission.*unavailable/iu)).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      expect(world.commands).toEqual([]);
    },
  );
});

describe("reading older expenses (AL-1185)", () => {
  const south = {
    ...CHOICE,
    supportAssignmentId: "s2",
    label: "Work in the south",
  };

  const corrected: OwnExpense = {
    ...CORRECTION,
    supportAssignmentId: south.supportAssignmentId,
    label: south.label,
    sent: {
      ...SENT,
      amountMinor: 17_342,
      decision: {
        disposition: "needs_information",
        note: "Which shop in the north?",
        decidedAt: "2026-12-27T11:00:00Z",
        owedMinor: null,
      },
    },
  };

  const earlier = {
    ...STORED,
    claimId: "c2",
    merchant: "Night Bus",
    supportAssignmentId: south.supportAssignmentId,
    label: south.label,
  };

  const cached = () =>
    JSON.stringify(
      world.client.getQueryData(["missionary", "own-expenses", "list"]),
    );

  const approvedExpenses = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      ...CORRECTION,
      claimId: `approved-${index}`,
      merchant: `Shop ${index}`,
      sent: APPROVED,
    }));

  const bothAssignments = "a".repeat(32);

  const southOnly = "b".repeat(32);

  async function editBeforeRefresh(expense: OwnExpense) {
    world.answer = found([expense]);
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Change" }));
    type("Amount in USD", "149.71");
    const save = screen.getByRole("button", { name: "Save and check" });
    save.focus();

    world.answer = { ...found([earlier]), hasMore: true };

    return save;
  }

  it.each(["older", "current"])(
    "discards pages from different API versions when the first is %s and retries from the start",
    async (first) => {
      world.answer = { ...found([STORED]), hasMore: true };
      const next = found([{ ...earlier, sent: HIDDEN, version: 2 }]);

      if (first === "older") {
        world.entry = () => Response.json({ state: "offered" });
        world.history = () => Response.json(world.answer);
        world.older = () => historyResponse(next);
      } else {
        world.older = () => Response.json({ state: "not_found" });
      }

      mount();
      await screen.findByText("Corner Hardware");
      press("Show older expenses");
      await screen.findByText(/couldn’t load your full expense history/iu);
      expect(
        screen.queryByText(/page not found|corner hardware|night bus/iu),
      ).toBeNull();
      expect(cached()).not.toMatch(/Corner Hardware|Night Bus/u);

      world.history = () => historyResponse(world.answer);
      world.older = () => historyResponse(next);
      press("Try again");
      await screen.findByText("Night Bus");
      expect(screen.getByText("Corner Hardware")).toBeTruthy();
      expect(screen.getByText(/last submission.*unavailable/iu)).toBeTruthy();
      expect(world.commands).toEqual([]);
    },
  );

  it("rechecks all 51 expenses when the program turns off between pages", async () => {
    const recent = [STORED, ...approvedExpenses(49)];

    world.answer = { ...found(recent, [CHOICE, south]), hasMore: true };
    world.older = () => {
      world.answer = { ...found(recent, []), hasMore: true };

      return historyResponse(found([{ ...earlier, sent: SENT }], []));
    };

    mount();
    await screen.findByText("Shop 48");
    expect(screen.getAllByRole("listitem")).toHaveLength(50);

    press("Show older expenses");
    await screen.findByText("Night Bus");
    const list = within(screen.getByRole("list", { name: "Your expenses" }));
    expect(list.getAllByRole("heading").map((row) => row.textContent)).toEqual([
      ...recent.map(({ merchant }) => merchant),
      "Night Bus",
    ]);
    expect(
      screen.queryByRole("button", { name: "Show older expenses" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Add an expense" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Change" })).toBeNull();
    expect(screen.getByRole("button", { name: "Put away" })).toBeTruthy();
  });

  it("drops a previous assignment's choices, amount and review when access changes between pages", async () => {
    const restart = Promise.withResolvers<Response>();
    world.answer = { ...found([corrected], [CHOICE, south]), hasMore: true };
    world.older = () => {
      vi.stubGlobal("fetch", () => restart.promise);

      return historyResponse(found([earlier], [south]));
    };

    mount();
    await screen.findByText("Which shop in the north?");
    expect(screen.getByText(/^Last sent \$173\.42 on/u)).toBeTruthy();

    press("Show older expenses");
    await screen.findByText("Loading this page");
    expect(screen.queryByRole("list", { name: "Your expenses" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add an expense" })).toBeNull();
    expect(cached()).not.toMatch(/17342|Which shop|Work in the north/u);

    restart.resolve(
      historyResponse(
        found([{ ...corrected, sent: HIDDEN }, earlier], [south]),
      ),
    );
    await screen.findByText("Night Bus");
    expect(screen.getByText(/last submission.*unavailable/iu)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/\$173\.42|Which shop/u);
    expect(cached()).not.toMatch(/17342|Which shop|Work in the north/u);

    press("Add an expense");
    expect(screen.queryByRole("combobox", { name: "Your work" })).toBeNull();
    expect(screen.getByLabelText("Amount in USD")).toBeTruthy();
  });

  it.each([
    {
      changed: "choices",
      initial: found([corrected], [CHOICE, south]),
      latest: found([earlier], [south]),
    },
    {
      changed: "assignment revision",
      initial: {
        ...found([corrected], [south]),
        assignmentRevision: bothAssignments,
      },
      latest: { ...found([earlier], [south]), assignmentRevision: southOnly },
    },
  ])(
    "offers a retry and keeps unsaved edits private when the restart returns stale $changed",
    async ({ initial, latest }) => {
      world.answer = { ...initial, hasMore: true };
      world.older = () =>
        historyResponse(
          world.requestedViews.length > 4 ? { state: "not_found" } : latest,
        );
      mount();
      await screen.findByText("Which shop in the north?");
      press("Change");
      type("Amount in USD", "149.71");
      press("Show older expenses");
      await screen.findByRole("button", { name: "Try again" });
      expect(world.requestedViews).toHaveLength(4);
      expect(
        screen.queryByRole("button", { name: "Save and check" }),
      ).toBeNull();
      expect(cached()).not.toMatch(/17342|Which shop|Work in the north/u);

      world.answer = {
        ...latest,
        expenses: [{ ...corrected, sent: HIDDEN }],
        hasMore: true,
      };
      world.older = () => historyResponse(latest);
      press("Try again");
      await screen.findByRole("button", { name: "Save and check" });
      expect(screen.getByLabelText("Amount in USD")).toHaveProperty(
        "value",
        "149.71",
      );
      expect(world.commands).toEqual([]);
      press("Cancel");
      await screen.findByText("Night Bus");
      expect(screen.getByText(/last submission.*unavailable/iu)).toBeTruthy();
      expect(cached()).not.toMatch(/17342|Which shop|Work in the north/u);
    },
  );

  it("checks earlier history even when the program stays off and the choices stay empty", async () => {
    world.answer = { ...found([corrected], []), hasMore: true };
    world.older = (before) =>
      historyResponse(
        before === corrected.claimId
          ? { ...found([earlier], []), hasMore: true }
          : found([{ ...earlier, claimId: "c3", merchant: "Tyre Shop" }], []),
      );
    mount();
    await screen.findByText("Which shop in the north?");

    world.answer = {
      ...found([{ ...corrected, sent: HIDDEN }], []),
      hasMore: true,
    };
    press("Show older expenses");
    await screen.findByText("Night Bus");
    expect(screen.getByText(/last submission.*unavailable/iu)).toBeTruthy();
    expect(cached()).not.toMatch(/17342|Which shop/u);

    press("Show older expenses");
    await screen.findByText("Tyre Shop");
    const list = within(screen.getByRole("list", { name: "Your expenses" }));
    expect(list.getAllByRole("heading").map((row) => row.textContent)).toEqual([
      "Corner Hardware",
      "Night Bus",
      "Tyre Shop",
    ]);
    expect(
      screen.queryByRole("button", { name: "Show older expenses" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Add an expense" })).toBeNull();
  });

  it.each([
    ["changes", bothAssignments, southOnly],
    ["appears", undefined, southOnly],
    ["disappears", bothAssignments, undefined],
  ] as const)(
    "clears history when the assignment revision %s between pages with empty choices",
    async (_, first, second) => {
      const restart = Promise.withResolvers<Response>();
      world.answer = {
        ...found([corrected], []),
        assignmentRevision: first,
        hasMore: true,
      };
      world.older = () => {
        world.history = () => restart.promise;

        return historyResponse({
          ...found([{ ...earlier, merchant: "Discarded shop" }], []),
          assignmentRevision: second,
        });
      };

      mount();
      await screen.findByText("Which shop in the north?");
      expect(screen.getByText(/^Last sent \$173\.42 on/u)).toBeTruthy();
      press("Show older expenses");
      await screen.findByText("Loading this page");
      expect(document.body.textContent).not.toMatch(
        /\$173\.42|Which shop|Discarded shop/u,
      );
      expect(cached()).not.toMatch(/17342|Which shop|Discarded shop/u);

      restart.resolve(
        historyResponse({
          ...found([{ ...corrected, sent: HIDDEN }, earlier], []),
          assignmentRevision: second,
          eligibleAssignmentIds: ["private"],
        }),
      );
      await screen.findByText("Night Bus");
      expect(screen.getByText(/last submission.*unavailable/iu)).toBeTruthy();
      expect(document.body.textContent).not.toMatch(
        /\$173\.42|Which shop|Discarded shop|private/u,
      );
      expect(cached()).not.toMatch(/17342|Which shop|Discarded shop|private/u);
      expect(cached()).not.toContain("assignmentRevision");
      expect(world.commands).toEqual([]);
    },
  );

  it.each([
    [200, 50],
    [401, 1],
    [403, 1],
    [404, 1],
  ] as const)(
    "forgets the entire list when a later page refuses access (HTTP %i)",
    async (status, rows) => {
      world.answer = {
        ...found([CORRECTION, ...approvedExpenses(rows - 1)]),
        hasMore: true,
      };
      world.older = () =>
        status === 200
          ? historyResponse({ state: "not_found" })
          : Response.json({ error: "Refused" }, { status });
      mount();
      await screen.findByText(/^Last sent \$173\.42 on/u);
      expect(screen.getAllByRole("listitem")).toHaveLength(rows);

      press("Show older expenses");
      await screen.findByRole("heading", { level: 1, name: "Page not found" });
      expect(screen.queryByRole("list", { name: "Your expenses" })).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Add an expense" }),
      ).toBeNull();
      expect(cached()).not.toContain("Corner Hardware");
    },
  );

  it("keeps only the rechecked rows when the next part of a refresh stalls and fails", async () => {
    world.answer = { ...found([corrected], [CHOICE, south]), hasMore: true };
    world.older = () => historyResponse(found([earlier], [CHOICE, south]));
    mount();
    await screen.findByText("Which shop in the north?");
    press("Show older expenses");
    await screen.findByText("Night Bus");
    expect(screen.getByText("Which shop in the north?")).toBeTruthy();

    const lastPage = Promise.withResolvers<Response>();
    world.answer = {
      ...found([{ ...corrected, sent: HIDDEN }], [south]),
      hasMore: true,
    };
    world.older = () => lastPage.promise;
    const refresh = world.client.invalidateQueries();
    await screen.findByText(/last submission.*unavailable/iu);
    expect(screen.queryByText("Night Bus")).toBeNull();
    expect(cached()).not.toMatch(
      /17342|Which shop|Work in the north|Night Bus/u,
    );

    lastPage.resolve(Response.json({}, { status: 503 }));
    await refresh;
    await screen.findByRole("button", { name: "Try again" });
    expect(document.body.textContent).not.toMatch(
      /\$173\.42|Which shop|Night Bus/u,
    );
    expect(screen.getByText("Unsent $137.42")).toBeTruthy();

    world.older = () => historyResponse(found([earlier], [south]));
    press("Try again");
    await screen.findByText("Night Bus");
    expect(screen.getByText(/last submission.*unavailable/iu)).toBeTruthy();
    expect(cached()).not.toMatch(/17342|Which shop|Work in the north/u);
  });

  it("withholds a check and all cached history when the first read of a refresh fails", async () => {
    world.answer = found([corrected], [CHOICE, south]);
    mount();
    fireEvent.click(
      await screen.findByRole("button", { name: "Check and send" }),
    );
    expect(screen.getByText("$173.42")).toBeTruthy();

    world.isDown = true;
    await world.client.invalidateQueries();
    await screen.findByRole("button", { name: "Try again" });
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(document.body.textContent).not.toMatch(/\$173\.42|Corner Hardware/u);
    expect(cached()).not.toMatch(/17342|Which shop|Corner Hardware/u);

    world.isDown = false;
    world.answer = { state: "not_found" };
    press("Try again");
    await screen.findByRole("heading", { name: "Page not found" });
    expect(cached()).not.toContain("Corner Hardware");
  });

  it("keeps an edit when a newer expense pushes row 50 onto the next page during a retry", async () => {
    const recent = approvedExpenses(50);
    world.answer = found([...recent.slice(1), corrected], [CHOICE, south]);
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Change" }));
    type("Amount in USD", "149.71");
    type("Who you paid", "Corner Hardware and Supply");

    world.isDown = true;
    await world.client.invalidateQueries();
    await screen.findByRole("button", { name: "Try again" });
    expect(screen.queryByRole("form")).toBeNull();

    const nextPage = Promise.withResolvers<Response>();
    vi.spyOn(world, "older").mockReturnValue(nextPage.promise);
    world.isDown = false;
    world.answer = { ...found(recent, [south]), hasMore: true };
    press("Try again");
    await screen.findByRole("button", { name: "Loading…" });
    expect(world.older).toHaveBeenCalledExactlyOnceWith("approved-49");
    expect(screen.queryByRole("form")).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel changes" })).toBeNull();
    expect(screen.queryByText(/isn’t in your list/iu)).toBeNull();
    expect(cached()).not.toMatch(/Which shop|Corner Hardware/u);

    nextPage.resolve(
      historyResponse(found([{ ...corrected, sent: HIDDEN }], [south])),
    );
    await screen.findByRole("form", { name: "Change this expense" });
    expect(screen.getByLabelText("Amount in USD")).toHaveProperty(
      "value",
      "149.71",
    );
    expect(screen.getByLabelText("Who you paid")).toHaveProperty(
      "value",
      "Corner Hardware and Supply",
    );
    expect(world.commands).toEqual([]);
    press("Cancel");
    expect(screen.getByText(/last submission.*unavailable/iu)).toBeTruthy();
    expect(cached()).not.toContain("Which shop");
  });

  it("waits for a retry when the extra page fails and saves only the original edit", async () => {
    const save = await editBeforeRefresh(CORRECTION);
    vi.spyOn(world, "older").mockReturnValue(
      Response.json({}, { status: 503 }),
    );
    await world.client.invalidateQueries();
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(screen.queryByRole("form")).toBeNull();
    expect(cached()).not.toContain("Corner Hardware");
    fireEvent.click(save);
    expect(world.older).toHaveBeenCalledExactlyOnceWith(earlier.claimId);

    world.older = () => historyResponse(found([CORRECTION]));
    retry.focus();
    fireEvent.click(retry);
    await screen.findByRole("form", { name: "Change this expense" });
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("heading", { name: "Expenses" }),
      ),
    );
    expect(screen.getByLabelText("Amount in USD")).toHaveProperty(
      "value",
      "149.71",
    );
    expect(world.commands).toEqual([]);

    world.write = () => {
      world.answer = found([
        { ...CORRECTION, amountMinor: 14_971, version: 4 },
      ]);

      return saved(CORRECTION.claimId, 4);
    };

    press("Save and check");
    await screen.findByText("$149.71");
    expect(world.commands).toMatchObject([
      {
        action: "save",
        claimId: "c1",
        expectedVersion: 3,
        amountMinor: 14_971,
      },
    ]);
  });

  it("lets the writer cancel a hidden edit without going through the rest of the list", async () => {
    const save = await editBeforeRefresh(CORRECTION);
    const nextPage = Promise.withResolvers<Response>();
    vi.spyOn(world, "older").mockReturnValue(nextPage.promise);
    await world.client.invalidateQueries();
    await screen.findByRole("button", { name: "Loading…" });
    nextPage.resolve(
      historyResponse({ ...found(approvedExpenses(1)), hasMore: true }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Cancel changes" }),
    );
    expect(world.older).toHaveBeenCalledOnce();
    expect(screen.getByText("Night Bus")).toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Your expenses" }),
    );
    expect(save.isConnected).toBe(false);
    expect(world.commands).toEqual([]);
  });

  it.each([
    ["gone", [], /isn’t in your list/iu],
    ["approved", [{ ...CORRECTION, sent: APPROVED }], /approved/iu],
  ] as const)(
    "checks only one extra page automatically and closes the edit when the last page confirms it is %s",
    async (_state, finalPage, notice) => {
      const save = await editBeforeRefresh({
        ...CORRECTION,
        sent: RESUBMITTED,
      });

      const cursors: string[] = [];
      world.older = (before) => {
        cursors.push(before);

        return historyResponse(
          before === earlier.claimId
            ? { ...found(approvedExpenses(1)), hasMore: true }
            : found([...finalPage]),
        );
      };

      await world.client.invalidateQueries();
      await waitFor(() => expect(cursors).toEqual(["c2"]));
      await screen.findByText(/show older expenses to keep looking/iu);
      expect(screen.queryByRole("form")).toBeNull();
      expect(screen.queryByText(/isn’t in your list/iu)).toBeNull();
      press("Show older expenses");
      await waitFor(() =>
        expect(screen.getByRole("status").textContent).toMatch(notice),
      );
      expect(cursors.at(-1)).toBe("approved-0");
      expect(save.isConnected).toBe(false);
      fireEvent.click(save);
      expect(world.commands).toEqual([]);
      expect(document.activeElement).toBe(
        screen.getByRole("heading", { name: "Your expenses" }),
      );
    },
  );

  it("restores unsaved typing only after the older expense is verified again", async () => {
    world.answer = { ...found([earlier], [CHOICE, south]), hasMore: true };
    world.older = () => historyResponse(found([corrected], [CHOICE, south]));
    mount();
    fireEvent.click(
      await screen.findByRole("button", { name: "Show older expenses" }),
    );

    const row = await screen.findByRole("listitem", {
      name: "Corner Hardware",
    });

    fireEvent.click(within(row).getByRole("button", { name: "Change" }));
    type("Amount in USD", "149.71");

    world.isDown = true;
    await world.client.invalidateQueries();
    await screen.findByRole("button", { name: "Try again" });
    expect(screen.queryByRole("button", { name: "Save and check" })).toBeNull();
    expect(cached()).not.toMatch(/17342|Which shop|Corner Hardware/u);

    world.isDown = false;
    world.answer = { ...found([earlier], [south]), hasMore: true };
    world.older = () =>
      historyResponse(found([{ ...corrected, sent: HIDDEN }], [south]));
    press("Try again");
    await screen.findByRole("button", { name: "Save and check" });
    expect(screen.getByLabelText("Amount in USD")).toHaveProperty(
      "value",
      "149.71",
    );
    expect(world.commands).toEqual([]);
  });
});
