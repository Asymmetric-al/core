// @vitest-environment jsdom

import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import {
  asksBeforeUnload,
  closeStudio,
  connectStudio,
  disconnected,
  failed,
  field,
  openStudioEditor,
  pass,
  savedTitles,
  state,
  type,
} from "./web-studio-payload-editor";

afterEach(closeStudio);

function reload(): boolean[] {
  const prompts: boolean[] = [];

  act(() => {
    fireEvent.click(
      screen.getByRole("button", { name: "Reload without saving" }),
    );
    prompts.push(asksBeforeUnload(), asksBeforeUnload());
  });

  return prompts;
}

test("stops for good when the page belongs to another organization, and neither Reload is asked about", async () => {
  const network = connectStudio();
  await openStudioEditor();
  network.answers.push(
    disconnected,
    failed(409, undefined, { "x-asym-web-studio-refusal": "scope_mismatch" }),
  );
  type("title", "One");
  await pass(3000);
  type("title", "Two");
  fireEvent(window, new Event("online"));
  await pass(10 * 60_000);

  expect(savedTitles(network)).toEqual(["One", "One"]);
  expect(network.saves[1]?.bytes).toBe(network.saves[0]?.bytes);
  expect(field("title").value).toBe("Two");
  expect(state().badge).toBe("Save unconfirmed");
  const [label, description] = state().autosave;
  expect(label).toBe("Stopped");
  expect(description).toContain("This page belongs to another organization.");
  expect(description).toContain("We couldn’t confirm the save.");
  expect(asksBeforeUnload()).toBe(true);
  expect(
    document.querySelectorAll("[data-web-studio-save-announcer][role=alert]"),
  ).toHaveLength(0);

  expect(screen.getByRole("alertdialog").textContent).toContain(
    "We couldn’t confirm the save.",
  );
  expect(screen.getByText(/Your changes are still here/).textContent).toContain(
    "Reloading will discard your changes.",
  );
  expect(reload()).toEqual([false, true]);
  await pass(500);
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.getByText(/Your changes are still here/).textContent).toContain(
    "Reloading will discard your changes.",
  );
  expect(reload()).toEqual([false, true]);
});

test("protects text before sign-in when the session is not held", async () => {
  const network = connectStudio();
  await openStudioEditor();
  network.answers.push(
    disconnected,
    failed(401, undefined, { "x-asym-web-studio-refusal": "no_session" }),
  );
  type("title", "One");
  await pass(10_000);
  const message = state().autosave[1];
  expect(message).toContain("We couldn’t confirm the save.");
  expect(message).toContain("Copy your text first, then sign in again.");
  expect(message).not.toContain("then save again");
  const dialog = screen.getByRole("alertdialog");
  expect(dialog.textContent).toMatch(
    /Copy your text first.*Sign in again.*Reloading will discard your changes/,
  );
});

test("a lost answer replaces a dismissed website refusal for this save", async () => {
  const network = connectStudio();
  await openStudioEditor();
  network.answers.push(
    disconnected,
    failed(409, undefined, { "x-asym-web-studio-refusal": "site_mismatch" }),
    disconnected,
  );
  type("title", "One");
  await pass(10_000);
  fireEvent.click(screen.getByRole("button", { name: "Keep form open" }));
  await pass(500);
  fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
  await pass(1500);
  expect(state().autosave[1]).toContain("Check your connection");
  expect(screen.queryByText(/original website in another tab/)).toBeNull();
  expect(
    document.querySelector("[data-web-studio-save-announcer]")?.textContent,
  ).toContain("Check your connection");
});
