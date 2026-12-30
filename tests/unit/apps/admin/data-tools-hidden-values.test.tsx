// @vitest-environment jsdom

import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  ImportAnswer,
  OutcomesAnswer,
} from "../../../../packages/api/src/admin/imports-migration/import-answers";
import {
  ADDITION_WORDS,
  restrictionsNotSaved,
} from "../../../../packages/api/src/admin/imports-migration/import-words";
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import {
  answer,
  importWith,
  NO_OUTCOMES,
  openReview,
  pass,
  readAgain,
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
    server = reviewServer();
  });

  afterEach(() => {
    cleanup();
    server.observer.disconnect();
    getQueryClient().clear();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("keeps no note that was read before, also before the new answer is there", async () => {
    server.shows(finished());
    server.on("GET outcomes", () => answer(outcomesPage([notAdded(2)])));
    await openReview(server);

    for (const note of NOTES) {
      expect(screen.getByText(note)).toBeDefined();
    }

    const waiting = Promise.withResolvers<null>();
    server.shows(finished({ hidden: true, prepared: null }));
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
});
