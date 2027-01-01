// @vitest-environment jsdom

import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ImportAnswer } from "../../../../packages/api/src/admin/imports-migration/import-answers";
import { PAGE_WORDS } from "../../../../packages/api/src/admin/imports-migration/import-words";
import { OUTCOMES } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import type { OutcomeCode } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import {
  answer,
  button,
  checking,
  importWith,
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

const CANCEL = "Cancel import";
const STOP = "Stop after this batch";
const RESUME = "Go on with this import";

const STAYS =
  "Rows that are already saved stay. Prepare reversal is the way to take them back.";

const NOTHING_YET = "Nothing has been saved yet, and nothing will be.";

const LATEST =
  "This page now shows the latest version. Look at it before you go on.";

const running = (
  written: number,
  changes: Partial<ImportAnswer> = {},
): ImportAnswer =>
  importWith(
    { new: 150 },
    {
      confirmed: true,
      status: { code: "importing", label: "Importing" },
      outcomes: { ...NO_OUTCOMES, written },
      end:
        written === 0
          ? { wish: "cancel", label: CANCEL, note: NOTHING_YET }
          : { wish: "stop", label: STOP, note: STAYS },
      ...changes,
    },
  );

const cancelled = running(0, {
  status: { code: "stopped", label: "Stopped" },
  notice: "This import was canceled before it saved anything.",
  end: null,
});

const stopping = running(100, {
  status: { code: "stopping", label: "Stopping" },
  notice: "This import is stopping.",
  end: null,
});

const stoppedHalfway = (changes: Partial<ImportAnswer> = {}) =>
  running(100, {
    status: { code: "needs_attention", label: "Needs attention" },
    notice: "This import stopped because Kim no longer had permission.",
    end: null,
    resume: { remaining: 50 },
    ...changes,
  });

const reviewHeading = () =>
  screen.getByRole("heading", { name: "Review and import" });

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
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const alerts = () =>
  screen
    .queryAllByRole("alert")
    .map(({ textContent }) => textContent)
    .filter((text) => text !== "");

describe("#2576 ending an import from its page", () => {
  it("cancels it, says so, and keeps the focus on the page", async () => {
    server.shows(running(0));
    server.on("POST end", () => {
      server.shows(cancelled);

      return answer(saved());
    });
    await openReview(server);

    expect(
      screen.getByRole("button", { name: CANCEL, description: NOTHING_YET }),
    ).toBeDefined();
    await press(button(CANCEL));

    expect(server.askedFor("POST end")).toMatchObject([
      { sent: { wish: "cancel" } },
    ]);
    expect(screen.queryByRole("button", { name: CANCEL })).toBeNull();
    expect(
      screen.getByText("This import was canceled before it saved anything."),
    ).toBeDefined();
    await pass(1500);
    expect(server.spoken).toContain(
      "Stopped. This import was canceled before it saved anything.",
    );
    expect(document.activeElement).toBe(reviewHeading());
  });

  it("says beside Stop what stays, and shows the end while it comes", async () => {
    server.shows(running(100));
    server.on("POST end", () => {
      server.shows(stopping);

      return answer(saved());
    });
    await openReview(server);

    expect(screen.getByText(STAYS)).toBeDefined();
    expect(
      screen.getByRole("button", { name: STOP, description: STAYS }),
    ).toBeDefined();
    await press(button(STOP));

    expect(server.askedFor("POST end")).toMatchObject([
      { sent: { wish: "stop" } },
    ]);
    expect(screen.queryByRole("button", { name: STOP })).toBeNull();
    await pass(1500);
    expect(server.spoken.at(-1)).toMatch(/^Stopping\. /u);
    expect(document.activeElement).toBe(reviewHeading());

    server.shows(
      running(100, {
        status: { code: "needs_attention", label: "Needs attention" },
        notice: "A person stopped this import.",
        summary: [{ code: "not_reached", label: "Not reached", count: 50 }],
        end: null,
      }),
    );
    await pass(4000);

    expect(server.spoken).toContain(
      "Needs attention. A person stopped this import.",
    );
    expect(screen.getByText("Not reached")).toBeDefined();
    expect(screen.queryByText("Still to do")).toBeNull();
  });

  it("shows both uncertain and untouched rows, and promises no reversal before it is possible", async () => {
    server.shows(
      running(40, {
        status: { code: "needs_attention", label: "Needs attention" },
        end: null,
        rowsUnsure: true,
        summary: [
          { code: "added", label: "Added", count: 40 },
          { code: "partly_saved", label: "Partly saved", count: 1 },
          { code: "no_result", label: "No result", count: 59 },
          { code: "not_reached", label: "Not reached", count: 50 },
        ],
        reversalDeadline: "4 December 2026, 10:42 AM Indochina Time",
        reversalHint: "in 30 days",
      }),
    );
    await openReview(server);
    const results = screen.getByRole("region", { name: "Results" });
    expect(results.textContent).toContain("Not reached50");
    expect(results.textContent).toContain("Partly saved1");
    expect(results.textContent).toContain("No result59");

    for (const label of ["Partly saved", "No result"]) {
      expect(
        screen
          .getByText(label)
          .closest('[data-slot="metric-card"]')
          ?.getAttribute("data-tone"),
        label,
      ).toBe("attention");
    }

    expect(document.body.textContent).not.toMatch(
      /revers|4 December 2026|in 30 days/iu,
    );
  });

  it.each([0, 100])(
    "doesn't say Not reached for rows that may have been saved, with %i rows recorded",
    async (written) => {
      server.shows(
        running(written, {
          status: { code: "needs_attention", label: "Needs attention" },
          notice: "We couldn't confirm whether some rows were saved.",
          end: null,
          rowsUnsure: true,
          summary: [
            { code: "no_result", label: "No result", count: 150 - written },
          ],
        }),
      );
      await openReview(server);

      const results = screen.getByRole("region", { name: "Results" });

      expect(results.textContent).toContain(`Added${written}`);
      expect(results.textContent).toContain(`No result${150 - written}`);
      expect(screen.queryByText("Not reached")).toBeNull();
      expect(screen.queryByText("Still to do")).toBeNull();
    },
  );

  it("offers Stop when rows were saved before Cancel arrived, and never stops by itself", async () => {
    server.shows(running(0));
    server.on("POST end", () => {
      server.shows(running(100));

      return refuse("import_has_started_saving");
    });
    await openReview(server);
    await press(button(CANCEL));

    expect(server.askedFor("POST end")).toHaveLength(1);
    expect(
      screen.getByText("This import has started saving rows."),
    ).toBeDefined();
    expect(screen.getByText(LATEST)).toBeDefined();
    expect(button(STOP)).toBeDefined();
    expect(screen.queryByRole("button", { name: CANCEL })).toBeNull();
    expect(document.activeElement).toBe(reviewHeading());
  });

  it("shows how it went when the import was over before the press arrived", async () => {
    server.shows(running(100));
    server.on("POST end", () => {
      server.shows(
        running(150, { status: { code: "done", label: "Done" }, end: null }),
      );

      return refuse("import_ended");
    });
    await openReview(server);
    await press(button(STOP));

    expect(screen.getByText("This import is already over.")).toBeDefined();
    expect(screen.getByText(LATEST)).toBeDefined();
    expect(screen.queryByRole("button", { name: STOP })).toBeNull();
  });

  it("clears a missing-answer message when the import moves on", async () => {
    server.shows(running(100));
    server.on("POST end", () => {
      throw new TypeError("Failed to fetch");
    });
    await openReview(server);
    await press(button(STOP));
    await pass(4000);

    const message = /We didn't get an answer/u;

    expect(screen.getByText(message)).toBeDefined();
    server.shows(stopping);
    await readAgain();
    expect(screen.queryByText(message)).toBeNull();
  });

  it("says that Cancel came too late when Stop replaces it after the lost answer", async () => {
    server.shows(running(0));
    server.on("POST end", () => {
      throw new TypeError("Failed to fetch");
    });
    await openReview(server);
    await press(button(CANCEL));
    await pass(4000);
    expect(alerts()).toEqual([PAGE_WORDS.notKnown]);
    server.shows(running(100));
    await readAgain();

    const { reason, nextStep } = OUTCOMES.import_has_started_saving;

    expect(button(STOP)).toBeDefined();
    expect(alerts()).toEqual([`${reason}${nextStep}`]);
  });

  describe("when no answer comes and the import moves on meanwhile", () => {
    const WAITING = {
      status: { code: "waiting_to_start", label: "Waiting to start" },
    } as const;

    const goesUnanswered = async (
      before: ImportAnswer,
      label: string,
      after: ImportAnswer,
      address = "POST end",
    ) => {
      const reached = Promise.withResolvers<null>();
      server.shows(before);
      server.on(address, async () => {
        await reached.promise;

        return refuse("temporarily_unavailable");
      });
      await openReview(server);
      await press(button(label));
      server.shows(after);
      await readAgain();
      expect(alerts()).toEqual([]);
      reached.resolve(null);
      await pass(8000);
      expect(server.askedFor(address)).toHaveLength(4);

      return alerts();
    };

    it("says that Cancel came too late, and what the person can still do", async () => {
      const told = await goesUnanswered(
        running(0, WAITING),
        CANCEL,
        running(100),
      );

      const { reason, nextStep } = OUTCOMES.import_has_started_saving;

      expect(told).toEqual([`${reason}${nextStep}`]);
      expect(button(STOP)).toBeDefined();
    });

    it.each([
      ["Cancel", CANCEL, 0],
      ["Stop", STOP, 100],
    ])(
      "says so beside %s as long as it is still offered",
      async (_what, label, written) => {
        const told = await goesUnanswered(
          running(written, WAITING),
          label,
          running(written),
        );

        expect(told).toEqual([PAGE_WORDS.notKnown]);
        expect(button(label)).toBeDefined();
      },
    );

    it.each([
      ["Cancel", CANCEL, 0],
      ["Stop", STOP, 100],
    ])(
      "goes on saying so beside %s when the status changes afterwards",
      async (_what, label, written) => {
        server.shows(running(written, WAITING));
        server.on("POST end", () => refuse("temporarily_unavailable"));
        await openReview(server);
        await press(button(label));
        await pass(4000);
        expect(alerts()).toEqual([PAGE_WORDS.notKnown]);
        server.shows(running(written));
        await readAgain();
        expect(button(label)).toBeDefined();
        expect(alerts()).toEqual([PAGE_WORDS.notKnown]);

        server.shows(cancelled);
        await readAgain();
        expect(alerts()).toEqual([]);
      },
    );

    it("says no more about Stop after the import stopped, also when it goes on again", async () => {
      server.shows(running(100));
      server.on("POST end", () => refuse("temporarily_unavailable"));
      await openReview(server);
      await press(button(STOP));
      await pass(4000);
      expect(alerts()).toEqual([PAGE_WORDS.notKnown]);
      server.shows(stopping);
      await readAgain();
      expect(alerts()).toEqual([]);
      server.shows(running(100));
      await readAgain();

      expect(button(STOP)).toBeDefined();
      expect(alerts()).toEqual([]);
    });

    it("leaves it at the status when the import is stopping or over", async () => {
      await expect(
        goesUnanswered(running(100), STOP, stopping),
      ).resolves.toEqual([]);
      cleanup();
      server.asked.splice(0);
      await expect(
        goesUnanswered(running(0, WAITING), CANCEL, cancelled),
      ).resolves.toEqual([]);
    });

    it("leaves it at the status when the import goes on already", async () => {
      await expect(
        goesUnanswered(stoppedHalfway(), RESUME, running(100), "POST resume"),
      ).resolves.toEqual([]);
      expect(button(STOP)).toBeDefined();
    });
  });

  it.each([
    ["done", "Done"],
    ["needs_attention", "Needs attention"],
    ["stopped", "Stopped"],
    ["failed", "Failed"],
  ] as const)(
    "drops a late Cancel refusal when its refresh finds the import %s",
    async (code, label) => {
      server.shows(
        running(0, {
          status: { code: "waiting_to_start", label: "Waiting to start" },
        }),
      );
      server.on("POST end", () => {
        server.shows(
          running(code === "done" ? 150 : 0, {
            status: { code, label },
            end: null,
          }),
        );

        return refuse("import_has_started_saving");
      });
      await openReview(server);
      await press(button(CANCEL));

      expect(
        screen.getByText(label, { selector: "[data-status]" }),
      ).toBeDefined();
      expect(
        screen.queryByText("This import has started saving rows."),
      ).toBeNull();
      expect(screen.queryByText(LATEST)).toBeNull();
    },
  );

  it("keeps a lost Confirm answer only until the review is left, even if it returns", async () => {
    const ready = importWith({ new: 2 }, { confirm: "Add 2 people" });
    const message = /We didn't get an answer/u;

    server.shows(ready);
    server.on("POST confirm", () => {
      throw new TypeError("Failed to fetch");
    });
    await openReview(server);
    await press(button("Add 2 people"));
    await pass(4000);
    expect(screen.getByText(message)).toBeDefined();
    await readAgain();
    expect(screen.getByText(message)).toBeDefined();

    server.shows({ ...checking(true), revision: 8 });
    await readAgain();
    expect(screen.queryByText(message)).toBeNull();

    server.shows({ ...ready, revision: 9 });
    await readAgain();
    expect(button("Add 2 people")).toBeDefined();
    expect(screen.queryByText(message)).toBeNull();
  });

  it("keeps a refusal through its own refresh and clears the message at the next status", async () => {
    server.shows(
      running(0, {
        status: { code: "waiting_to_start", label: "Waiting to start" },
      }),
    );
    server.on("POST end", () => {
      server.shows(running(100));

      return refuse("import_has_started_saving");
    });
    await openReview(server);
    await press(button(CANCEL));

    const message = "This import has started saving rows.";

    expect(screen.getByText(message)).toBeDefined();
    expect(button(STOP)).toBeDefined();
    server.shows(
      running(150, { status: { code: "done", label: "Done" }, end: null }),
    );
    await readAgain();
    expect(screen.queryByText(message)).toBeNull();
    expect(screen.queryByText(LATEST)).toBeNull();
  });

  it.each([
    [0, CANCEL, "Canceling…"],
    [100, STOP, "Stopping…"],
  ] as const)(
    "shows a busy label after %i written rows",
    async (written, label, busy) => {
      const post = Promise.withResolvers<Response>();
      server.shows(running(written));
      server.on("POST end", async () => await post.promise);
      await openReview(server);
      await press(button(label));

      try {
        expect(button(busy).getAttribute("aria-disabled")).toBe("true");
        await press(button(busy));
        expect(server.askedFor("POST end")).toHaveLength(1);
      } finally {
        post.resolve(answer(saved()));
        await pass();
      }
    },
  );

  it("explains a missing permission check where Stop would be", async () => {
    server.shows(running(100, { end: null, endUnchecked: true }));
    await openReview(server);

    expect(
      screen.getByText(
        "We couldn't check if you may cancel or stop this import.",
      ),
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: STOP })).toBeNull();
    server.shows(running(100));
    await readAgain();
    expect(button(STOP)).toBeDefined();
    expect(screen.queryByText(/We couldn't check/u)).toBeNull();
  });

  it("asks with the same operation when no answer came", async () => {
    let presses = 0;
    server.shows(running(100));
    server.on("POST end", () => {
      presses += 1;

      if (presses === 1) {
        throw new TypeError("Failed to fetch");
      }

      server.shows(stopping);

      return answer(saved());
    });
    await openReview(server);
    await press(button(STOP));
    await pass(5000);

    const [first, second] = server.askedFor("POST end");

    expect(second?.sent.operationId).toBe(first?.sent.operationId);
    expect(screen.queryByRole("button", { name: STOP })).toBeNull();
  });

  const refuseResume = async (
    code: OutcomeCode,
    after: Partial<ImportAnswer>,
  ) => {
    server.shows(stoppedHalfway());
    server.on("POST resume", () => {
      server.shows(stoppedHalfway(after));

      return refuse(code);
    });
    await openReview(server);
    await press(button(RESUME));
    await pass(2000);
    expect(server.askedFor("POST resume")).toHaveLength(1);
  };

  it.each([
    ["replace_not_held", {}],
    ["rows_no_longer_kept", {}],
    ["import_ended", {}],
    ["import_ended", { status: { code: "done", label: "Done" } }],
    ["changed_elsewhere", {}],
    ["access_refused", {}],
  ] as const)(
    "moves the focus to the reason when %s takes the button to go on away: %o",
    async (code, after) => {
      await refuseResume(code, { resume: undefined, ...after });

      expect(screen.queryByRole("button", { name: RESUME })).toBeNull();

      const reason = screen
        .getByText(OUTCOMES[code].reason)
        .closest<HTMLElement>('[data-slot="alert"]');

      expect(reason).not.toBeNull();
      expect(document.activeElement).toBe(reason);
    },
  );

  it("moves the focus to the heading when a slow page comes back without the button to go on", async () => {
    server.shows(stoppedHalfway());
    server.on("POST resume", () => {
      server.on("GET", async () => {
        await new Promise((resolve) => {
          setTimeout(resolve, 1000);
        });

        return answer(stoppedHalfway({ resume: undefined }));
      });

      return refuse("access_refused");
    });
    await openReview(server);
    await press(button(RESUME));
    expect(screen.queryByRole("heading", { level: 3 })).toBeNull();
    await pass(2000);

    expect(screen.queryByRole("button", { name: RESUME })).toBeNull();
    expect(document.activeElement).toBe(reviewHeading());
  });

  it("keeps the button to go on and the focus while another import runs", async () => {
    await refuseResume("other_import_running", {});

    expect(
      screen.getByText(OUTCOMES.other_import_running.reason),
    ).toBeDefined();
    expect(document.activeElement).toBe(button(RESUME));
  });

  it("moves no focus when a button that nobody held changes by itself", async () => {
    server.shows(running(0));
    await openReview(server);
    server.shows(running(100));
    await readAgain();

    expect(button(STOP)).toBeDefined();
    expect(document.activeElement).toBe(document.body);
  });

  it("offers nothing to a person who may not start imports", async () => {
    server.shows(running(100, { end: null }));
    await openReview(server);

    expect(screen.queryByRole("button", { name: STOP })).toBeNull();
    expect(screen.queryByText(STAYS)).toBeNull();
  });

  it("shows the refused rows of an import that saved nothing", async () => {
    server.shows(
      running(0, {
        status: { code: "failed", label: "Failed" },
        outcomes: { ...NO_OUTCOMES, notWritten: 2 },
        notice: "This import stopped because of a problem on our side.",
        end: null,
      }),
    );
    await openReview(server);

    expect(screen.getByRole("heading", { name: "Not added" })).toBeDefined();
    expect(
      screen.getByText("This import stopped because of a problem on our side."),
    ).toBeDefined();
  });
});
