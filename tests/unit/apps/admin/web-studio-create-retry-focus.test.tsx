// @vitest-environment jsdom

import { fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import {
  closeStudio,
  connectStudio,
  disconnected,
  saved,
  state,
  failed,
  held,
  openStudioEditor,
  pass,
  type,
} from "./web-studio-payload-editor";

afterEach(closeStudio);

test.each(["forms", "navigation"] as const)(
  "returns focus to the replacement save button after a refused %s create",
  async (collection) => {
    const network = connectStudio();
    await openStudioEditor({ collection, isNew: true });
    type(collection === "navigation" ? "label" : "title", "Main");
    await pass(200);
    network.answers.push(
      failed(401, undefined, { "x-asym-web-studio-refusal": "no_session" }),
    );
    const save = screen.getByRole("button", { name: "Save" });
    save.focus();
    expect(document.activeElement).toBe(save);
    fireEvent.click(save);
    await pass(1500);
    expect(network.saves).toHaveLength(1);
    const advice = screen.getByRole("alertdialog").textContent;
    const keep = screen.getByRole("button", { name: "Keep form open" });
    expect(document.activeElement).toBe(keep);
    fireEvent.click(keep);
    await pass(100);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Try again" }),
    );
    expect(advice).toContain("Copy your text first. Sign in again");
    expect(advice).not.toContain("Then try again here");

    const message = document.querySelector("[data-create-retry]")?.textContent;
    expect(message).toContain("Copy your text first, then sign in again.");

    expect(state().badge).toBe("Not saved");

    for (const text of [advice, message]) {
      expect(text).toContain("This was not created.");
      expect(text).not.toMatch(/couldn.t confirm|Check the list|may already/i);
      expect(text).not.toContain("You won't get a second one.");
    }
  },
);

test("a confirmed first save clears the website notice on a new menu", async () => {
  const network = connectStudio();
  await openStudioEditor({ collection: "navigation", isNew: true });
  type("label", "Main");
  await pass(200);
  network.answers.push(
    failed(409, undefined, { "x-asym-web-studio-refusal": "site_mismatch" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await pass(1500);
  fireEvent.click(screen.getByRole("button", { name: "Keep form open" }));
  await pass(100);
  expect(screen.getByText(/original website in another tab/)).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await pass(3000);
  expect(network.saves.map(({ method, body }) => [method, body.label])).toEqual(
    [
      ["POST", "Main"],
      ["POST", "Main"],
    ],
  );
  expect(
    screen.queryByText(/This page is for a website that isn't open now/),
  ).toBeNull();
  expect(screen.queryByRole("button", { name: /^Reload/ })).toBeNull();
});

test("keeps the website prerequisite in the first-save form after the dialog closes", async () => {
  const network = connectStudio();
  await openStudioEditor({ collection: "navigation", isNew: true });
  type("label", "Main");
  await pass(200);
  network.answers.push(
    disconnected,
    failed(409, undefined, { "x-asym-web-studio-refusal": "site_mismatch" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await pass(1500);
  fireEvent.click(screen.getByRole("button", { name: "Keep form open" }));
  await pass(100);
  expect(state().badge).toBe("Save unconfirmed");
  const message = document.querySelector("[data-create-retry]")?.textContent;
  expect(message).toMatch(
    /couldn.t confirm that this was created.*original website in another tab.*try again/i,
  );
  expect(screen.getByRole("button", { name: "Try again" })).toBe(
    document.activeElement,
  );
});

test.each([true, false])(
  "remembers creation when the session ends during a correction, lost answer %s",
  async (lost) => {
    const network = connectStudio();
    await openStudioEditor({ collection: "navigation", isNew: true });
    type("label", "One");
    await pass(200);
    network.otherwise = disconnected;
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await pass(30_000);
    type("label", "Two");
    await pass(200);
    network.answers.push(saved);

    if (lost) {
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      await pass(30_000);
    }

    expect(document.querySelector("[data-create-retry]")?.textContent).toMatch(
      lost
        ? /This was created.*confirm your latest changes/
        : /confirm that this was created/,
    );

    network.answers.push(
      failed(401, undefined, { "x-asym-web-studio-refusal": "no_session" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await pass(1500);
    expect(network.saves.at(-1)?.method).toBe("PATCH");
    const dialog = screen.getByRole("alertdialog").textContent;
    fireEvent.click(screen.getByRole("button", { name: "Keep form open" }));
    await pass(100);

    expect(state().badge).toBe(lost ? "Save unconfirmed" : "Not saved");

    for (const message of [
      dialog,
      document.querySelector("[data-create-retry]")?.textContent,
    ]) {
      expect(message).toContain("This was created.");
      expect(message).toMatch(/Copy your text first.*sign in again/i);
      expect(message).not.toMatch(/Check the list|may already/i);
      expect(/couldn.t confirm your latest changes/.test(message ?? "")).toBe(
        lost,
      );
    }

    network.answers.push(saved);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await pass(1500);
    expect(network.saves.at(-1)?.method).toBe("PATCH");
  },
);

test("replaces the first refusal as soon as the menu is created, before the correction returns", async () => {
  const network = connectStudio();
  await openStudioEditor({ collection: "navigation", isNew: true });
  type("label", "One");
  await pass(200);
  const correction = held();
  network.answers.push(disconnected, failed(403), saved, correction.answer);
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await pass(1500);

  const notice = () => document.querySelector("[data-create-retry]");
  const message = () => notice()?.textContent;

  expect(message()).toContain("access to save this");
  expect(notice()?.getAttribute("role")).toBe("alert");
  type("label", "Two");
  await pass(200);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await pass(500);
  expect(network.saves.at(-1)?.method).toBe("PATCH");
  expect(screen.queryByText(/access to save this/)).toBeNull();
  expect(message()).toContain("This was created. Saving your latest changes");
  expect(notice()?.getAttribute("role")).toBe("status");
  correction.release(saved);
  await pass(1500);
  expect(screen.queryByText(/Saving your latest changes/)).toBeNull();
});
