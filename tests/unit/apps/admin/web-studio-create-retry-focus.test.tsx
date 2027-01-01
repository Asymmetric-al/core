// @vitest-environment jsdom

import { fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import {
  closeStudio,
  connectStudio,
  failed,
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

    for (const text of [advice, message]) {
      expect(text).toContain("Check the list before you create it again.");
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
