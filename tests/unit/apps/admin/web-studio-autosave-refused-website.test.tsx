// @vitest-environment jsdom

import { screen } from "@testing-library/react";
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
  expect(
    screen.getByRole("alertdialog", {
      name: "This page is for a website that isn't open now",
    }),
  ).toBeTruthy();
});
