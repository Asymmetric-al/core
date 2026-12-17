// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReportScopeSelect } from "../../../../../../../apps/admin/features/support-hub/components/reports/ReportScopeSelect";

import { supportQueries } from "../support-fixture";
import { supportHubQueryKeys as keys } from "@asym/database/query-keys";
import { NuqsTestingAdapter } from "../../../../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";

function showScopes(
  scopeKind: string,
  scopeId: string,
  control: React.ReactElement,
) {
  const { client, wrapper } = supportQueries();
  client.setQueryData(keys.agents, []);
  client.setQueryData(keys.labels, []);
  client.setQueryData(keys.inboxes, [{ id: "inbox-1", name: "General Inbox" }]);
  client.setQueryData(keys.teams, [{ id: "team-1", name: "Care team" }]);
  const updated = vi.fn<(next: { searchParams: URLSearchParams }) => void>();
  render(
    <NuqsTestingAdapter
      searchParams={{
        scopeKind,
        scopeId,
        from: "2026-04-01T00:00:00.000Z",
        to: "2026-05-01T00:00:00.000Z",
      }}
      onUrlUpdate={updated}
      hasMemory
    >
      {control}
    </NuqsTestingAdapter>,
    { wrapper },
  );

  return updated;
}

describe("ReportScopeSelect", () => {
  afterEach(() => {
    cleanup();
  });

  it("keeps supported linked scopes and their target", () => {
    const updated = showScopes(
      "team",
      "team-1",
      <ReportScopeSelect kinds={["all", "team"]} />,
    );

    expect(
      screen.getByRole("combobox", { name: "Team", exact: true }),
    ).toBeTruthy();
    expect(updated).not.toHaveBeenCalled();
  });

  it("persists All when a linked scope is unsupported by the report", async () => {
    const updated = showScopes(
      "team",
      "team-1",
      <ReportScopeSelect kinds={["all", "inbox", "agent"]} />,
    );

    await waitFor(() => expect(updated).toHaveBeenCalledOnce());
    const params = updated.mock.calls[0]?.[0].searchParams;
    expect(params?.has("scopeKind")).toBe(false);
    expect(params?.has("scopeId")).toBe(false);
    expect(
      screen.getByRole("combobox", { name: "Scope" }).textContent,
    ).toContain("All");
    expect(
      screen.queryByRole("combobox", { name: "Team", exact: true }),
    ).toBeNull();
  });

  it("offers actual teams rather than silently using all conversations", () => {
    showScopes("team", "", <ReportScopeSelect />);
    expect(
      screen.getByRole("combobox", { name: "Team", exact: true }),
    ).toBeTruthy();
    expect(screen.getByText("Care team")).toBeTruthy();
  });

  it("persists the visible fallback scope when route state has no scope id", async () => {
    const updated = showScopes("inbox", "", <ReportScopeSelect />);

    await waitFor(() => {
      expect(updated.mock.calls[0]?.[0].searchParams.get("scopeId")).toBe(
        "inbox-1",
      );
    });
  });

  it("names the scope controls and shows the display label before opening the popup", () => {
    showScopes("inbox", "", <ReportScopeSelect />);
    expect(
      screen.getByRole("combobox", { name: "Scope" }).textContent,
    ).toContain("Inbox");
    expect(
      screen.getByRole("combobox", { name: "Inbox" }).textContent,
    ).toContain("General Inbox");
    expect(screen.queryByRole("listbox")).toBeNull();
  });
});
