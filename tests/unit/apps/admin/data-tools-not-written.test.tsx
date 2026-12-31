// @vitest-environment jsdom

import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  cannotConfirmWithout,
  lostWhileWriting,
  rowsNotWritten,
  willNotBeWritten,
} from "../../../../packages/api/src/admin/imports-migration/import-words";
import {
  answer,
  button,
  importWith,
  NO_OUTCOMES,
  openReview,
  pass,
  press,
  reviewServer,
  saved,
} from "./review-page-fixture";
import type { ReviewServer } from "./review-page-fixture";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const NOT_WRITTEN = "Fields that aren't written";
const LEFT_OUT = "Columns left out";

const LAST_NAME = {
  field: "last_name",
  happened: willNotBeWritten("Last name"),
};

let server: ReviewServer;

const itemsOf = (name: string) =>
  within(screen.getByRole("region", { name }))
    .getAllByRole("listitem")
    .map(({ textContent }) => textContent);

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

describe("#2560 what is not written, on the Review step", () => {
  it("names each field before Confirm, and Confirm sends the fields it showed", async () => {
    server.shows(
      importWith(
        { new: 1 },
        { confirm: "Add 1 person", notWritten: [LAST_NAME] },
      ),
    );
    server.on("POST confirm", () => answer({ ...saved(9), started: true }));
    await openReview(server);

    expect(itemsOf(NOT_WRITTEN)).toEqual([
      "Won't be written: you can't edit Last name",
    ]);
    expect(
      screen
        .getByRole("region", { name: NOT_WRITTEN })
        .compareDocumentPosition(button("Add 1 person")),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

    await press(button("Add 1 person"));
    expect(server.askedFor("POST confirm")).toMatchObject([
      { sent: { planRevision: 2, notWritten: ["last_name"] } },
    ]);
  });

  it("says beside Confirm which rows stay out", async () => {
    const note = rowsNotWritten(2);
    server.shows(
      importWith(
        { new: 3 },
        {
          confirm: "Add 1 person",
          confirmNote: note,
          accessEnds: "Your access ends soon.",
          notWritten: [LAST_NAME],
        },
      ),
    );
    await openReview(server);

    const described = button("Add 1 person").getAttribute("aria-describedby");

    expect(
      described
        ?.split(" ")
        .map((id) => document.querySelector(`[id="${id}"]`)?.textContent),
    ).toEqual([note, "Your access ends soon."]);
  });

  it("shows neither list when there is nothing in it", async () => {
    server.shows(importWith({ new: 1 }, { confirm: "Add 1 person" }));
    await openReview(server);

    expect(button("Add 1 person")).toBeDefined();
    expect(screen.queryByRole("region", { name: NOT_WRITTEN })).toBeNull();
    expect(screen.queryByRole("region", { name: LEFT_OUT })).toBeNull();
  });

  it("says who can start an import that this person can't, and why", async () => {
    const { happened, nextStep } = cannotConfirmWithout(["Last name"]);
    server.shows(
      importWith(
        { new: 1, needs_fixing: 1 },
        {
          notWritten: [LAST_NAME],
          cannotConfirm: { happened, nextStep },
        },
      ),
    );
    await openReview(server);

    expect(screen.getByText(happened)).toBeDefined();
    expect(screen.getByText(nextStep)).toBeDefined();
    expect(screen.getByText("You can't start this import yet.")).toBeDefined();
    expect(screen.queryByRole("button", { name: /^Add/ })).toBeNull();
  });

  it("doesn't say that the person lacks a permission when a field is the reason", async () => {
    const { happened, nextStep } = cannotConfirmWithout(["Last name"]);
    server.shows(
      importWith({ new: 1 }, { cannotConfirm: { happened, nextStep } }),
    );
    await openReview(server);

    expect(screen.getByText(happened)).toBeDefined();
    expect(
      screen.queryByText("You don't have permission to start this import."),
    ).toBeNull();
  });

  it("isolates file text from the reason a column was left out", async () => {
    const header = "\u202Eemail";

    server.shows(
      importWith(
        { new: 1 },
        {
          leftOut: [{ column: 3, header, reason: "No field in Asym fits" }],
        },
      ),
    );
    await openReview(server);

    expect(screen.getByText(header).tagName).toBe("BDI");
  });

  it("lists the columns that are left out with their reasons, without a name while values are hidden", async () => {
    server.shows(
      importWith(
        { new: 1 },
        {
          leftOut: [
            { column: 3, header: "Shoe size", reason: "No field in Asym fits" },
            { column: 5, header: null, reason: "This column is empty" },
          ],
        },
      ),
    );
    await openReview(server);

    expect(itemsOf(LEFT_OUT)).toEqual([
      "Shoe size: No field in Asym fits",
      "Column 5: This column is empty",
    ]);
  });
});

describe("#2560 what was not written, with the results", () => {
  it("names a field again when its right ended in a second run", async () => {
    server.shows(
      importWith(
        { new: 12 },
        {
          status: { code: "done", label: "Done" },
          confirmed: true,
          outcomes: { ...NO_OUTCOMES, written: 12 },
          notWritten: [
            {
              field: "last_name",
              happened: lostWhileWriting("Last name", 4, 5),
            },
            {
              field: "last_name",
              happened: lostWhileWriting("Last name", 9, null),
            },
          ],
        },
      ),
    );
    const errors = vi.spyOn(console, "error");
    await openReview(server);

    expect(itemsOf(NOT_WRITTEN)).toEqual([
      "Not written from row 4 to row 5: Last name. The person importing these rows couldn't edit this field.",
      "Not written from row 9 on: Last name. The person importing these rows couldn't edit this field.",
    ]);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it("names the field, and the row from which on it is missing", async () => {
    server.shows(
      importWith(
        { new: 3 },
        {
          status: { code: "done", label: "Done" },
          confirmed: true,
          outcomes: { ...NO_OUTCOMES, written: 3 },
          notWritten: [
            { field: "last_name", happened: lostWhileWriting("Last name", 12) },
          ],
        },
      ),
    );
    await openReview(server);

    expect(itemsOf(NOT_WRITTEN)).toEqual([
      "Not written from row 12 on: Last name. The person importing these rows couldn't edit this field.",
    ]);
  });
});
