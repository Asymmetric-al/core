// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { NuqsTestingAdapter } from "../../../../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";
import { SavedViewsList } from "../../../../../../../apps/admin/features/support-hub/components/settings/saved-views/SavedViewsList";
import { DeleteSavedViewConfirm } from "../../../../../../../apps/admin/features/support-hub/components/views/DeleteSavedViewConfirm";
import { SavedViewsBar } from "../../../../../../../apps/admin/features/support-hub/components/views/SavedViewsBar";
import { SaveViewDialog } from "../../../../../../../apps/admin/features/support-hub/components/views/SaveViewDialog";
import { ConfirmProvider } from "../../../../../../../apps/admin/features/support-hub/components/workspace/confirm-provider";
import { DEFAULT_SUPPORT_INBOX_ROUTE_STATE } from "../../../../../../../apps/admin/features/support-hub/types/route-state";

import { supportQueries } from "../support-fixture";
import { supportHubQueryKeys as keys } from "@asym/database/query-keys";

import type { SupportSavedView } from "../../../../../../../apps/admin/features/support-hub/types";

function savedView(
  scope: SupportSavedView["scope"],
  ownerAgentId: string | null,
): SupportSavedView {
  return {
    id: "view-1",
    tenantId: "tenant-1",
    name: "Team queue",
    slug: "team-queue",
    scope,
    ownerAgentId,
    filter: { ...DEFAULT_SUPPORT_INBOX_ROUTE_STATE, view: "mine" },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

const access = { agentId: "agent-1", canManageAll: true };

function withSavedViews(views: SupportSavedView[]) {
  const queries = supportQueries();
  queries.client.setQueryData(keys.savedViews, { savedViews: views, access });
  queries.client.setQueryData(keys.agents, []);

  return queries;
}

function descriptionOf(dialog: HTMLElement): string | null | undefined {
  const id = dialog.getAttribute("aria-describedby") ?? "";

  return document.querySelector(`[id="${id}"]`)?.textContent;
}

afterEach(cleanup);

describe("Support saved-view wording", () => {
  it("writes the empty saved-views line as two sentences", () => {
    const { wrapper } = withSavedViews([]);
    render(
      <NuqsTestingAdapter>
        <SavedViewsBar />
      </NuqsTestingAdapter>,
      { wrapper },
    );
    expect(
      screen.getByText("No saved views yet. Save a filter to find it again."),
    ).toBeTruthy();
  });

  it("lists everything a new view saves, layout included, without saying the team gets it", () => {
    const { wrapper } = withSavedViews([]);
    render(
      <SaveViewDialog
        open
        onOpenChange={() => {}}
        routeState={DEFAULT_SUPPORT_INBOX_ROUTE_STATE}
      />,
      { wrapper },
    );
    const dialog = screen.getByRole("dialog", { name: "Save current filter" });
    expect(dialog.getAttribute("aria-describedby")).toBeTruthy();

    expect(descriptionOf(dialog)).toBe(
      "Saves the inbox’s current view, layout, inbox, status, labels, assignee, and search.",
    );
  });

  it("says that saving an edited view replaces its filters with the current ones", () => {
    const { wrapper } = withSavedViews([]);
    render(
      <SaveViewDialog
        open
        onOpenChange={() => {}}
        routeState={DEFAULT_SUPPORT_INBOX_ROUTE_STATE}
        editingView={savedView("personal", "agent-1")}
      />,
      { wrapper },
    );
    const dialog = screen.getByRole("dialog", { name: "Edit saved view" });

    expect(descriptionOf(dialog)).toBe(
      "Saving also replaces its filters with the inbox’s current view, layout, inbox, status, labels, assignee, and search.",
    );
  });

  it.each([
    [
      "workspace",
      null,
      "Remove Team queue from saved views? It’s removed for everyone in the workspace. Links to its filters still work.",
    ],
    [
      "personal",
      "agent-1",
      "Remove Team queue from saved views? Links to its filters still work.",
    ],
  ] as const)(
    "tells the inbox what deleting a %s view does, not that links break",
    (scope, owner, expected) => {
      const { wrapper } = withSavedViews([]);
      render(
        <DeleteSavedViewConfirm
          view={savedView(scope, owner)}
          onClose={() => {}}
        />,
        { wrapper },
      );

      const dialog = screen.getByRole("alertdialog", {
        name: "Delete saved view",
      });

      expect(descriptionOf(dialog)).toBe(expected);
    },
  );

  it.each([
    [
      "workspace",
      null,
      "It’s removed for everyone in the workspace. Links to its filters still work.",
    ],
    ["personal", "agent-1", "Links to its filters still work."],
  ] as const)(
    "tells settings what deleting a %s view does, not that links break",
    async (scope, owner, expected) => {
      const { wrapper } = withSavedViews([savedView(scope, owner)]);
      render(
        <ConfirmProvider>
          <SavedViewsList />
        </ConfirmProvider>,
        { wrapper },
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Delete Team queue" }),
      );

      const dialog = await screen.findByRole("alertdialog", {
        name: "Delete the Team queue view?",
      });

      expect(descriptionOf(dialog)).toBe(expected);
    },
  );
});
