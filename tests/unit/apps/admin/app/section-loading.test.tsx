// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";

import AutomationsLoading from "../../../../../apps/admin/app/(app)/automations/loading";
import SealedCaseLoading from "../../../../../apps/admin/app/(app)/care/cases/[id]/loading";
import IntakeLoading from "../../../../../apps/admin/app/(app)/care/intakes/[id]/loading";
import ProfileLoading from "../../../../../apps/admin/app/(app)/care/directory/[id]/loading";
import DirectoryLoading from "../../../../../apps/admin/app/(app)/care/directory/loading";
import CareLoading from "../../../../../apps/admin/app/(app)/care/loading";
import RulesLoading from "../../../../../apps/admin/app/(app)/care/settings/loading";
import MobilizeLoading from "../../../../../apps/admin/app/(app)/mobilize/loading";
import LocationsLoading from "../../../../../apps/admin/app/(app)/mobilize/locations/loading";

test.each([
  ["Member Care", CareLoading, "Loading Member Care summary"],
  ["Automations", AutomationsLoading, "Loading automation summary"],
] as const)(
  "%s shows the page heading and four pending metrics",
  (title, Loading, label) => {
    render(<Loading />);

    expect(screen.getByRole("heading", { name: title, level: 1 })).toBeTruthy();
    const summary = screen.getByRole("region", { name: label, busy: true });
    expect(summary.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(4);
    expect(screen.queryByRole("button")).toBeNull();
  },
);

test("Automations keeps the rules below the pending summary", () => {
  render(<AutomationsLoading />);

  const rules = screen.getByRole("heading", { name: "Automation rules" });

  const summary = screen.getByRole("region", {
    name: "Loading automation summary",
  });

  expect(
    summary.compareDocumentPosition(rules) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

test("Mobilize keeps the single empty state under its heading while the route loads", () => {
  const { container } = render(<MobilizeLoading />);

  expect(
    screen.getByRole("heading", { name: "Mobilize", level: 1 }),
  ).toBeTruthy();
  expect(container.querySelectorAll('[data-slot="empty"]')).toHaveLength(1);
  expect(screen.queryByRole("table")).toBeNull();
});

test.each([
  ["Care directory", DirectoryLoading],
  ["Care profile", ProfileLoading],
  ["Care rules", RulesLoading],
  ["Locations", LocationsLoading],
  ["Sealed case", SealedCaseLoading],
  ["Conversation from Support", IntakeLoading],
] as const)(
  "%s loads without showing the parent destination",
  (title, Loading) => {
    render(<Loading />);

    expect(screen.getByRole("heading", { level: 1, name: title })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toMatch(/loading/i);
    expect(screen.queryByRole("link")).toBeNull();
  },
);
