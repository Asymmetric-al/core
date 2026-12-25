// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

const { default: Mobilize } =
  await import("../../../../../../apps/admin/app/(app)/mobilize/page-client");

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("explains the disconnected pipeline and keeps the real Locations destination", () => {
  const fetchCandidates = vi.fn(() => {
    throw new Error(
      "The disconnected pipeline must not load sample candidates",
    );
  });

  vi.stubGlobal("fetch", fetchCandidates);
  render(<Mobilize />);
  expect(screen.getByText("Pipeline not connected yet")).toBeTruthy();
  expect(
    screen.getByText("Applicant tracking and serving locations."),
  ).toBeTruthy();
  expect(
    screen.queryByText("Take applicants from application to deployment."),
  ).toBeNull();
  expect(
    screen.getByText(/application, vetting, training and deployment/i),
  ).toBeTruthy();
  expect(
    screen.getByText(/continue managing applicants in your existing process/i),
  ).toBeTruthy();
  expect(
    screen.queryByText(/public map/i),
    "No public page renders locations, so the hub must not promise a public map",
  ).toBeNull();
  expect(
    screen.getByRole("link", { name: "Manage locations" }).getAttribute("href"),
  ).toBe("/mobilize/locations");
  expect(
    screen.queryByRole("button", { name: /add candidate/i }),
    "The disconnected pipeline must not offer to add a candidate",
  ).toBeNull();
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(
    screen.queryAllByRole("row"),
    "The disconnected pipeline must not show any table rows",
  ).toHaveLength(0);
  expect(
    screen.queryByRole("button", { name: /advance/i }),
    "The disconnected pipeline must not offer to advance a candidate",
  ).toBeNull();
  expect(
    screen.queryByText("Sample candidates"),
    "The disconnected pipeline must not show a sample candidate notice",
  ).toBeNull();
  expect(fetchCandidates).not.toHaveBeenCalled();
});
