// @vitest-environment jsdom

import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  answer,
  button,
  checking,
  importWith,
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

const CHANGED = "What changed since the last check";

const NEW_CHECK =
  "This import hasn't started. Your rows need a new check first.";

const ENDS =
  "Your access to start imports ends on 30 June 2027, 5:00 PM Indochina Time.";

const ready = (changes: Parameters<typeof importWith>[1] = {}) =>
  importWith({ new: 2 }, { confirm: "Add 2 people", ...changes });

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

describe("#2571 pressing Confirm", () => {
  it("sends the revision that the page shows", async () => {
    server.shows(ready());
    server.on("POST confirm", () => answer({ ...saved(), started: true }));
    await openReview(server);
    server.shows(ready({ confirm: "Add 5 people", revision: 9 }));
    await readAgain();
    await press(button("Add 5 people"));

    expect(server.askedFor("POST confirm")).toMatchObject([
      { sent: { planRevision: 2, expectedRevision: 9 } },
    ]);
    expect(screen.queryByText(NEW_CHECK, { selector: "p" })).toBeNull();
  });

  it("reads the import again when something changed, and asks anew with what it then shows", async () => {
    server.shows(ready());
    server.on("POST confirm", () => {
      server.shows(ready({ confirm: "Add 1 person", revision: 8 }));

      return refuse("changed_elsewhere");
    });
    await openReview(server);
    await press(button("Add 2 people"));

    expect(screen.queryByRole("button", { name: "Add 2 people" })).toBeNull();
    server.on("POST confirm", () => answer({ ...saved(9), started: true }));
    await press(button("Add 1 person"));

    const [first, second] = server.askedFor("POST confirm");

    expect([first?.sent, second?.sent]).toMatchObject([
      { expectedRevision: 7 },
      { expectedRevision: 8 },
    ]);
    expect(first?.sent.operationId).not.toBe(second?.sent.operationId);
  });

  it("says that a new check comes first, shows it, and then the new review", async () => {
    server.shows(ready());
    server.on("POST confirm", () => {
      server.shows({ ...checking(true), revision: 8 });

      return answer({ ...saved(8), started: false });
    });
    await openReview(server);
    await press(button("Add 2 people"));

    expect(screen.getByText(NEW_CHECK, { selector: "p" })).toBeDefined();
    expect(
      screen.getByText("We're checking your rows. You can leave this page."),
    ).toBeDefined();
    expect(server.spoken).toContain(NEW_CHECK);
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Review and import" }),
    );

    server.shows(
      ready({
        revision: 9,
        plan: { revision: 3, rows: 2, new: 2, needsFixing: 0 },
      }),
    );
    await pass(5000);

    expect(button("Add 2 people")).toBeDefined();
    expect(screen.queryByText(NEW_CHECK, { selector: "p" })).toBeNull();
  });

  it("still says so when the page can't be read again", async () => {
    server.shows(ready());
    server.on("POST confirm", () => {
      server.on("GET", () => refuse("temporarily_unavailable"));

      return answer({ ...saved(8), started: false });
    });
    await openReview(server);
    await press(button("Add 2 people"));
    await pass(10_000);

    expect(screen.getByText(NEW_CHECK, { selector: "p" })).toBeDefined();
    expect(
      screen.getByText("We can't refresh this import right now."),
    ).toBeDefined();
  });

  it("offers no new check to a person who may only start imports", async () => {
    server.shows(ready({ prepared: null }));
    server.on("POST confirm", () => refuse("check_out_of_date"));
    await openReview(server);
    await press(button("Add 2 people"));

    expect(
      screen.getByText(
        "Ask a person who prepares imports to check the rows again.",
      ),
    ).toBeDefined();
    expect(
      screen.queryByRole("button", { name: "Check the rows again" }),
    ).toBeNull();
    expect(screen.queryByText(NEW_CHECK, { selector: "p" })).toBeNull();
  });
});

describe("#2571 what the review adds", () => {
  it("says to a person who may only prepare which permission is missing, with no Confirm", async () => {
    server.shows(ready({ confirm: null }));
    await openReview(server);

    expect(
      screen.getByText("You don't have permission to start this import."),
    ).toBeDefined();
    expect(
      screen.getByText("Ask a person who may start imports."),
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: /^Add / })).toBeNull();
  });

  it("lists the groups that a new check changed", async () => {
    server.shows(
      ready({
        whatChanged: [
          { group: "new", label: "New", before: 1980, now: 1975 },
          { group: "kept", label: "Kept", before: 0, now: 5 },
        ],
      }),
    );
    await openReview(server);

    const list = screen.getByRole("list", { name: CHANGED });

    expect(
      within(list)
        .getAllByRole("listitem")
        .map(({ textContent }) => textContent),
    ).toEqual(["New: 1,980 before, 1,975 now", "Kept: 0 before, 5 now"]);

    server.shows(ready({ whatChanged: null }));
    await readAgain();

    expect(screen.queryByText(CHANGED)).toBeNull();
    expect(screen.queryByRole("list", { name: CHANGED })).toBeNull();
  });

  it("says when a person's access ends, before the button", async () => {
    server.shows(ready({ accessEnds: ENDS }));
    await openReview(server);

    const said = screen.getByText(ENDS);
    const confirm = button("Add 2 people");

    expect(
      said.compareDocumentPosition(confirm) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    server.shows(ready({ accessEnds: null }));
    await readAgain();

    expect(screen.queryByText(ENDS)).toBeNull();
  });
});
