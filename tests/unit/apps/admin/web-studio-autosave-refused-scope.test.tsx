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
  expect(reload()).toEqual([false, true]);
  await pass(500);
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(reload()).toEqual([false, true]);
});
