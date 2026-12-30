// @vitest-environment jsdom

import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ImportAnswer } from "../../../../packages/api/src/admin/imports-migration/import-answers";
import { RESULT_WORDS } from "../../../../packages/api/src/admin/imports-migration/import-words";
import {
  ID,
  importWith,
  NO_OUTCOMES,
  openReview,
  reviewServer,
} from "./review-page-fixture";
import type { ReviewServer } from "./review-page-fixture";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const PEOPLE = `/crm/people?import=${ID}`;

const finished = (changes: Partial<ImportAnswer>): ImportAnswer =>
  importWith(
    { new: 2 },
    {
      confirmed: true,
      status: { code: "done", label: "Done" },
      outcomes: { ...NO_OUTCOMES, written: 2 },
      summary: [{ code: "added", label: "Added", count: 2 }],
      ...changes,
    },
  );

describe("#2580 the way from an import to its people", () => {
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

  const linkIn = async (view: ImportAnswer) => {
    server.shows(view);
    await openReview(server);

    return screen.queryByRole("link", { name: RESULT_WORDS.viewPeople });
  };

  it("stands on the results of a finished import, once", async () => {
    const link = await linkIn(finished({ peopleLink: { path: PEOPLE } }));

    expect(link?.getAttribute("href")?.endsWith(PEOPLE)).toBe(true);
  });

  it("is missing when the server gives no address", async () => {
    await expect(linkIn(finished({}))).resolves.toBeNull();
  });
});
