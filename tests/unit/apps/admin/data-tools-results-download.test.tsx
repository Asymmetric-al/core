// @vitest-environment jsdom

import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ImportAnswer } from "../../../../packages/api/src/admin/imports-migration/import-answers";
import { OUTCOMES } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import {
  button,
  importWith,
  openReview,
  pass,
  press,
  refuse,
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

  describe("#2584 the results as a file", () => {
    const EXCEL = "Download for Excel";
    const CSV = "Download as CSV";

    const offered = (changes: Partial<ImportAnswer> = {}) =>
      ended({
        resultsDownload: true,
        outcomes: {
          ...ended({}).outcomes,
          written: 2,
          notWritten: 1,
        },
        ...changes,
      });

    const asked = () =>
      server.askedFor("POST download-results").map(({ sent }) => sent);

    const handedOver: string[] = [];

    beforeEach(() => {
      handedOver.length = 0;
      vi.stubGlobal(
        "URL",
        class extends URL {
          static override createObjectURL() {
            return "blob:results";
          }

          static override revokeObjectURL = vi.fn();
        },
      );
      vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
        function click(this: HTMLAnchorElement) {
          handedOver.push(this.download);
        },
      );
      server.on("POST download-results", () => new Response("file"));
    });

    it("promises the results a person can export and nothing about each row", async () => {
      await opened(offered());

      expect(
        screen.getByText("The file lists the results you can export."),
      ).toBeDefined();
    });

    it("gives all results or one list, for Excel first and as CSV", async () => {
      await opened(offered());

      expect(
        screen
          .getAllByRole("button", { name: /for Excel|as CSV/u })
          .map(({ textContent }) => textContent),
      ).toEqual([EXCEL, CSV]);
      await press(button(EXCEL));

      const list = screen.getByRole("combobox", { name: "Which results?" });
      fireEvent.click(list);
      await pass();
      expect(
        screen.getAllByRole("option").map(({ textContent }) => textContent),
      ).toEqual(["All results", "Added", "Not added"]);
      const notAdded = screen.getByRole("option", { name: "Not added" });
      fireEvent.mouseMove(notAdded);
      await pass();
      fireEvent.pointerDown(notAdded);
      fireEvent.click(notAdded);
      await pass(500);
      await press(button(CSV));

      expect(asked()).toEqual([
        { planRevision: 2, form: "xlsx" },
        { planRevision: 2, form: "csv", results: "not_added" },
      ]);
      expect(handedOver).toEqual(["import-results.xlsx", "import-results.csv"]);
    });

    it("keeps the pressed button in place while the file is made", async () => {
      let give = (_file: Response) => {};

      server.on(
        "POST download-results",
        async () =>
          await new Promise<Response>((resolve) => {
            give = resolve;
          }),
      );
      await opened(offered());
      await press(button(CSV));
      const busy = button("Preparing download…");
      expect(document.activeElement).toBe(busy);
      await press(button(EXCEL));
      expect(asked()).toHaveLength(1);
      give(new Response("file"));
      await pass();
      expect(button(CSV)).toBe(busy);
      expect(handedOver).toEqual(["import-results.csv"]);
    });

    it.each([
      "export_limit_reached",
      "no_results_to_download",
      "download_over_limit",
      "access_refused",
    ] as const)("says why it gave no file and what to do: %s", async (code) => {
      server.on("POST download-results", () => refuse(code));
      await opened(offered());
      await press(button(EXCEL));
      const { reason, nextStep } = OUTCOMES[code];

      const section = within(
        screen.getByRole("region", { name: "Download the results" }),
      );

      expect(section.getByText(reason)).toBeDefined();
      expect(section.getByText(nextStep)).toBeDefined();
      expect(handedOver).toEqual([]);
    });

    it("gives the file on the next click after the password", async () => {
      server.on("POST download-results", () => refuse("identity_check_needed"));
      await opened(offered());
      await press(button(EXCEL));
      expect(
        screen.getByText(OUTCOMES.identity_check_needed.nextStep),
      ).toBeDefined();
      server.on("POST download-results", () => new Response("file"));
      await press(button(EXCEL));
      expect(
        screen.queryByText(OUTCOMES.identity_check_needed.nextStep),
      ).toBeNull();
      expect(handedOver).toEqual(["import-results.xlsx"]);
    });

    it("makes no file of an answer that breaks off", async () => {
      server.on(
        "POST download-results",
        () =>
          new Response(
            new ReadableStream({
              pull(controller) {
                controller.error(new Error("broken"));
              },
            }),
          ),
      );
      await opened(offered());
      await press(button(CSV));
      expect(
        screen.getByText("The results couldn't be downloaded."),
      ).toBeDefined();
      expect(handedOver).toEqual([]);
    });

    it.each([
      { resultsDownload: undefined },
      { hidden: true },
      { finishedAt: null, resultsDownload: undefined },
    ])("offers nothing for %o", async (changes) => {
      await opened(offered(changes));
      expect(screen.queryByText("Download the results")).toBeNull();
      expect(screen.queryByRole("button", { name: EXCEL })).toBeNull();
    });
  });
});
