// @vitest-environment jsdom

import { act, cleanup, render, screen, within } from "@testing-library/react";
import { Activity } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ImportSteps } from "../../../../apps/admin/features/data-tools/import-page/import-steps";
import { QueryClientProvider } from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { NuqsTestingAdapter } from "../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";
import type { ImportAnswer } from "../../../../packages/api/src/admin/imports-migration/import-answers";
import {
  FILING_WORDS,
  PAGE_WORDS,
  RESULT_WORDS,
  STATUS_WORDS,
} from "../../../../packages/api/src/admin/imports-migration/import-words";
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import {
  answer,
  button,
  checking,
  ID,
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

type Code = ImportAnswer["status"]["code"];

const STOP = "Stop after this batch";
const CAN_LEAVE = "You can leave this page.";
const PERSON_STOPPED = "A person stopped this import.";

const LATEST =
  "This page now shows the latest version. Look at it before you go on.";

const at = (
  code: Code,
  written = 0,
  changes: Partial<ImportAnswer> = {},
): ImportAnswer =>
  importWith(
    { new: 12_000 },
    {
      confirmed: true,
      status: { code, label: STATUS_WORDS[code] },
      outcomes: { ...NO_OUTCOMES, written },
      ...changes,
    },
  );

const saving = (written: number) =>
  at("importing", written, {
    notice: CAN_LEAVE,
    end: { wish: "stop", label: STOP, note: "Saved rows stay." },
  });

const ENDINGS = [
  ["done", "This import is finished.", "success", 12_000],
  ["needs_attention", "This import needs attention.", "warning", 3000],
  ["stopped", "This import was stopped.", "warning", 0],
  ["failed", "This import couldn't be finished.", "destructive", 0],
] as const;

const RUNNING = [
  "checking_file",
  "waiting_to_start",
  "importing",
  "stopping",
] as const;

const banner = (title: string) => screen.getByRole("group", { name: title });

let server: ReviewServer;
let visibility: DocumentVisibilityState;

const turnTab = async (next: DocumentVisibilityState) => {
  visibility = next;
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(50);
  });
};

const reads = () => server.askedFor("GET").length;

const readsWithin = async (ms: number) => {
  const before = reads();
  await pass(ms);

  return reads() - before;
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: false }),
  );
  visibility = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(
    () => visibility,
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

describe("#2580 when the page reads again by itself", () => {
  it.each(RUNNING)("goes on reading while the import is %s", async (code) => {
    server.shows(code === "checking_file" ? checking(true) : at(code));
    await openReview(server);

    await expect(readsWithin(16_000)).resolves.toBeGreaterThanOrEqual(3);
  });

  it.each([
    "draft",
    "ready_to_review",
    "done",
    "needs_attention",
    "stopped",
    "failed",
    "discarded",
  ] as const)(
    "reads a %s import once, also when the tab comes back",
    async (code) => {
      server.shows(
        code === "draft" || code === "ready_to_review" || code === "discarded"
          ? importWith(
              { new: 2 },
              { status: { code, label: STATUS_WORDS[code] } },
            )
          : at(code),
      );
      await openReview(server);

      expect(reads()).toBe(1);
      await pass(60_000);
      await turnTab("hidden");
      await turnTab("visible");
      await pass(60_000);
      expect(reads()).toBe(1);
    },
  );

  it("rests while the tab is hidden, and reads at once when it comes back", async () => {
    server.shows(saving(3000));
    await openReview(server);
    await turnTab("hidden");

    await expect(readsWithin(120_000)).resolves.toBe(0);
    server.shows(at("done", 12_000));

    const before = reads();
    await turnTab("visible");

    expect(reads()).toBe(before + 1);
    expect(banner("This import is finished.")).toBeDefined();
    await expect(readsWithin(60_000)).resolves.toBe(0);
  });

  it("stops at the end while possible duplicates are still listed, and looks again when asked", async () => {
    const unfinished = at("done", 12_000, {
      filing: true,
      notice: FILING_WORDS,
    });

    server.shows(unfinished);
    await openReview(server);
    await expect(readsWithin(60_000)).resolves.toBe(0);

    const again = RESULT_WORDS.lookAgain;
    const ending = banner("This import is finished.");

    expect(within(ending).getByText(FILING_WORDS)).toBeDefined();
    await press(within(ending).getByRole("button", { name: again }));
    await pass(1500);
    expect(server.spoken.at(-1)).toBe(FILING_WORDS);
    expect(document.activeElement).toBe(button(again));

    server.shows(at("done", 12_000));
    await press(button(again));
    await pass(1500);

    expect(screen.queryByText(FILING_WORDS)).toBeNull();
    expect(screen.queryByRole("button", { name: again })).toBeNull();
    expect(server.spoken.at(-1)).toBe(RESULT_WORDS.duplicatesListed);
    expect(document.activeElement).not.toBe(document.body);
    await expect(readsWithin(60_000)).resolves.toBe(0);
  });

  it("says so when it cannot look again, and keeps the end and the button", async () => {
    server.shows(at("done", 12_000, { filing: true, notice: FILING_WORDS }));
    await openReview(server);
    server.on("GET", () => refuse("temporarily_unavailable"));
    await press(button(RESULT_WORDS.lookAgain));
    await pass(1500);

    expect(server.spoken.at(-1)).toBe(PAGE_WORDS.notRefreshed);
    expect(
      screen.getByText(PAGE_WORDS.notRefreshed, { selector: "p" }),
    ).toBeDefined();
    expect(banner("This import is finished.")).toBeDefined();
    expect(button(RESULT_WORDS.lookAgain)).toBeDefined();
  });
});

describe("#2580 the phase", () => {
  it("names what happens with the real numbers", async () => {
    server.shows(saving(3000));
    await openReview(server);

    expect(screen.getByText("Saving 3,000 of 12,000 rows")).toBeDefined();
    expect(screen.getByText(CAN_LEAVE)).toBeDefined();
    server.shows(at("stopping", 3100, { notice: "This import is stopping." }));
    await pass(2100);
    expect(screen.getByText("3,100 of 12,000 rows finished")).toBeDefined();
    expect(screen.queryByText(/^Saving/u)).toBeNull();
  });

  it("is said once at each change, never for a count, and moves no focus", async () => {
    server.shows(at("waiting_to_start"));
    await openReview(server);
    await pass(1500);
    server.shows(saving(0));
    await pass(5100);

    const stop = button(STOP);
    stop.focus();

    for (const written of [3000, 6000, 9000, 11_900]) {
      server.shows(saving(written));
      await pass(2100);
    }

    await turnTab("hidden");
    await turnTab("visible");
    await pass(4000);
    expect(document.activeElement).toBe(stop);

    server.shows(at("done", 12_000));
    await pass(2100);
    await readAgain();
    await pass(5000);

    expect(server.messages).toEqual([
      "Waiting to start. 0 of 12,000 rows finished.",
      "Importing. Saving 0 of 12,000 rows.",
      "Done. 12,000 of 12,000 rows finished.",
    ]);
  });

  it.each([0, 1500])(
    "withdraws the named stop when values hide after %i ms",
    async (ms) => {
      server.shows(saving(3000));
      await openReview(server);

      const named = "Stopped: Mira Field no longer has permission.";

      const unnamed =
        "Stopped: the person who started it no longer has permission.";

      server.shows(at("needs_attention", 3000, { notice: named }));
      await readAgain();
      await pass(ms);
      expect(screen.getByText(named, { selector: "p" })).toBeDefined();

      const before = server.messages.length;

      server.shows(
        at("needs_attention", 3000, {
          hidden: true,
          startedBy: "Name not available",
          notice: unnamed,
        }),
      );
      await readAgain();
      expect(document.body.textContent).not.toContain("Mira Field");
      await pass(3000);
      expect(server.messages.slice(before)).toEqual([
        `Needs attention. ${unnamed}`,
      ]);
      expect(document.body.textContent).not.toContain("Mira Field");
    },
  );

  it("withdraws the last progress announcement on losing access", async () => {
    server.shows(saving(3000));
    await openReview(server);
    await pass(1500);
    expect(server.spoken.at(-1)).toContain("Saving 3,000");

    server.on("GET", () => refuse("access_refused"));
    await pass(5000);
    expect(
      screen.getByText("You don't have permission to do this."),
    ).toBeDefined();
    expect(document.body.textContent).not.toContain("Saving 3,000");
  });

  it("announces a harmless phase once while hidden and removes it on leaving", async () => {
    server.shows(at("done", 12_000, { hidden: true }));
    await openReview(server, "", true);
    await readAgain();
    await pass(3000);
    expect(server.messages).toEqual(["Done. 12,000 of 12,000 rows finished."]);

    cleanup();
    expect(document.body.textContent).not.toContain("12,000 rows finished.");
  });

  it("isn't said again when Hide values changes or the person comes back", async () => {
    getQueryClient().clear();
    server.shows(at("done", 12_000));

    const page = (hidden: boolean, mode: "hidden" | "visible" = "visible") => (
      <NuqsTestingAdapter>
        <QueryClientProvider client={getQueryClient()}>
          <Activity mode={mode}>
            <ImportSteps importId={ID} hidden={hidden} />
          </Activity>
        </QueryClientProvider>
      </NuqsTestingAdapter>
    );

    const view = render(page(false));
    await pass(3000);

    for (const hidden of [true, false, true]) {
      server.shows(at("done", 12_000, { hidden }));
      view.rerender(page(hidden));
      await pass(3000);
    }

    view.rerender(page(true, "hidden"));
    await pass(3000);
    view.rerender(page(true));
    await pass(3000);

    expect(server.messages).toEqual(["Done. 12,000 of 12,000 rows finished."]);
  });

  it("is said on coming back when it was cut off before", async () => {
    getQueryClient().clear();
    server.shows(at("done", 12_000));

    const page = (mode: "hidden" | "visible") => (
      <NuqsTestingAdapter>
        <QueryClientProvider client={getQueryClient()}>
          <Activity mode={mode}>
            <ImportSteps importId={ID} hidden={false} />
          </Activity>
        </QueryClientProvider>
      </NuqsTestingAdapter>
    );

    const view = render(page("visible"));
    await pass(60);
    view.rerender(page("hidden"));
    await pass(3000);
    expect(server.messages).toEqual([]);

    view.rerender(page("visible"));
    await pass(3000);
    expect(server.messages).toEqual(["Done. 12,000 of 12,000 rows finished."]);
  });

  it("says that the check began, and leaves its end to the words of the review", async () => {
    server.shows(importWith({ new: 3 }));
    await openReview(server);
    server.shows(checking(true));
    await readAgain();
    await pass(4000);
    server.shows(importWith({ new: 3 }));
    await pass(5100);
    await pass(4000);

    expect(server.messages).toEqual([
      "Checking file. We're checking your rows. You can leave this page.",
      "Your rows are checked.",
    ]);
  });
});

describe("#2580 the banner at the end", () => {
  it.each(ENDINGS)(
    "stays for %s, with the reason, an icon and a colour",
    async (code, title, tone, written) => {
      const ended = at(code, written, { notice: PERSON_STOPPED });

      server.shows(ended);
      await openReview(server);
      const shown = banner(title);

      expect(within(shown).getByText(PERSON_STOPPED)).toBeDefined();
      expect(screen.getAllByText(PERSON_STOPPED)).toHaveLength(1);
      expect(shown.className).toContain(tone);
      expect(shown.querySelector("svg")?.getAttribute("aria-hidden")).toBe(
        "true",
      );
      expect(within(shown).queryByRole("button")).toBeNull();
      expect(
        document.querySelector('[data-slot="alert"][role="alert"]'),
      ).toBeNull();

      await pass(600_000);
      expect(banner(title)).toBe(shown);

      cleanup();
      await openReview(server);
      expect(banner(title)).toBeDefined();
    },
  );

  it.each(ENDINGS)(
    "is there for %s with no row at all and no reason",
    async (code, title) => {
      server.shows({
        ...at(code),
        plan: { revision: 2, rows: 0, new: 0, updates: 0, needsFixing: 0 },
      });
      await openReview(server);

      expect(banner(title).textContent).toContain(
        RESULT_WORDS[code === "done" ? "nothingLeft" : "seeResults"],
      );
    },
  );

  it("shows a follower the same end", async () => {
    server.shows(
      at("needs_attention", 3000, {
        followOnly: true,
        prepared: null,
        notice: PERSON_STOPPED,
      }),
    );
    await openReview(server);

    expect(
      within(banner("This import needs attention.")).getByText(PERSON_STOPPED),
    ).toBeDefined();
  });

  it("is absent before the end", async () => {
    server.shows(saving(3000));
    await openReview(server);

    for (const [, title] of ENDINGS) {
      expect(screen.queryByRole("group", { name: title })).toBeNull();
    }
  });
});

describe("#2580 a press that comes too late", () => {
  it("answers Stop in plain words when the page learned of the end first", async () => {
    const post = Promise.withResolvers<Response>();
    server.shows(saving(3000));
    server.on("POST end", async () => await post.promise);
    await openReview(server);
    await press(button(STOP));

    server.shows(at("done", 12_000));
    await pass(2100);
    expect(banner("This import is finished.")).toBeDefined();
    post.resolve(refuse("import_ended"));
    await pass();

    const refused = screen.getByText("This import is already over.");

    expect(
      refused.compareDocumentPosition(screen.getByLabelText("Results")),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(screen.getByText(LATEST)).toBeDefined();
    expect(banner("This import is finished.")).toBeDefined();
    expect(server.askedFor("POST end")).toHaveLength(1);
  });

  it("answers Confirm from a second tab, and shows the import that runs", async () => {
    server.shows(importWith({ new: 12_000 }, { confirm: "Add 12,000 people" }));
    server.on("POST confirm", () => {
      server.shows({ ...saving(3000), revision: 9 });

      return refuse("changed_elsewhere");
    });
    await openReview(server);
    await press(button("Add 12,000 people"));

    expect(
      screen.getByText("Something here changed after you opened this page."),
    ).toBeDefined();
    expect(screen.getByText(LATEST)).toBeDefined();
    expect(screen.getByText("Saving 3,000 of 12,000 rows")).toBeDefined();
    expect(screen.queryByRole("button", { name: /^Add / })).toBeNull();
    expect(server.askedFor("POST confirm")).toHaveLength(1);
    expect(server.askedFor("POST end")).toHaveLength(0);
  });

  it("does nothing twice when a second tab stops an import that stops already", async () => {
    server.shows(saving(3000));
    server.on("POST end", () => {
      server.shows(at("stopping", 3000));

      return answer(saved());
    });
    await openReview(server);
    await press(button(STOP));

    expect(screen.getByText("3,000 of 12,000 rows finished")).toBeDefined();
    expect(screen.queryByText("This import is already over.")).toBeNull();
    expect(server.askedFor("POST end")).toHaveLength(1);
  });
});

describe("#2580 the status that came with the page", () => {
  const page = (mode: "hidden" | "visible") => (
    <NuqsTestingAdapter>
      <QueryClientProvider client={getQueryClient()}>
        <Activity mode={mode}>
          <ImportSteps
            importId={ID}
            hidden={false}
            streamed={<p>Came with the page</p>}
          />
        </Activity>
      </QueryClientProvider>
    </NuqsTestingAdapter>
  );

  it("shows until the page's own first read, and not again when the person comes back", async () => {
    const first = Promise.withResolvers<Response>();
    getQueryClient().clear();
    server.on("GET", async () => await first.promise);
    const view = render(page("visible"));
    await pass();
    expect(screen.getByText("Came with the page")).toBeDefined();
    expect(
      screen.getByRole("status", { name: "Loading this import…" }).textContent,
    ).toBe("");

    first.resolve(answer(saving(3000)));
    await pass();
    expect(screen.queryByText("Came with the page")).toBeNull();

    view.rerender(page("hidden"));
    await pass();
    const next = Promise.withResolvers<Response>();
    server.on("GET", async () => await next.promise);
    view.rerender(page("visible"));
    await pass();
    expect(screen.queryByText("Came with the page")).toBeNull();

    next.resolve(answer(at("done", 12_000)));
    await pass();
    expect(banner("This import is finished.")).toBeDefined();
  });

  it("gives way to a refusal", async () => {
    getQueryClient().clear();
    server.on("GET", () => refuse("import_not_found"));
    render(page("visible"));
    await pass();

    expect(screen.queryByText("Came with the page")).toBeNull();
    expect(button("Try again")).toBeDefined();
  });
});
