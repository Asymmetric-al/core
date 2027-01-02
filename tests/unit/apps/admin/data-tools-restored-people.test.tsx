// @vitest-environment jsdom

import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { RowsAnswer } from "../../../../packages/api/src/admin/imports-migration/import-answers";
import {
  GROUP_WORDS,
  REASON_WORDS,
  RESTORE_WORDS,
  rowsDecided,
} from "../../../../packages/api/src/admin/imports-migration/import-words";
import type { ReviewGroup } from "../../../../packages/api/src/admin/imports-migration/plan-groups";
import {
  answer,
  button,
  CHOICES,
  decided,
  importWith,
  openReview,
  pageOf,
  pass,
  plainRow,
  press,
  reviewServer,
  rowNamed,
  SEARCH,
} from "./review-page-fixture";
import type { ReviewServer, Row } from "./review-page-fixture";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const ARCHIVED = "archived_by_import";
const HAPPENED = REASON_WORDS[ARCHIVED].happened;

const RESTORE = { choice: "use_match", label: RESTORE_WORDS.choice } as const;

type Reason = NonNullable<RowsAnswer["reasons"]>[number];

const NEXT_GROUP = { use_match: "fill_in", leave_out: "left_out" } as const;

const MADE = {
  fill_in: RESTORE,
  left_out: CHOICES.leave_out,
} as const;

type Place = "needs_decision" | keyof typeof MADE;

const rowAt = (row: number, group: Place): Row =>
  plainRow(row, group, {
    reason: { code: ARCHIVED, ...REASON_WORDS[ARCHIVED] },
    match: { record: `Person ${row}`, how: null },
    choices: [],
    notPossible: [],
    decision: group === "needs_decision" ? null : { id: 1, ...MADE[group] },
  });

const reasonAt = (group: Place, rows: number): Reason => ({
  code: ARCHIVED,
  ...REASON_WORDS[ARCHIVED],
  rows,
  ...(group !== "needs_decision" && { decided: MADE[group].label }),
  choices: [RESTORE, CHOICES.leave_out].flatMap((choice) =>
    group !== "needs_decision" && MADE[group].choice === choice.choice
      ? []
      : [{ ...choice, rows }],
  ),
});

let server: ReviewServer;

function archivedPeople(first: Place) {
  const rows = [2, 3];
  let place = first;
  let revision = 7;

  const show = () => {
    server.shows(importWith({ [place]: rows.length, new: 1 }, { revision }));
  };

  show();
  server.on("GET rows", ({ query, search }) => {
    if (query.group !== place) {
      return answer(pageOf([], { reasons: [] }));
    }

    return answer(
      pageOf(
        rows.map((row) => rowAt(row, place)),
        { reasons: search === null ? [reasonAt(place, rows.length)] : null },
      ),
    );
  });
  server.on("POST decisions", ({ sent }) => {
    place = sent.choice === "leave_out" ? "left_out" : NEXT_GROUP.use_match;
    revision += 1;
    show();

    return answer(decided({ decided: rows.length }));
  });
}

const cardOf = () => {
  const card = screen.getByRole("group", { name: HAPPENED }).closest("li");

  if (card === null) {
    throw new Error("The reason stands in no list");
  }

  return card;
};

const heading = (group: ReviewGroup) =>
  screen.getByRole("heading", { name: GROUP_WORDS[group] });

const decideAll = async (choice: string) => {
  await press(button(`${choice}: 2 rows`));
  await press(
    within(
      screen.getByRole("alertdialog", { name: "Decide 2 rows?" }),
    ).getByRole("button", { name: choice }),
  );
  await pass(2000);
};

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
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("#2598 people an Import reversal archived", () => {
  it("asks once for all of them and gives no row a choice of its own", async () => {
    archivedPeople("needs_decision");
    await openReview(server, "?group=needs_decision");

    expect(cardOf().textContent).toContain("2 rows need your decision.");

    for (const row of [2, 3]) {
      expect(rowNamed(row).textContent).toContain(HAPPENED);
      expect(within(rowNamed(row)).queryAllByRole("button")).toEqual([]);
    }

    await decideAll(RESTORE.label);

    expect(server.askedFor("POST decisions")).toMatchObject([
      {
        sent: {
          reason: ARCHIVED,
          choice: "use_match",
          planRevision: 2,
          seenRevision: 7,
        },
      },
    ]);
    expect(screen.queryByRole("heading", { name: "Row 2" })).toBeNull();
    expect(
      screen.getByText("2 rows decided.", { selector: "p" }),
    ).toBeDefined();
    expect(document.activeElement).toBe(heading("needs_decision"));
  });

  it.each([
    ["fill_in", RESTORE, CHOICES.leave_out],
    ["left_out", CHOICES.leave_out, RESTORE],
  ] as const)(
    "shows the decision in %s and changes it there for all of them",
    async (group, made, other) => {
      archivedPeople(group);
      await openReview(server, `?group=${group}`);

      expect(cardOf().textContent).toContain(HAPPENED);
      expect(cardOf().textContent).toContain(rowsDecided(2, made.label));
      expect(cardOf().textContent).not.toContain("your decision");
      expect(
        screen.queryByRole("button", { name: `${made.label}: 2 rows` }),
      ).toBeNull();

      await decideAll(other.label);

      expect(server.askedFor("POST decisions")).toMatchObject([
        { sent: { reason: ARCHIVED, choice: other.choice, seenRevision: 7 } },
      ]);
      expect(screen.queryByRole("heading", { name: "Row 2" })).toBeNull();
      expect(
        screen.getByText("2 rows decided.", { selector: "p" }),
      ).toBeDefined();
      expect(document.activeElement).toBe(heading(group));
    },
  );

  it.each([
    ["needs_decision", RESTORE],
    ["fill_in", CHOICES.leave_out],
    ["left_out", RESTORE],
  ] as const)(
    "takes the rows out of %s at once, also while the new list is still read",
    async (group, choice) => {
      archivedPeople(group);
      await openReview(server, `?group=${group}`);
      expect(rowNamed(2)).toBeDefined();

      server.on("POST decisions", () => {
        server.on(
          "GET rows",
          async () => await new Promise<Response>(() => {}),
        );

        return answer(decided({ decided: 2 }));
      });
      await decideAll(choice.label);

      expect(server.askedFor("GET rows")).toHaveLength(2);
      expect(screen.queryByRole("heading", { name: "Row 2" })).toBeNull();
      expect(screen.queryByRole("heading", { name: "Row 3" })).toBeNull();
    },
  );

  it("says who can decide when somebody can't open all of the people", async () => {
    server.shows(importWith({ needs_decision: 1, new: 1 }));
    server.on("GET rows", () =>
      answer(
        pageOf([rowAt(2, "needs_decision")], {
          notOpen: { rows: 1, label: "1 row isn't shown." },
          reasons: [
            {
              ...reasonAt("needs_decision", 1),
              nextStep: RESTORE_WORDS.notAllOpen,
              choices: [],
            },
          ],
        }),
      ),
    );
    await openReview(server, "?group=needs_decision");

    const [card] = screen.getAllByText(RESTORE_WORDS.notAllOpen, {
      exact: false,
    });

    expect(card?.closest("li")?.textContent).toContain(HAPPENED);
    expect(card?.closest("li")?.textContent).not.toContain("your decision");
    expect(screen.queryByRole("group", { name: HAPPENED })).toBeNull();
    expect(screen.queryByRole("button", { name: /: \d+ rows?$/ })).toBeNull();
  });

  it("doesn't offer the decision for a part of the rows", async () => {
    archivedPeople("fill_in");
    await openReview(server, "?group=fill_in");
    fireEvent.change(screen.getByRole("textbox", { name: SEARCH }), {
      target: { value: "row2" },
    });
    await pass(2000);

    expect(server.askedFor("GET rows").map(({ search }) => search)).toEqual([
      null,
      "row2",
    ]);
    expect(screen.queryByRole("group", { name: HAPPENED })).toBeNull();
  });
});
