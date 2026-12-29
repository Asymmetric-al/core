// @vitest-environment jsdom

import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ImportAnswer } from "../../../../packages/api/src/admin/imports-migration/import-answers";
import { RESULT_WORDS } from "../../../../packages/api/src/admin/imports-migration/import-words";
import {
  importWith,
  NO_OUTCOMES,
  openReview,
  reviewServer,
} from "./review-page-fixture";
import type { ReviewServer } from "./review-page-fixture";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const DEADLINE = "4 Dec 2026, 10:42 Indochina Time";

const finished = (
  leftOut: number,
  held: number,
  changes: Partial<ImportAnswer>,
): ImportAnswer =>
  importWith(
    { new: 2, left_out: leftOut, held },
    {
      confirmed: true,
      status: { code: "needs_attention", label: "Needs attention" },
      outcomes: { ...NO_OUTCOMES, written: 2 },
      summary: [
        { code: "added", label: "Added", count: 2 },
        { code: "left_out", label: "Left out", count: leftOut },
        { code: "held", label: "Held for review", count: held },
      ],
      ...changes,
    },
  );

describe("held rows on a finished import", () => {
  let server: ReviewServer;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("matchMedia", () =>
      Object.assign(new EventTarget(), { matches: false }),
    );
    server = reviewServer();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  const show = async (view: ImportAnswer) => {
    server.shows(view);
    await openReview(server);
  };

  const textBeside = (label: string) =>
    within(screen.getByRole("region", { name: RESULT_WORDS.others }))
      .getByText(label)
      .closest("li")?.textContent;

  it("show the review deadline beside their number", async () => {
    await show(
      finished(1, 2, { reviewDeadline: DEADLINE, reviewEnded: false }),
    );

    expect(textBeside("Held for review")).toBe(
      `Held for review2These rows can be reviewed until ${DEADLINE}. Rows that are still held then are left out.`,
    );
    expect(textBeside("Left out")).toBe("Left out1");
  });

  it("say when the time to review is over", async () => {
    await show(finished(1, 2, { reviewDeadline: DEADLINE, reviewEnded: true }));

    expect(textBeside("Held for review")).toBe(
      `Held for review2These rows could be reviewed until ${DEADLINE}. Rows that are still held will be left out.`,
    );
  });

  it("count the rows nobody reviewed in time within the ones left out", async () => {
    await show(finished(3, 0, { reviewDeadline: null, notReviewedInTime: 2 }));

    expect(textBeside("Left out")).toBe(
      "Left out3Left out: not reviewed in time2",
    );
    expect(textBeside("Held for review")).toBe("Held for review0");
    expect(screen.queryByText(/deadline|ended on/)).toBeNull();
  });
});
