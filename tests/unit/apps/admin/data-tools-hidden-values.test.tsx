// @vitest-environment jsdom

import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { importScope } from "../../../../apps/admin/features/data-tools/import-page/import-api";
import type {
  HeldRowsAnswer,
  ImportAnswer,
  OutcomesAnswer,
} from "../../../../packages/api/src/admin/imports-migration/import-answers";
import {
  ADDITION_WORDS,
  HELD_REVIEW_WORDS,
  REVIEW_WORDS,
  restrictionsNotSaved,
} from "../../../../packages/api/src/admin/imports-migration/import-words";
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import {
  answer,
  button,
  ID,
  importWith,
  NO_OUTCOMES,
  openReview,
  pageOf,
  pass,
  plainRow,
  press,
  readAgain,
  refuse,
  reviewServer,
} from "./review-page-fixture";
import type { ReviewServer } from "./review-page-fixture";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

type OutcomeRow = OutcomesAnswer["rows"][number];

const NOTES = [
  restrictionsNotSaved(["No mail"]),
  ADDITION_WORDS.doNotContact,
  ADDITION_WORDS.householdAlone,
];

const TOLD = /says yes under|asked not to be contacted|no second person/;

const notAdded = (
  row: number,
  notes: readonly string[] = NOTES,
): OutcomeRow => ({
  row,
  happened: "Not added",
  nextStep: null,
  notes: [...notes],
});

const outcomesPage = (
  rows: readonly OutcomeRow[],
  changes: Partial<OutcomesAnswer> = {},
): OutcomesAnswer => ({
  rows: [...rows],
  nextAfterRow: null,
  notOpen: null,
  ...changes,
});

const finished = (changes: Partial<ImportAnswer> = {}): ImportAnswer =>
  importWith(
    { new: 4 },
    {
      confirmed: true,
      status: { code: "needs_attention", label: "Needs attention" },
      outcomes: { ...NO_OUTCOMES, written: 1, notWritten: 3 },
      ...changes,
    },
  );

const held = (row: number): HeldRowsAnswer["rows"][number] => ({
  row,
  choices: [],
  changes: [],
  notes: [],
  replaces: 0,
  cells: [{ column: 1, label: "First name", value: `File ${row}` }],
  person: {
    label: `Asym ${row}`,
    now: [{ label: "First name", value: `Asym ${row}` }],
    note: ADDITION_WORDS.doNotContact,
  },
});

const importsKept = () =>
  getQueryClient()
    .getQueriesData<{ readonly view?: ImportAnswer }>({
      queryKey: importScope(ID),
    })
    .flatMap(([, data]) =>
      data?.view === undefined ? [] : [data.view.hidden],
    );

const remembered = () =>
  JSON.stringify(
    getQueryClient()
      .getQueryCache()
      .getAll()
      .map(({ state }) => state.data),
  );

const expectNothingTold = () => {
  expect(document.body.textContent).not.toMatch(TOLD);
  expect(remembered()).not.toMatch(TOLD);
};

describe("#2584 the results while values are hidden", () => {
  let server: ReviewServer;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("matchMedia", () =>
      Object.assign(new EventTarget(), { matches: false }),
    );
    server = reviewServer();
  });

  afterEach(async () => {
    cleanup();
    await pass(60_000);
    server.observer.disconnect();
    getQueryClient().clear();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each([
    ["outcomes", false],
    ["outcomes", true],
    ["held-rows", false],
    ["held-rows", true],
  ] as const)(
    "hides the other list while refreshing after Show more on %s (refresh fails: %s)",
    async (source, fails) => {
      server.shows(finished({ reviewsHeld: true }));
      server.on("GET outcomes", () =>
        answer(
          outcomesPage([notAdded(2)], {
            nextAfterRow: source === "outcomes" ? 2 : null,
          }),
        ),
      );
      server.on("GET held-rows", () =>
        answer({
          rows: [held(5)],
          nextAfterRow: source === "held-rows" ? 5 : null,
        }),
      );
      await openReview(server);
      expect(document.body.textContent).toMatch(/yes under No mail/);
      expect(document.body.textContent).toContain("File 5");

      const waiting = Promise.withResolvers<null>();

      const refresh = async () => {
        if (!fails) {
          await waiting.promise;
        }

        return refuse("temporarily_unavailable");
      };

      server.on("GET", refresh);
      server.on("GET held-rows", refresh);
      server.on("GET outcomes", refresh);
      server.on(`GET ${source}`, async ({ query }) =>
        query.afterRow === "0"
          ? await refresh()
          : answer({
              rows: [],
              nextAfterRow: null,
              notOpen: null,
              valuesHidden: true,
            }),
      );
      await press(button(REVIEW_WORDS.showMore));

      try {
        expectNothingTold();
        expect(document.body.textContent).not.toMatch(/(?:File|Asym) 5/);
        expect(remembered()).not.toMatch(/(?:File|Asym) 5/);
        await pass(fails ? 35_000 : 5000);
        expectNothingTold();
        expect(document.body.textContent).not.toMatch(/(?:File|Asym) 5/);
        expect(remembered()).not.toMatch(/(?:File|Asym) 5/);
      } finally {
        waiting.resolve(null);
      }
    },
  );

  it("drops old notes while one count changes and another list reports hidden values", async () => {
    const withUpdates = (notFilledIn: number) => {
      const view = finished({
        outcomes: {
          ...NO_OUTCOMES,
          written: 1,
          notWritten: 3,
          filledIn: 1,
          notFilledIn,
        },
      });

      return { ...view, plan: view.plan && { ...view.plan, updates: 5 } };
    };

    const first = outcomesPage([notAdded(2, [])], { nextAfterRow: 2 });
    server.shows(withUpdates(3));
    server.on("GET outcomes", ({ query }) =>
      answer(
        query.outcome === "not_added" ? first : outcomesPage([notAdded(3)]),
      ),
    );
    await openReview(server);
    expect(document.body.textContent).toMatch(/yes under No mail/);

    const pending = Promise.withResolvers<null>();

    const wait = async () => {
      await pending.promise;

      return refuse("temporarily_unavailable");
    };

    try {
      server.shows(withUpdates(4));
      server.on("GET outcomes", async ({ query }) =>
        query.outcome === "not_added" ? answer(first) : await wait(),
      );
      await readAgain();
      server.on("GET", wait);
      server.on("GET outcomes", async ({ query }) =>
        query.outcome === "not_added" && query.afterRow === "2"
          ? answer(outcomesPage([], { valuesHidden: true }))
          : await wait(),
      );
      await press(button(REVIEW_WORDS.showMore));
      expectNothingTold();
      await pass(35_000);
      expectNothingTold();
    } finally {
      pending.resolve(null);
    }
  });

  it("keeps no note that was read before, also before the new answer is there", async () => {
    server.shows(finished());
    server.on("GET outcomes", () => answer(outcomesPage([notAdded(2)])));
    await openReview(server);

    for (const note of NOTES) {
      expect(screen.getByText(note)).toBeDefined();
    }

    const waiting = Promise.withResolvers<null>();
    server.shows(finished({ hidden: true }));
    server.on("GET outcomes", async () => {
      await waiting.promise;

      return answer(outcomesPage([notAdded(2, [])]));
    });
    await readAgain();

    expectNothingTold();

    waiting.resolve(null);
    await pass();

    expect(screen.getByRole("heading", { name: "Row 2" })).toBeDefined();
    expectNothingTold();
  });

  it.each([
    ["without a row", []],
    ["with rows", [notAdded(12, [])]],
  ])(
    "drop every page read before when a later page of the results comes back %s and says that values are hidden",
    async (_, later) => {
      const asked: string[] = [];
      server.shows(finished());
      server.on("GET outcomes", ({ query }) => {
        asked.push(query.afterRow ?? "");

        return answer(
          query.afterRow === "0"
            ? outcomesPage([notAdded(2)], { nextAfterRow: 2 })
            : outcomesPage([notAdded(7)], { nextAfterRow: 7 }),
        );
      });
      await openReview(server);
      await press(button(REVIEW_WORDS.showMore));
      expect(screen.getAllByText(ADDITION_WORDS.doNotContact)).toHaveLength(2);

      const again = Promise.withResolvers<null>();
      server.shows(finished({ hidden: true }));
      server.on("GET outcomes", async ({ query }) => {
        asked.push(query.afterRow ?? "");

        if (query.afterRow === "0") {
          await again.promise;

          return answer(
            outcomesPage([notAdded(2, [])], { valuesHidden: true }),
          );
        }

        return answer(outcomesPage(later, { valuesHidden: true }));
      });
      await press(button(REVIEW_WORDS.showMore));

      expectNothingTold();
      expect(screen.queryByRole("heading", { name: "Row 7" })).toBeNull();
      expect(asked.slice(0, 4)).toEqual(["0", "2", "7", "0"]);

      again.resolve(null);
      await pass();

      expectNothingTold();
      expect(screen.getByRole("heading", { name: "Row 2" })).toBeDefined();
      expect(importsKept()).toEqual([true]);
    },
  );

  it.each([
    ["without a row", []],
    ["with rows", [notAdded(12)]],
  ])(
    "leave nothing of a page read while values were hidden beside one %s that shows them",
    async (_, later) => {
      server.shows(finished({ hidden: true }));
      server.on("GET outcomes", ({ query }) =>
        answer(
          query.afterRow === "0"
            ? outcomesPage([notAdded(2, [])], {
                nextAfterRow: 2,
                valuesHidden: true,
              })
            : outcomesPage(later),
        ),
      );
      await openReview(server);
      server.shows(finished());
      await press(button(REVIEW_WORDS.showMore));

      expect(server.askedFor("GET").length).toBeGreaterThan(1);
      expect(screen.queryByRole("heading", { name: "Row 12" })).toBeNull();
    },
  );

  it("drops a newly visible page even when the import never confirmed the hidden page", async () => {
    server.shows(finished());
    server.on("GET outcomes", ({ query }) =>
      answer(
        query.afterRow === "0"
          ? outcomesPage([notAdded(2, [])], {
              valuesHidden: true,
              nextAfterRow: 2,
            })
          : outcomesPage([notAdded(5)]),
      ),
    );
    await openReview(server);
    await press(button(REVIEW_WORDS.showMore));

    expectNothingTold();
    expect(screen.queryByRole("heading", { name: "Row 5" })).toBeNull();
  });

  it("ask for the import again only once when the import still says that values are shown", async () => {
    server.shows(finished());
    server.on("GET outcomes", () =>
      answer(outcomesPage([notAdded(2, [])], { valuesHidden: true })),
    );
    await openReview(server);
    await pass(1000);

    expect(server.askedFor("GET")).toHaveLength(2);
    expect(screen.getByRole("heading", { name: "Row 2" })).toBeDefined();
  });

  it.each([
    ["without a row", []],
    [
      "with rows",
      [
        plainRow(12, "new", {
          cells: null,
        }),
      ],
    ],
  ])(
    "drop every page of Review read before when a later one comes back %s and says that values are hidden",
    async (_, later) => {
      server.shows(importWith({ new: 12 }));
      server.on("GET rows", ({ query }) =>
        answer(
          query.afterRow === "0"
            ? pageOf(
                [plainRow(2, "new", { notice: ADDITION_WORDS.doNotContact })],
                { nextAfterRow: 2 },
              )
            : pageOf([plainRow(7, "new")], { nextAfterRow: 7 }),
        ),
      );
      await openReview(server, "?group=new");
      await press(button(REVIEW_WORDS.showMore));
      expect(document.body.textContent).toMatch(/row2@.*row7@/);

      server.shows(importWith({ new: 12 }, { hidden: true }));
      server.on("GET rows", ({ query }) =>
        answer(
          pageOf(query.afterRow === "0" ? [] : later, {
            hidden: true,
            valuesHidden: true,
          }),
        ),
      );
      await press(button(REVIEW_WORDS.showMore));

      expectNothingTold();
      expect(document.body.textContent).not.toMatch(/row\d+@/);
      expect(remembered()).not.toMatch(/row\d+@/);
      expect(screen.getByText(REVIEW_WORDS.searchHidden)).toBeDefined();
    },
  );

  it.each([
    ["without a row", []],
    ["with rows", [held(12)]],
  ])(
    "drop every held row read before when a later page comes back %s and says that values are hidden",
    async (_, later) => {
      server.shows(finished({ reviewsHeld: true }));
      server.on("GET outcomes", () => answer(outcomesPage([])));
      server.on("GET held-rows", ({ query }) =>
        answer(
          query.afterRow === "0"
            ? { rows: [held(5)], nextAfterRow: 5 }
            : { rows: [held(7)], nextAfterRow: 7 },
        ),
      );
      await openReview(server);
      await press(button(REVIEW_WORDS.showMore));
      expect(document.body.textContent).toMatch(/File 5.*File 7/);

      server.shows(finished({ hidden: true, reviewsHeld: true }));
      server.on("GET held-rows", ({ query }) =>
        answer({
          rows: query.afterRow === "0" ? [] : later,
          nextAfterRow: null,
          valuesHidden: true,
        }),
      );
      const more = button(REVIEW_WORDS.showMore);
      more.focus();
      await press(more);

      expect(document.activeElement).toBe(
        screen.getByRole("heading", { name: HELD_REVIEW_WORDS.title }),
      );
      expectNothingTold();
      expect(document.body.textContent).not.toMatch(/(?:File|Asym) \d/);
      expect(remembered()).not.toMatch(/(?:File|Asym) \d/);
      expect(screen.getAllByText(HELD_REVIEW_WORDS.hidden)).toHaveLength(1);
      expect(importsKept()).toEqual([true]);
    },
  );
});
