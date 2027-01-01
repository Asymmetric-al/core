// @vitest-environment jsdom

import { fireEvent, screen, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import {
  asksBeforeUnload,
  closeStudio,
  connectStudio,
  failed,
  field,
  openStudioEditor,
  pass,
  savedTitles,
  state,
  type,
} from "./web-studio-payload-editor";

afterEach(closeStudio);

test("a website switch stops autosave and explains the website change in both the editor and dialog", async () => {
  const network = connectStudio();
  await openStudioEditor();
  network.answers.push(
    failed(409, undefined, { "x-asym-web-studio-refusal": "site_mismatch" }),
  );

  type("title", "Keep this draft");
  await pass(3000);
  type("title", "Keep typing");
  await pass(10 * 60_000);
  expect(savedTitles(network)).toEqual(["Keep this draft"]);
  expect(field("title").value).toBe("Keep typing");
  expect(state().badge).toBe("Not saved");
  const [label, description] = state().autosave;
  expect(label).toBe("Stopped");
  expect(description).toContain(
    "This page is for a website that isn't open now.",
  );
  expect(description).not.toContain("organization");
  expect(description).toContain("Copy anything you want to keep, then reload.");
  expect(asksBeforeUnload()).toBe(true);

  const dialog = screen.getByRole("alertdialog", {
    name: "This page is for a website that isn't open now",
  });

  expect(dialog.textContent).toContain("Your changes are still here");
  expect(dialog.textContent).toContain("original website in another tab");
  expect(
    within(dialog).getByRole("button", { name: "Reload without saving" }),
  ).toBeTruthy();
  fireEvent.click(
    within(dialog).getByRole("button", { name: "Keep form open" }),
  );
  await pass(500);
  const notice = screen.getByText(/Your changes are still here/);
  expect(notice.textContent).toContain("Then save again here");
  expect(
    screen.getByRole("button", { name: "Reload without saving" }),
  ).toBeTruthy();
  expect(field("title").value).toBe("Keep typing");
  fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
  await pass(1000);
  expect(savedTitles(network)).toEqual(["Keep this draft", "Keep typing"]);
  expect(screen.queryByText(/Your changes are still here/)).toBeNull();
  expect(
    screen.queryByText(/This page is for a website that isn't open now/),
  ).toBeNull();
  expect(asksBeforeUnload()).toBe(false);
});
