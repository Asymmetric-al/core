// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { assert, afterEach, expect, test, vi } from "vitest";

import ContactsPage from "../../../../../../apps/admin/app/(app)/support/contacts/page";
import MacrosPage from "../../../../../../apps/admin/app/(app)/support/macros/page";
import ReportsRoot from "../../../../../../apps/admin/app/(app)/support/reports/page";
import { resolveAsyncElement } from "../../../../helpers/resolve-async-element";

const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  redirect: vi.fn<(target: string) => void>(),
  permanentRedirect: vi.fn(),
}));

vi.mock("@asym/api/admin/support/loaders", () => ({
  loadSupportContacts: mocks.load,
}));

vi.mock("next/navigation", () => ({
  redirect: mocks.redirect,
  permanentRedirect: mocks.permanentRedirect,
}));

vi.mock("next/headers", () => ({
  headers: async () => ({ get: () => null }),
}));

afterEach(cleanup);

test("searches saved contacts and links to real ticket and CRM searches", async () => {
  mocks.load.mockResolvedValue([
    {
      id: "saved",
      name: "Mina",
      email: "mina@example.org",
      organization: "Hope",
    },
    { id: "other", name: "Other", email: "other@example.org" },
  ]);

  const element = ContactsPage({
    searchParams: Promise.resolve({ search: "Hope" }),
  });

  render(await resolveAsyncElement(element));
  expect(screen.getByRole("status").textContent).toContain(
    "Showing 1 of 2 contacts",
  );
  expect(
    screen.getByRole("link", { name: "View tickets" }).getAttribute("href"),
  ).toBe("/support/tickets?search=mina%40example.org");
  expect(
    screen.getByRole("link", { name: "Find in CRM" }).getAttribute("href"),
  ).toBe("/crm?email=mina%40example.org");
  expect(screen.queryByText("Other")).toBeNull();
});

test("accepts repeated contact search parameters without crashing", async () => {
  mocks.load.mockResolvedValue([
    {
      id: "saved",
      name: "Mina",
      email: "mina@example.org",
      organization: "Hope",
    },
  ]);

  const element = ContactsPage({
    searchParams: Promise.resolve({ search: ["Hope", "other"] }),
  });

  render(await resolveAsyncElement(element));
  expect(screen.getByRole("status").textContent).toContain(
    "Showing 1 of 1 contacts",
  );
});

test("preserves repeated and unknown report query parameters", async () => {
  const element = ReportsRoot({
    searchParams: Promise.resolve({
      scopeKind: "team",
      scopeId: "care",
      from: "2026-11-01",
      label: ["first", "second"],
      extra: "keep",
    }),
  });

  await resolveAsyncElement(element);

  const call = mocks.redirect.mock.calls.at(-1);
  assert.isDefined(call);
  const url = new URL(call[0], "https://example.org");

  expect(url.pathname).toBe("/support/reports/overview");
  expect(url.searchParams.getAll("label")).toEqual(["first", "second"]);
  expect(url.searchParams.get("scopeId")).toBe("care");
  expect(url.searchParams.get("extra")).toBe("keep");
});

test("redirects the retired sample macro library to the canonical settings route", async () => {
  await MacrosPage();
  expect(mocks.permanentRedirect).toHaveBeenCalledWith(
    "/support/settings/macros",
  );
});
