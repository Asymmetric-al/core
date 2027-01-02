// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  HeldRowsAnswer,
  ImportAnswer,
} from "../../../../packages/api/src/admin/imports-migration/import-answers";
import { HISTORY_WORDS } from "../../../../packages/api/src/admin/imports-migration/import-history";
import {
  HELD_REVIEW_WORDS,
  PAGE_WORDS,
  RESULT_WORDS,
} from "../../../../packages/api/src/admin/imports-migration/import-words";
import type { OutcomeCode } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import { OUTCOMES } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import {
  answer,
  button,
  importWith,
  mountReview,
  NO_OUTCOMES,
  openReview,
  pass,
  press,
  readAgain,
  refuse,
  reviewServer,
  saved,
} from "./review-page-fixture";
import type { ReviewServer } from "./review-page-fixture";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

type HeldRow = HeldRowsAnswer["rows"][number];

const LEFT_OUT = "Row 5 is left out. Nothing changed for this person.";
const DEADLINE = "4 Dec 2026, 10:42 Indochina Time";
const NOT_LOADED = `${HELD_REVIEW_WORDS.notLoaded}${PAGE_WORDS.tryAgain}`;

const held = (row: number): HeldRow => ({
  row,
  choices: ["leave_out"],
  changes: [],
  notes: [],
  replaces: 0,
  cells: [
    { column: 1, label: "First name", value: `File ${row}` },
    { column: 2, label: "City", value: "Cebu" },
  ],
  person: {
    label: `Person ${row}`,
    now: [
      { label: "First name", value: `Asym ${row}` },
      { label: "City", value: null },
    ],
  },
});

const eligible = (row: number, token = "a"): HeldRow => ({
  ...held(row),
  choices: ["bring_in", "leave_out"],
  previewId: token.repeat(64),
  changes: [
    {
      label: "City",
      now: null,
      inYourFile: "Cebu",
      result: "Cebu",
      note: null,
    },
  ],
  notes: [`Note for row ${row}`],
  replaces: row === 9 ? 2 : 0,
});

const choose = (row: number) =>
  screen.getByRole("checkbox", { name: `Bring in row ${row} for this person` });

const workId = "45f62639-4bfa-4dd3-bce1-83b6f9a93768";
const openRow = { row: 5, state: "open", says: "Bringing in row 5…" } as const;

const storedRow = {
  row: 5,
  state: "stored",
  says: "Row 5 is brought in.",
} as const;

const listOf = (
  rows: readonly HeldRow[],
  changes: Partial<HeldRowsAnswer> = {},
): HeldRowsAnswer => ({ rows: [...rows], nextAfterRow: null, ...changes });

const finished = (
  waiting: number,
  leftOut: number,
  changes: Partial<ImportAnswer> = {},
): ImportAnswer =>
  importWith(
    { new: 2, left_out: leftOut, held: waiting },
    {
      confirmed: true,
      status: { code: "needs_attention", label: "Needs attention" },
      outcomes: { ...NO_OUTCOMES, written: 2 },
      summary: [
        { code: "added", label: "Added", count: 2 },
        { code: "left_out", label: "Left out", count: leftOut },
        { code: "held", label: "Held for review", count: waiting },
      ],
      reviewDeadline: waiting === 0 ? null : DEADLINE,
      leftOutInReview: leftOut,
      ...(waiting > 0 && { reviewsHeld: true as const }),
      ...changes,
    },
  );

function holding(server: ReviewServer, ...first: HeldRow[]) {
  let rows = first;
  let leftOut = 0;

  const takeOut = (row: number) => {
    rows = rows.filter((each) => each.row !== row);
    leftOut += 1;
    server.shows(finished(rows.length, leftOut));
  };

  server.shows(finished(rows.length, leftOut));
  server.on("GET held-rows", () => answer(listOf(rows)));
  server.on("POST held-rows", ({ sent }) => {
    takeOut(Number(sent.row));

    return answer(saved(7));
  });

  return { takeOut };
}

const heading = () =>
  screen.queryByRole("heading", { name: HELD_REVIEW_WORDS.title });

const pageHeading = () =>
  screen.getByRole("heading", { name: "Review and import" });

const leaveOutButtons = () =>
  screen.queryAllByRole("button", { name: /^Leave out row/ });

const notices = () =>
  [
    ...(heading()
      ?.closest("section")
      ?.querySelectorAll('[data-slot="alert"]') ?? []),
  ].map(({ textContent }) => textContent);

const textBeside = (label: string) =>
  within(screen.getByRole("region", { name: RESULT_WORDS.others }))
    .getByText(label)
    .closest("li")?.textContent;

const page = () => document.body.innerHTML.replaceAll(/_r_\w+_/g, "");

const remembered = () =>
  JSON.stringify(
    getQueryClient()
      .getQueryCache()
      .getAll()
      .map(({ state }) => state.data),
  );

const message = (code: OutcomeCode) =>
  `${OUTCOMES[code].reason}${OUTCOMES[code].nextStep}`;

describe("#2579 the held rows a person can review", () => {
  let server: ReviewServer;
  let narrow = false;

  beforeEach(() => {
    vi.useFakeTimers();
    narrow = false;
    vi.stubGlobal("matchMedia", () =>
      Object.assign(new EventTarget(), { matches: narrow }),
    );
    server = reviewServer();
  });

  afterEach(async () => {
    globalThis.dispatchEvent(new Event("online"));
    cleanup();
    await pass(60_000);
    server.observer.disconnect();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each([true, false])(
    "shows the changes and sends only checked rows with their previews (narrow %s)",
    async (small) => {
      narrow = small;
      holding(server, eligible(5), held(7), eligible(9, "b"));
      server.on("POST held-rows", () => {
        server.shows(
          finished(3, 0, { ownReviews: [openRow], stopReviewId: workId }),
        );
        server.on("GET held-rows", () =>
          answer(
            listOf([
              { ...held(5), open: "own", choices: [] },
              held(7),
              eligible(9, "b"),
            ]),
          ),
        );

        return answer({ ...saved(7), refused: [9] });
      });
      await openReview(server);
      expect(screen.getByText("Note for row 5")).toBeTruthy();
      expect(screen.getAllByText("Result:")).toHaveLength(2);
      expect(screen.getAllByText("Now:")).toHaveLength(2);
      expect(screen.queryAllByRole("table")).toHaveLength(small ? 0 : 1);
      expect(screen.getAllByRole("checkbox")).toHaveLength(2);
      expect(choose(5).getAttribute("aria-checked")).toBe("false");
      await press(choose(9));
      await press(choose(5));
      expect(screen.getByText(/replace 2 existing values/i)).toBeTruthy();
      await press(button("Bring in 2 rows"));
      const [asked] = server.askedFor("POST held-rows");
      const { operationId, ...sent } = asked?.sent ?? {};
      expect(operationId).toBeTypeOf("string");
      expect(sent).toEqual({
        planRevision: 2,
        choice: "bring_in",
        items: [
          { row: 5, previewId: "a".repeat(64) },
          { row: 9, previewId: "b".repeat(64) },
        ],
      });
      expect(screen.getByText(/Row 9 .*replace/i)).toBeTruthy();
      expect(screen.getByText(/You can leave this page/u)).toBeTruthy();
      expect(screen.queryByText(storedRow.says)).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Leave out row 5" }),
      ).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Bring in 1 row" }),
      ).toBeNull();
    },
  );

  describe("when some of the chosen rows can't be brought in after the page was left", () => {
    const wentOn = () =>
      screen.queryByRole("button", { name: PAGE_WORDS.goOn });

    const bringsIn = async (refused: number[]) => {
      const reply = Promise.withResolvers<null>();
      holding(server, eligible(5), eligible(9, "b"));
      server.on("POST held-rows", async () => {
        await reply.promise;
        server.shows(finished(2, 0, { ownReviews: [openRow] }));

        return answer({ ...saved(7), refused });
      });
      const visit = await openReview(server);
      await press(choose(5));
      await press(choose(9));
      await press(button("Bring in 2 rows"));

      return {
        visit,
        finish: async () => {
          reply.resolve(null);
          await pass();
        },
      };
    };

    it("says on a page opened again that the change may not be saved", async () => {
      const { finish } = await bringsIn([9]);
      cleanup();
      await mountReview(server);
      expect(wentOn()).toBeNull();
      await finish();

      expect(wentOn()).not.toBeNull();
    });

    it("says it on its own page when that comes back", async () => {
      const { visit, finish } = await bringsIn([9]);
      await visit.turn("hidden");
      await finish();
      await visit.turn("visible");

      expect(wentOn()).not.toBeNull();
    });

    it("says nothing when every row is brought in", async () => {
      const { finish } = await bringsIn([]);
      cleanup();
      await mountReview(server);
      await finish();

      expect(wentOn()).toBeNull();
    });

    it("says it among the held rows, and only there, while the page is open", async () => {
      const { finish } = await bringsIn([9]);
      await finish();

      expect(notices()).toEqual([
        "Row 9 is still held. Ask someone who may replace values to bring it in.",
      ]);
      expect(wentOn()).toBeNull();
    });
  });

  it("reuses the operation after a lost answer and drops a choice when the preview changes", async () => {
    holding(server, eligible(5));
    server.on("POST held-rows", async () => {
      await Promise.reject(new TypeError("offline"));

      return answer(saved());
    });
    await openReview(server);
    await press(choose(5));
    await press(button("Bring in 1 row"));
    await pass(10_000);
    expect(document.activeElement).toBe(button("Bring in 1 row"));
    const attempts = server.askedFor("POST held-rows");
    expect(attempts.length).toBeGreaterThan(1);
    expect(new Set(attempts.map(({ sent }) => JSON.stringify(sent))).size).toBe(
      1,
    );
    server.on("GET held-rows", () => answer(listOf([eligible(5, "c")])));
    await readAgain();
    expect(choose(5).getAttribute("aria-checked")).toBe("false");
    expect(screen.queryByRole("button", { name: "Bring in 1 row" })).toBeNull();
    server.on("POST held-rows", () => answer({ ...saved(), refused: [] }));
    await press(choose(5));
    await press(button("Bring in 1 row"));
    expect(server.askedFor("POST held-rows").at(-1)?.sent.operationId).not.toBe(
      attempts[0]?.sent.operationId,
    );
  });

  it("reads the page again and forgets a closed field after a refused choice", async () => {
    holding(server, eligible(5), eligible(9));
    server.on("POST held-rows", () => {
      server.on("GET held-rows", () => answer(listOf([eligible(9)])));

      return refuse("held_row_has_closed_column");
    });
    await openReview(server);
    await press(choose(5));
    const before = server.asked.length;
    await press(button("Bring in 1 row"));

    expect(server.asked.slice(before).map(({ address }) => address)).toEqual([
      "POST held-rows",
      "GET",
      "GET held-rows",
    ]);
    expect(notices()).toEqual([message("held_row_has_closed_column")]);
    expect(remembered()).not.toMatch(/Person 5|File 5|Note for row 5/);
    expect(screen.queryByRole("button", { name: "Bring in 1 row" })).toBeNull();
    expect(choose(9).getAttribute("aria-checked")).toBe("false");
  });

  it("refreshes the review after a refused Stop and clears previous progress", async () => {
    holding(server, { ...held(5), open: "own", choices: [] });
    server.shows(
      finished(1, 0, { ownReviews: [openRow], stopReviewId: workId }),
    );
    server.on("POST held-rows", () => {
      server.shows(finished(1, 0));
      server.on("GET held-rows", () => answer(listOf([])));

      return refuse("held_row_cannot_be_used");
    });
    await openReview(server);
    await press(button("Stop bringing in rows"));

    expect(screen.queryByText(openRow.says)).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Stop bringing in rows" }),
    ).toBeNull();
    expect(notices()).toEqual([message("held_row_cannot_be_used")]);
    expect(remembered()).not.toContain("Person 5");
  });

  it("polls past the deadline, says each result once and stops on the same import revision", async () => {
    server.shows(
      finished(1, 0, {
        reviewsHeld: undefined,
        reviewEnded: true,
        ownReviews: [openRow],
        stopReviewId: workId,
      }),
    );
    await openReview(server);
    expect(screen.getByText(openRow.says)).toBeTruthy();
    const reads = server.askedFor("GET").length;
    server.on("GET", () => {
      server.shows(
        finished(0, 0, {
          ownReviews: [storedRow],
          outcomes: { ...NO_OUTCOMES, written: 2, filledIn: 1, inReview: 1 },
        }),
      );

      return answer(
        finished(1, 0, {
          reviewsHeld: undefined,
          reviewEnded: true,
          ownReviews: [storedRow],
        }),
      );
    });
    await pass(2100);
    expect(
      within(
        screen.getByRole("region", { name: HELD_REVIEW_WORDS.title }),
      ).getByText(storedRow.says),
    ).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Filled in" })).toBeTruthy();
    expect(server.askedFor("GET")).toHaveLength(reads + 2);
    await pass(6000);
    expect(server.askedFor("GET")).toHaveLength(reads + 2);
    await readAgain();
    expect(
      server.messages.filter((line) => line.includes(storedRow.says)),
    ).toHaveLength(1);
  });

  it("rereads the list if the first progress after submission already says the row is saved", async () => {
    holding(server, eligible(5), held(9));
    server.on("POST held-rows", () => {
      server.shows(finished(1, 0, { ownReviews: [storedRow] }));
      server.on("GET held-rows", () => {
        server.on("GET held-rows", () => answer(listOf([held(9)])));

        return answer(
          listOf([{ ...held(5), open: "own", choices: [] }, held(9)]),
        );
      });

      return answer({ ...saved(), refused: [] });
    });
    await openReview(server);
    await press(choose(5));
    await press(button("Bring in 1 row"));

    expect(screen.queryByText(openRow.says)).toBeNull();
    expect(screen.getByText(storedRow.says)).toBeTruthy();
    expect(remembered()).not.toContain("Person 5");
    expect(leaveOutButtons()).toEqual([button("Leave out row 9")]);
  });

  it("announces each returned attempt once even with the same reason before the first poll", async () => {
    const says = "Row 5 is still held. We couldn't use this row.";

    holding(server, eligible(5));
    server.shows(
      finished(1, 0, { ownReviews: [{ row: 5, state: "came_back", says }] }),
    );
    server.on("POST held-rows", () => {
      server.on("GET held-rows", () => {
        server.on("GET held-rows", () => answer(listOf([eligible(5, "b")])));

        return answer(listOf([{ ...held(5), open: "own", choices: [] }]));
      });

      return answer({ ...saved(7), refused: [] });
    });
    await openReview(server);
    await pass(2000);
    expect(server.messages.filter((line) => line === says)).toHaveLength(1);
    await press(choose(5));
    await press(button("Bring in 1 row"));
    await pass(3000);
    await pass(3000);

    expect(screen.queryByText(openRow.says)).toBeNull();
    expect(choose(5).getAttribute("aria-checked")).toBe("false");
    expect(server.messages.filter((line) => line === says)).toHaveLength(2);
    const reads = server.askedFor("GET").length;
    await readAgain();
    await pass(3000);
    expect(server.askedFor("GET")).toHaveLength(reads + 1);
    expect(server.messages.filter((line) => line === says)).toHaveLength(2);
  });

  it("keeps Stop and the latest authorized progress when the list alone fails", async () => {
    holding(server, { ...held(5), open: "own", choices: [] });
    server.shows(
      finished(1, 0, { ownReviews: [openRow], stopReviewId: workId }),
    );
    await openReview(server);
    await pass(1000);
    server.on("GET held-rows", () => refuse("temporarily_unavailable"));
    await readAgain();

    expect(notices()).toEqual([NOT_LOADED]);
    expect(remembered()).not.toContain("Person 5");
    expect(
      within(
        screen.getByRole("region", { name: HELD_REVIEW_WORDS.title }),
      ).getByText(openRow.says),
    ).toBeTruthy();
    expect(button("Stop bringing in rows")).toBeTruthy();

    server.on("GET held-rows", () =>
      answer(listOf([{ ...held(5), open: "own", choices: [] }])),
    );
    await press(button(PAGE_WORDS.tryAgain));
    await pass(1000);

    expect(
      server.messages.filter((line) => line.includes(openRow.says)),
    ).toHaveLength(1);
    expect(button("Stop bringing in rows")).toBeTruthy();
  });

  it("offers Stop only for the open request and keeps another person's work out of the choices", async () => {
    holding(
      server,
      { ...held(5), open: "own", choices: [] },
      { ...held(7), open: "other", choices: [] },
    );
    server.shows(
      finished(2, 0, { ownReviews: [openRow], stopReviewId: workId }),
    );
    server.on("POST held-rows", () => {
      server.shows(
        finished(2, 0, {
          ownReviews: [
            { row: 5, state: "came_back", says: "You stopped this review." },
          ],
        }),
      );

      return answer(saved());
    });
    await openReview(server);
    expect(screen.getByText("Somebody is bringing in this row.")).toBeTruthy();
    expect(leaveOutButtons()).toHaveLength(0);
    await press(button("Stop bringing in rows"));
    expect(server.askedFor("POST held-rows")[0]?.sent).toEqual({
      choice: "stop",
      planRevision: 2,
      requestId: workId,
    });
    expect(
      screen.queryByRole("button", { name: "Stop bringing in rows" }),
    ).toBeNull();
    expect(screen.getByText("You stopped this review.")).toBeTruthy();
  });

  it("stand in the shared table, each with its values on both sides", async () => {
    holding(server, held(5), held(9));
    await openReview(server);

    const table = screen.getByRole("table", { name: HELD_REVIEW_WORDS.title });

    expect(
      within(table)
        .getAllByRole("columnheader")
        .map(({ textContent }) => textContent),
    ).toEqual(["Row", "In your file", "In Asym", "Your decision"]);
    expect(
      within(table)
        .getAllByRole("row")
        .slice(1)
        .map((row) =>
          within(row)
            .getAllByRole("cell")
            .map(({ textContent }) => textContent),
        ),
    ).toEqual(
      [5, 9].map((row) => [
        `Row ${row}`,
        `First nameFile ${row}CityCebu`,
        `Person ${row}First nameAsym ${row}CityEmpty`,
        "Leave out",
      ]),
    );
    expect(screen.getByText(HELD_REVIEW_WORDS.note)).toBeDefined();
    expect(server.askedFor("GET held-rows")).toMatchObject([
      { query: { planRevision: "2", afterRow: "0" } },
    ]);
  });

  it("stand in cards on a narrow screen, the row first and each side with its name", async () => {
    narrow = true;
    holding(server, held(5));
    await openReview(server);

    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByRole("article", { name: "Row 5" }).textContent).toBe(
      "Row 5In your fileFirst nameFile 5CityCebuIn AsymPerson 5First nameAsym 5CityEmptyLeave out",
    );
  });

  it("stand in cards on a wide screen while large text leaves the table no room", async () => {
    const root = document.documentElement;
    const resized: (() => void)[] = [];

    class Sizes {
      constructor(tell: () => void) {
        resized.push(tell);
      }

      observe = vi.fn<() => void>();
      unobserve = vi.fn<() => void>();
      disconnect = vi.fn<() => void>();
    }

    const text = async (size: string) => {
      await act(async () => {
        root.style.fontSize = size;

        for (const tell of resized) {
          tell();
        }

        await Promise.resolve();
      });
    };

    vi.stubGlobal("ResizeObserver", Sizes);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 752, 20),
    );
    root.style.fontSize = "16px";

    try {
      holding(server, eligible(5), eligible(9));
      await openReview(server);
      expect(
        screen.getByRole("table", { name: HELD_REVIEW_WORDS.title }),
      ).toBeTruthy();
      fireEvent.click(choose(9));
      choose(9).focus();

      await text("32px");
      expect(screen.queryByRole("table")).toBeNull();
      expect(screen.getAllByRole("article")).toHaveLength(2);
      expect(choose(9).getAttribute("aria-checked")).toBe("true");
      expect(document.activeElement).toBe(choose(9));

      await text("16px");
      expect(screen.queryByRole("article")).toBeNull();
      expect(choose(9).getAttribute("aria-checked")).toBe("true");
    } finally {
      root.style.fontSize = "";
    }
  });

  it("are not asked for unless the import says so", async () => {
    holding(server, held(5));
    server.shows(finished(1, 0, { reviewsHeld: undefined }));
    await openReview(server);

    expect(textBeside("Held for review")).toContain("Held for review1");
    expect(server.askedFor("GET held-rows")).toEqual([]);
    expect(heading()).toBeNull();
  });

  it.each([
    [
      "while the first ones load",
      async () => await new Promise<Response>(() => {}),
    ],
    ["when there are none for this person", () => answer(listOf([]))],
  ])("leave no trace on the page %s", async (_, reply) => {
    server.on("GET held-rows", reply);
    server.shows(finished(1, 0, { reviewsHeld: undefined }));
    await openReview(server);
    await pass(3000);
    const plain = page();
    const said = [...server.messages];
    cleanup();
    server.messages.length = 0;
    server.shows(finished(1, 0));
    await openReview(server);
    await pass(3000);

    expect(server.askedFor("GET held-rows")).toHaveLength(1);
    expect(page()).toBe(plain);
    expect(server.messages).toEqual(said);
  });

  it("go one by one: the sentence is said, both are read again, the next row has the focus", async () => {
    holding(server, held(5), held(9));
    await openReview(server);
    await pass(3000);
    const before = server.asked.length;
    await press(button("Leave out row 5"));

    const [asked] = server.askedFor("POST held-rows");
    const { operationId, ...sent } = asked?.sent ?? {};
    expect(operationId).toBeTypeOf("string");
    expect(sent).toEqual({ planRevision: 2, row: 5, choice: "leave_out" });
    expect(server.asked.slice(before).map(({ address }) => address)).toEqual([
      "POST held-rows",
      "GET",
      "GET held-rows",
    ]);
    expect(screen.queryByText("Person 5")).toBeNull();
    expect(document.activeElement).toBe(button("Leave out row 9"));
    expect(server.messages.slice(-1)).toEqual([LEFT_OUT]);
    expect(textBeside("Left out")).toBe("Left out1Left out by a reviewer1");
    expect(textBeside("Held for review")).toContain("Held for review1");
  });

  it("leave a newer import as it is when a repeated decision names an older revision", async () => {
    holding(server, held(5), held(9));
    const changes = { revision: 9, resume: { remaining: 2 } };
    server.shows(finished(2, 0, changes));
    server.on("POST held-rows", () => {
      server.shows(finished(1, 1, changes));
      server.on("GET held-rows", () => answer(listOf([held(9)])));

      return answer(saved(4));
    });
    server.on("POST resume", () => refuse("changed_elsewhere"));
    await openReview(server);
    await press(button("Leave out row 5"));

    expect(leaveOutButtons()).toEqual([button("Leave out row 9")]);
    expect(button("Leave out row 9").getAttribute("aria-disabled")).not.toBe(
      "true",
    );
    expect(notices()).toEqual([]);
    expect(textBeside("Held for review")).toContain("Held for review1");

    await press(button(RESULT_WORDS.resume));
    expect(server.askedFor("POST resume")).toMatchObject([
      { sent: { expectedRevision: 9 } },
    ]);
  });

  it("give the focus to the row before when none follows", async () => {
    holding(server, held(5), held(9));
    await openReview(server);
    await press(button("Leave out row 9"));

    expect(document.activeElement).toBe(button("Leave out row 5"));
  });

  it("give the focus to the heading of the results after the last one", async () => {
    holding(server, held(5));
    await openReview(server);
    await pass(3000);
    server.messages.length = 0;
    await press(button("Leave out row 5"));
    await pass(3000);

    expect(document.activeElement).toBe(pageHeading());
    expect(server.messages).toEqual([
      `${LEFT_OUT} ${HELD_REVIEW_WORDS.nothingLeft}`,
    ]);
    expect(heading()).toBeNull();
    expect(remembered()).not.toMatch(/Person 5|Asym 5|File 5/);
  });

  it("take no second press while the first one waits for its answer", async () => {
    const { takeOut } = holding(server, held(5), held(9));
    const waiting = Promise.withResolvers<Response>();
    server.on("POST held-rows", async () => await waiting.promise);
    await openReview(server);
    const pressed = button("Leave out row 5");
    await press(pressed);

    expect(
      leaveOutButtons().map((each) => each.getAttribute("aria-disabled")),
    ).toEqual(["true", "true"]);
    expect(document.activeElement).toBe(pressed);
    fireEvent.click(pressed);
    fireEvent.click(button("Leave out row 9"));
    await pass();

    expect(server.askedFor("POST held-rows")).toHaveLength(1);
    takeOut(5);
    waiting.resolve(answer(saved(7)));
    await pass();
    expect(document.activeElement).toBe(button("Leave out row 9"));
  });

  it("keep one operation for a press until its result is known", async () => {
    const { takeOut } = holding(server, held(5), held(9));
    server.on("POST held-rows", async () => {
      await Promise.reject(new TypeError("offline"));

      return answer(saved(7));
    });
    await openReview(server);
    await press(button("Leave out row 5"));
    await pass(10_000);

    expect(notices()).toEqual([PAGE_WORDS.notKnown]);
    expect(document.activeElement).toBe(button("Leave out row 5"));

    server.on("POST held-rows", ({ sent }) => {
      takeOut(Number(sent.row));

      return answer(saved(7));
    });
    await press(button("Leave out row 5"));
    expect(notices()).toEqual([]);
    await press(button("Leave out row 9"));

    const [first, ...others] = server
      .askedFor("POST held-rows")
      .map(({ sent }) => sent.operationId);

    expect(others).toEqual([first, first, first, first, expect.any(String)]);
    expect(others.at(-1)).not.toBe(first);
  });

  it.each([
    "held_row_not_found",
    "held_row_already_reviewed",
    "changed_elsewhere",
    "review_hidden",
  ] as const)(
    "say why the server refused with %s, and are read again",
    async (code) => {
      const { takeOut } = holding(server, held(5), held(9));
      server.on("POST held-rows", () => {
        takeOut(5);

        return refuse(code);
      });
      await openReview(server);
      const before = server.asked.length;
      await press(button("Leave out row 5"));

      expect(notices()).toEqual([message(code)]);
      expect(server.asked.slice(before).map(({ address }) => address)).toEqual([
        "POST held-rows",
        "GET",
        "GET held-rows",
      ]);
      expect(leaveOutButtons()).toEqual([button("Leave out row 9")]);
      expect(document.activeElement?.textContent).toBe(message(code));
      expect(remembered()).not.toMatch(/Person 5|Asym 5|File 5/);

      server.on("POST held-rows", () => {
        takeOut(9);

        return answer(saved(7));
      });
      await press(button("Leave out row 9"));
      expect(notices()).toEqual([]);
      expect(document.activeElement).toBe(pageHeading());
    },
  );

  describe("when a colleague was faster", () => {
    const { reason, nextStep } = OUTCOMES.held_row_already_reviewed;

    const pressAfterAColleague = async (then: () => void) => {
      const { takeOut } = holding(server, held(5), held(9));
      server.on("POST held-rows", () => {
        takeOut(5);
        then();

        return refuse("held_row_already_reviewed");
      });
      await openReview(server);
      await press(button("Leave out row 5"));
      await pass(10_000);

      return { takeOut };
    };

    it("say that no row is left when the colleague took the last ones too", async () => {
      await pressAfterAColleague(() => {
        server.shows(finished(0, 2));
        server.on("GET held-rows", () => answer(listOf([])));
      });

      const said = `${reason}${HELD_REVIEW_WORDS.nothingLeft}`;
      expect(notices()).toEqual([said]);
      expect(document.activeElement?.textContent).toBe(said);
      expect(leaveOutButtons()).toEqual([]);
    });

    it("say that no row is left when only rows of others are still held", async () => {
      await pressAfterAColleague(() => {
        server.on("GET held-rows", () => answer(listOf([])));
      });

      expect(notices()).toEqual([`${reason}${HELD_REVIEW_WORDS.nothingLeft}`]);
    });

    it("say only the reason when they can't be read again, and what is true after Try again", async () => {
      await pressAfterAColleague(() => {
        server.on("GET held-rows", () => refuse("temporarily_unavailable"));
      });

      expect(notices()).toEqual([reason, NOT_LOADED]);
      expect(document.activeElement?.textContent).toBe(
        `${reason}${NOT_LOADED}`,
      );

      server.on("GET held-rows", () => answer(listOf([held(9)])));
      await press(button(PAGE_WORDS.tryAgain));

      expect(notices()).toEqual([`${reason}${nextStep}`]);
      expect(leaveOutButtons()).toEqual([button("Leave out row 9")]);
    });

    it("say only the reason while the connection is gone, and what is true once they are read again", async () => {
      await pressAfterAColleague(() => {
        globalThis.dispatchEvent(new Event("offline"));
      });

      expect(notices()).toEqual([reason]);

      globalThis.dispatchEvent(new Event("online"));
      await pass(1000);

      expect(notices()).toEqual([`${reason}${nextStep}`]);
      expect(leaveOutButtons()).toEqual([button("Leave out row 9")]);
    });

    it("say only the reason when values were hidden meanwhile", async () => {
      await pressAfterAColleague(() => {
        server.on("GET held-rows", () =>
          answer(listOf([], { valuesHidden: true })),
        );
      });

      expect(notices()).toEqual([reason]);
      expect(screen.getByText(HELD_REVIEW_WORDS.hidden)).toBeDefined();
    });
  });

  it("keep the reason on the page when the time ran out under the press", async () => {
    holding(server, held(5), held(9));
    server.on("POST held-rows", () => {
      server.shows(
        finished(2, 0, { reviewsHeld: undefined, reviewEnded: true }),
      );
      server.on("GET held-rows", () => answer(listOf([])));

      return refuse("not_reviewed_in_time");
    });
    await openReview(server);
    await press(button("Leave out row 5"));

    expect(leaveOutButtons()).toEqual([]);
    expect(notices()).toEqual([message("not_reviewed_in_time")]);
    expect(document.activeElement?.textContent).toBe(
      message("not_reviewed_in_time"),
    );
    expect(textBeside("Held for review")).toBe(
      `Held for review2These rows could be reviewed until ${DEADLINE}. Rows that are still held will be left out.`,
    );
    expect(remembered()).not.toMatch(/Person|Asym 5|File 5/);
  });

  it("close at the next read when the time ran out", async () => {
    holding(server, held(5));
    await openReview(server);
    server.shows(finished(1, 0, { reviewsHeld: undefined, reviewEnded: true }));
    server.on("GET held-rows", () => answer(listOf([])));
    await readAgain();

    expect(heading()).toBeNull();
    expect(notices()).toEqual([]);
    expect(document.activeElement).toBe(document.body);
    expect(remembered()).not.toMatch(/Person 5/);
  });

  describe.each([
    "access_refused",
    "import_not_found",
    "sign_in_needed",
  ] as const)("when the server answers %s", (code) => {
    it("leave the page and the memory after a press", async () => {
      holding(server, held(5), held(9));
      server.on("POST held-rows", () => {
        server.shows(finished(2, 0, { reviewsHeld: undefined }));
        server.on("GET held-rows", () => refuse(code));

        return refuse(code);
      });
      await openReview(server);
      await press(button("Leave out row 5"));

      expect(heading()).toBeNull();
      expect(remembered()).not.toMatch(/Person|File 5/);
    });

    it("leave the page and the memory after a read", async () => {
      holding(server, held(5), held(9));
      await openReview(server);
      expect(leaveOutButtons()).toHaveLength(2);
      server.on("GET held-rows", () => refuse(code));
      server.on("GET", () => {
        server.shows(finished(2, 0, { reviewsHeld: undefined }));

        return answer(finished(2, 0));
      });
      await readAgain();

      expect(heading()).toBeNull();
      expect(remembered()).not.toMatch(/Person|File 5/);
    });
  });

  it.each([
    ["the server can't answer", () => refuse("temporarily_unavailable")],
    [
      "nobody answers",
      async () => {
        await Promise.reject(new TypeError("offline"));

        return answer(listOf([]));
      },
    ],
  ])(
    "leave the page and the memory when %s, and come back with Try again",
    async (_, fails) => {
      holding(server, held(5), held(9));
      await openReview(server);
      button("Leave out row 9").focus();
      server.on("GET held-rows", fails);
      await readAgain();
      await pass(10_000);

      expect(leaveOutButtons()).toEqual([]);
      expect(remembered()).not.toMatch(/Person|File 5/);
      expect(notices()).toEqual([NOT_LOADED]);
      expect(document.activeElement?.textContent).toBe(NOT_LOADED);

      await press(button(PAGE_WORDS.tryAgain));
      expect(document.activeElement).toBe(button(PAGE_WORDS.tryAgain));
      await pass(10_000);

      expect(notices()).toEqual([NOT_LOADED]);

      holding(server, held(5), held(9));
      await press(button(PAGE_WORDS.tryAgain));

      expect(leaveOutButtons()).toHaveLength(2);
      expect(notices()).toEqual([]);
      expect(document.activeElement).toBe(heading());
    },
  );

  it("take no focus when the first read fails", async () => {
    holding(server, held(5));
    server.on("GET held-rows", () => refuse("temporarily_unavailable"));
    await openReview(server);

    expect(notices()).toEqual([NOT_LOADED]);
    expect(document.activeElement).toBe(document.body);
  });

  it.each([
    ["say that values are hidden", { valuesHidden: true as const }, 1],
    ["say nothing when none would be there", {}, 0],
  ])("%s", async (_, changes, times) => {
    holding(server, held(5));
    server.shows(finished(1, 0, { hidden: true, prepared: null }));
    server.on("GET held-rows", () => answer(listOf([], changes)));
    await openReview(server, "", true);

    expect(screen.queryAllByText(HELD_REVIEW_WORDS.hidden)).toHaveLength(times);
    expect(heading() === null).toBe(times === 0);
    expect(leaveOutButtons()).toEqual([]);
    expect(screen.queryByText(HELD_REVIEW_WORDS.note)).toBeNull();
  });

  it("show more on request, and go on with the first new row", async () => {
    holding(server, held(5), held(9));
    server.on("GET held-rows", ({ query }) =>
      answer(
        query.afterRow === "0"
          ? listOf([held(5)], { nextAfterRow: 5 })
          : listOf([held(9)]),
      ),
    );
    await openReview(server);
    expect(leaveOutButtons()).toHaveLength(1);
    await press(button("Show more rows"));

    expect(
      server.askedFor("GET held-rows").map(({ query }) => query.afterRow),
    ).toEqual(["0", "5"]);
    expect(leaveOutButtons()).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Show more rows" })).toBeNull();
    expect(document.activeElement).toBe(button("Leave out row 9"));
  });

  const inPagesOf = (size: number, rows: readonly number[]) => {
    server.shows(finished(rows.length, 0));
    server.on("GET held-rows", ({ query }) => {
      const after = Number(query.afterRow);
      const left = rows.filter((row) => row > after);
      const shown = left.slice(0, size);

      return answer(
        listOf(shown.map(held), {
          nextAfterRow: left.length > size ? (shown.at(-1) ?? null) : null,
        }),
      );
    });
  };

  it("go on with the first new row also while more rows remain", async () => {
    inPagesOf(2, [3, 4, 6, 7, 9]);
    await openReview(server);
    await press(button("Show more rows"));

    expect(leaveOutButtons()).toHaveLength(4);
    expect(document.activeElement).toBe(button("Leave out row 6"));

    await press(button("Show more rows"));

    expect(leaveOutButtons()).toHaveLength(5);
    expect(document.activeElement).toBe(button("Leave out row 9"));
  });

  it("wait with the focus on the button until the new rows are there, and leave it to a person who went on", async () => {
    inPagesOf(2, [3, 4, 6, 7, 9]);
    await openReview(server);
    const waiting = Promise.withResolvers<Response>();
    server.on("GET held-rows", async () => await waiting.promise);
    await press(button("Show more rows"));
    await pass(1000);
    expect(document.activeElement).toBe(button("Show more rows"));

    button("Leave out row 3").focus();
    waiting.resolve(answer(listOf([held(6), held(7)], { nextAfterRow: 7 })));
    await pass();

    expect(leaveOutButtons()).toHaveLength(4);
    expect(document.activeElement).toBe(button("Leave out row 3"));
  });

  it("take no focus from the button when they are only read again", async () => {
    inPagesOf(2, [3, 4, 6, 7, 9]);
    await openReview(server);
    await press(button("Show more rows"));
    button("Show more rows").focus();
    await readAgain();

    expect(leaveOutButtons()).toHaveLength(4);
    expect(document.activeElement).toBe(button("Show more rows"));
  });

  it("leave the page and the memory when a later page comes back with values hidden, and are read from the start afterwards", async () => {
    inPagesOf(2, [3, 4, 6, 7, 9]);
    await openReview(server);
    await press(button("Show more rows"));
    expect(leaveOutButtons()).toHaveLength(4);

    server.on("GET held-rows", () =>
      answer(listOf([], { valuesHidden: true })),
    );
    await press(button("Show more rows"));

    expect(screen.getAllByText(HELD_REVIEW_WORDS.hidden)).toHaveLength(1);
    expect(leaveOutButtons()).toEqual([]);
    expect(screen.queryByText(HELD_REVIEW_WORDS.note)).toBeNull();
    expect(screen.queryByRole("button", { name: "Show more rows" })).toBeNull();
    expect(document.body.textContent).not.toMatch(/Person|Asym \d|File \d/);
    expect(remembered()).not.toMatch(/Person|Asym \d|File \d/);
    expect(document.activeElement).toBe(heading());

    inPagesOf(2, [3, 4, 6]);
    const before = server.askedFor("GET held-rows").length;
    await readAgain();

    expect(
      server
        .askedFor("GET held-rows")
        .slice(before)
        .map(({ query }) => query.afterRow),
    ).toEqual(["0"]);
    expect(screen.queryByText(HELD_REVIEW_WORDS.hidden)).toBeNull();
    expect(leaveOutButtons()).toEqual([
      button("Leave out row 3"),
      button("Leave out row 4"),
    ]);
    expect(button("Show more rows")).toBeDefined();
  });

  it("give the focus back to nobody who has gone on", async () => {
    const { takeOut } = holding(server, held(5), held(9));
    const waiting = Promise.withResolvers<Response>();
    server.on("POST held-rows", async () => await waiting.promise);
    await openReview(server);
    await press(button("Leave out row 5"));
    pageHeading().focus();
    takeOut(5);
    waiting.resolve(answer(saved(7)));
    await pass();

    expect(screen.queryByText("Person 5")).toBeNull();
    expect(document.activeElement).toBe(pageHeading());
  });

  it("are counted for everybody within the ones left out", async () => {
    server.shows(finished(0, 4, { leftOutInReview: 3, notReviewedInTime: 1 }));
    await openReview(server);

    expect(textBeside("Left out")).toBe(
      "Left out4Left out by a reviewer3Left out: not reviewed in time1",
    );
  });

  it("stand in the history once for each reviewer, also below a newer line", async () => {
    const report = vi.spyOn(console, "error").mockImplementation(() => {});
    const did = "Left out held rows";

    const lines = [
      { revision: 7, who: "Ana Cruz", did, at: "2026-11-06T03:00:00.000Z" },
      { revision: 7, who: "Ben Diaz", did, at: "2026-11-06T02:00:00.000Z" },
      { revision: 7, who: "Ana Cruz", did, at: "2026-11-05T02:00:00.000Z" },
    ].map((line) => ({ ...line, when: line.at }));

    const newer = {
      revision: 8,
      who: "Ben Diaz",
      did: "Resumed the import",
      at: "2026-11-07T02:00:00.000Z",
      when: "2026-11-07T02:00:00.000Z",
    };

    const shown = () =>
      within(screen.getByRole("list", { name: HISTORY_WORDS.title }))
        .getAllByRole("listitem")
        .map(({ textContent }) => textContent);

    server.shows(finished(0, 3, { history: lines }));
    await openReview(server);
    expect(shown()).toEqual(lines.map(({ who, at }) => `${who}: ${did}${at}`));

    server.shows(finished(0, 3, { history: [newer, ...lines] }));
    await readAgain();
    expect(shown()).toEqual(
      [newer, ...lines.slice(0, 2)].map(
        (line) => `${line.who}: ${line.did}${line.at}`,
      ),
    );
    expect(report).not.toHaveBeenCalled();
  });
});
