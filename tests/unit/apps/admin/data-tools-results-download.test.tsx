// @vitest-environment jsdom

import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ImportAnswer } from "../../../../packages/api/src/admin/imports-migration/import-answers";
import {
  button,
  importWith,
  openReview,
  reviewServer,
} from "./review-page-fixture";
import type { ReviewServer } from "./review-page-fixture";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const INCLUDES =
  "Includes rows that weren't saved, were left out or are held for review.";

const GO_ON = "Go on with this import to bring in the rows it didn't reach.";

const SEND = "Send these rows in a new import.";

const ended = (changes: Partial<ImportAnswer>): ImportAnswer =>
  importWith(
    { new: 2, held: 1, left_out: 1 },
    {
      confirmed: true,
      status: { code: "stopped", label: "Stopped" },
      finishedAt: "1 May 2027, 09:00",
      ...changes,
    },
  );

describe("downloads on the results of an import", () => {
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

  const opened = async (view: ImportAnswer) => {
    server.shows(view);
    await openReview(server);
  };

  describe("#2567 the rows that did not come in", () => {
    it("counts what the server counts and names one next step for open rows", async () => {
      await opened(ended({ didNotComeIn: { rows: 7, open: 3 } }));

      expect(button("Download 7 rows")).toBeDefined();
      expect(screen.getByText(INCLUDES, { exact: false })).toBeDefined();
      expect(screen.getByText(SEND)).toBeDefined();
      expect(screen.queryByText(GO_ON)).toBeNull();
    });

    it("sends a person who can continue there first", async () => {
      await opened(
        ended({
          didNotComeIn: { rows: 7, open: 3 },
          resume: { remaining: 3 },
        }),
      );

      expect(screen.getByText(GO_ON)).toBeDefined();
      expect(screen.queryByText(SEND)).toBeNull();
    });

    it("names no next step without an open row", async () => {
      await opened(ended({ didNotComeIn: { rows: 7, open: 0 } }));

      expect(button("Download 7 rows")).toBeDefined();
      expect(screen.queryByText(SEND)).toBeNull();
      expect(screen.queryByText(GO_ON)).toBeNull();
    });

    it("offers nothing when the server names no rows", async () => {
      await opened(ended({}));

      expect(screen.queryByRole("button", { name: /^Download/u })).toBeNull();
    });

    it("keeps the button for left-out and held rows while the import runs", async () => {
      await opened(ended({ finishedAt: null }));

      expect(button("Download 2 rows")).toBeDefined();
      expect(screen.queryByText(INCLUDES, { exact: false })).toBeNull();
    });
  });
});
