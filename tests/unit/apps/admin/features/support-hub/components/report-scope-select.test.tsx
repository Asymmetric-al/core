// @vitest-environment jsdom

import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReportScopeSelect } from "../../../../../../../apps/admin/features/support-hub/components/reports/ReportScopeSelect";
import { InboxReport } from "../../../../../../../apps/admin/features/support-hub/components/reports/surfaces/InboxReport";

import { pendingSupportResponse, supportQueries } from "../support-fixture";
import { supportHubQueryKeys as keys } from "@asym/database/query-keys";
import { NuqsTestingAdapter } from "../../../../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";

function showScopes(
  scopeKind: string,
  scopeId: string,
  control: React.ReactElement,
  inboxes = [
    { id: "inbox-1", name: "General Inbox" },
    { id: "inbox-2", name: "Second Inbox" },
  ],
) {
  const { client, wrapper } = supportQueries();
  client.setQueryData(keys.agents, []);
  client.setQueryData(keys.labels, []);
  client.setQueryData(keys.inboxes, inboxes);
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

  it("keeps Messages and export pending until the shown inbox is applied", async () => {
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }));
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    const { client, wrapper, fetchSupport } = supportQueries();
    const pending = pendingSupportResponse();
    fetchSupport.mockReturnValue(pending.promise);

    for (const key of [
      keys.agents,
      keys.teams,
      keys.labels,
      keys.businessHours,
    ]) {
      client.setQueryData(key, []);
    }

    const resolvedAt = "2026-04-08T12:00:00.000Z";

    for (const slice of [
      "messages-received",
      "messages-sent",
      "resolution-count",
      "snoozed-count",
    ]) {
      for (const inbox of [null, "east"]) {
        client.setQueryData(keys.reports(slice, inbox), {
          conversations: [
            { inboxId: "east", resolvedAt },
            { inboxId: "west", resolvedAt },
          ],
          messages: [],
        });
      }
    }

    render(
      <NuqsTestingAdapter
        searchParams="?from=2026-04-01&to=2026-05-01"
        hasMemory
      >
        <InboxReport />
      </NuqsTestingAdapter>,
      { wrapper },
    );
    expect(
      screen
        .getByRole("button", { name: "Export" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    expect(screen.getByRole("status", { name: "Loading report" })).toBeTruthy();
    expect(screen.queryByText("2")).toBeNull();
    pending.resolve(
      Response.json({
        inboxes: [
          {
            id: "east",
            name: "East",
            tenantId: "tenant",
            channel: "email",
            inboundAddress: "east@example.test",
            fromAddress: "east@example.test",
            fromName: "East",
            replyToAddress: null,
            description: null,
            isDefault: true,
            createdAt: resolvedAt,
            updatedAt: resolvedAt,
          },
        ],
      }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("status", { name: "Loading report" }),
      ).toBeNull(),
    );

    const summary = screen.getByRole("region", {
      name: "Inbox summary",
    });

    expect(
      screen.getByRole("combobox", { name: "Inbox" }).textContent,
    ).toContain("East");
    expect(within(summary).getByText("1")).toBeTruthy();
    expect(within(summary).queryByText("2")).toBeNull();
  });

  it("keeps supported linked scopes and their target", () => {
    const updated = showScopes(
      "team",
      "team-1",
      <ReportScopeSelect kinds={["all", "team"]} />,
    );

    expect(screen.getByRole("combobox", { name: "Team" })).toBeTruthy();
    expect(updated).not.toHaveBeenCalled();
  });

  it.each([
    ["all", "", "inbox-1", "General Inbox"],
    ["agent", "agent-1", "inbox-1", "General Inbox"],
    ["all", "inbox-2", "inbox-2", "Second Inbox"],
  ])(
    "persists the displayed inbox for %s / %s links",
    async (kind, id, expectedId, name) => {
      const updated = showScopes(
        kind,
        id,
        <ReportScopeSelect lockKind="inbox" />,
      );

      expect(screen.queryByRole("combobox", { name: "Scope" })).toBeNull();
      expect(
        screen.getByRole("combobox", { name: "Inbox" }).textContent,
      ).toContain(name);
      await waitFor(() => expect(updated).toHaveBeenCalledOnce());
      const params = updated.mock.calls[0]?.[0].searchParams;
      expect(params?.get("scopeKind")).toBe("inbox");
      expect(params?.get("scopeId")).toBe(expectedId);
      expect(params?.get("from")).toBe("2026-04-01T00:00:00.000Z");
    },
  );

  it("counts every inbox when a linked agent opens Messages and no inbox exists", async () => {
    const updated = showScopes(
      "agent",
      "agent-1",
      <ReportScopeSelect lockKind="inbox" />,
      [],
    );

    await waitFor(() => expect(updated).toHaveBeenCalledOnce());
    const params = updated.mock.calls[0]?.[0].searchParams;
    expect(params?.has("scopeKind")).toBe(false);
    expect(params?.has("scopeId")).toBe(false);
    expect(screen.getByText("All inboxes")).toBeTruthy();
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
    expect(screen.queryByRole("combobox", { name: "Team" })).toBeNull();
  });

  it("offers actual teams rather than silently using all conversations", () => {
    showScopes("team", "", <ReportScopeSelect />);
    expect(screen.getByRole("combobox", { name: "Team" })).toBeTruthy();
    expect(screen.getByText("Care team")).toBeTruthy();
  });

  it("keeps an unavailable linked inbox explicit until another is chosen", () => {
    const updated = showScopes(
      "inbox",
      "missing",
      <ReportScopeSelect lockKind="inbox" />,
    );

    expect(screen.getByRole("status").textContent).toContain(
      "The selected inbox is unavailable",
    );
    expect(
      screen.getByRole("combobox", { name: "Inbox" }).textContent,
    ).not.toContain("General Inbox");
    expect(updated).not.toHaveBeenCalled();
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
