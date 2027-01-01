// @vitest-environment jsdom

import { toast } from "sonner";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SavedViewsList } from "../../../../../../../apps/admin/features/support-hub/components/settings/saved-views/SavedViewsList";

import type { SupportSavedView } from "../../../../../../../apps/admin/features/support-hub/types";

import { pendingSupportResponse, supportQueries } from "../support-fixture";
import { supportHubQueryKeys as keys } from "@asym/database/query-keys";

import { ConfirmProvider } from "../../../../../../../apps/admin/features/support-hub/components/workspace/confirm-provider";
import type { SupportSettingsAccess } from "../../../../../../../apps/admin/features/support-hub/lib/settings-access";

function view(
  id: string,
  name: string,
  scope: SupportSavedView["scope"],
  ownerAgentId: string | null,
): SupportSavedView {
  return {
    id,
    tenantId: "tenant-1",
    name,
    slug: id,
    scope,
    ownerAgentId,
    filter: {
      view: "mine",
      layout: "table",
      status: "open",
      q: "",
      labelSlugs: [],
      assignee: "",
    },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

const MY_OPEN_HREF = "/support?view=mine&layout=table&status=open";

function savedViews() {
  const queries = supportQueries();
  queries.client.setQueryData(keys.agents, [
    {
      id: "agent-david",
      name: "David",
      email: "david@example.org",
      avatarUrl: null,
      title: null,
    },
    {
      id: "agent-emily",
      name: "Emily",
      email: "emily@example.org",
      avatarUrl: null,
      title: null,
    },
  ]);

  return queries;
}

const personalAccess: SupportSettingsAccess = {
  agentId: "agent-david",
  canManageAll: false,
};

function renderList(access: SupportSettingsAccess = personalAccess) {
  const { client, wrapper, fetchSupport } = savedViews();
  client.setQueryData(keys.savedViews, {
    access,
    savedViews: [
      view("mine", "My open", "personal", "agent-david"),
      view("theirs", "Emily only", "personal", "agent-emily"),
      view("shared", "Team queue", "workspace", null),
    ],
  });
  render(
    <ConfirmProvider>
      <SavedViewsList />
    </ConfirmProvider>,
    { wrapper },
  );

  return fetchSupport;
}

afterEach(cleanup);

async function menuItemsFor(name: string): Promise<string[]> {
  fireEvent.click(screen.getByRole("button", { name: `Actions for ${name}` }));
  const menu = await screen.findByRole("menu");

  const items = within(menu)
    .getAllByRole("menuitem")
    .map((item) => item.textContent?.trim() ?? "");

  fireEvent.keyDown(menu, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

  return items;
}

describe("Saved views settings access", () => {
  it("offers Delete only on the agent's own personal view", async () => {
    renderList();
    expect(screen.getByRole("button", { name: "Delete My open" })).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Delete Emily only" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Delete Team queue" }),
    ).toBeNull();
    await expect(menuItemsFor("My open")).resolves.toEqual([
      "Open in inbox",
      "Copy link",
    ]);
    await expect(menuItemsFor("Emily only")).resolves.toEqual([
      "Open in inbox",
      "Copy link",
    ]);
    await expect(menuItemsFor("Team queue")).resolves.toEqual([
      "Open in inbox",
      "Copy link",
    ]);
  });

  it("lets a support admin delete any view", async () => {
    renderList({ agentId: null, canManageAll: true });

    for (const name of ["My open", "Emily only", "Team queue"]) {
      expect(
        screen.getByRole("button", { name: `Delete ${name}` }),
      ).toBeTruthy();
    }
  });

  it("asks before deleting, naming the view", async () => {
    const fetchSupport = renderList();
    fireEvent.click(screen.getByRole("button", { name: "Delete My open" }));
    const dialogs = await screen.findAllByRole("alertdialog");
    expect(dialogs).toHaveLength(1);
    expect(
      screen.getByRole("alertdialog", { name: "Delete the My open view?" }),
    ).toBe(dialogs[0]);
    expect(fetchSupport).not.toHaveBeenCalled();
  });
});

describe("Saved views settings list", () => {
  it("links each view name, and Open in inbox, to the inbox with its filters", async () => {
    renderList();
    expect(
      screen.getByRole("link", { name: "My open" }).getAttribute("href"),
    ).toBe(MY_OPEN_HREF);
    fireEvent.click(
      screen.getByRole("button", { name: "Actions for My open" }),
    );
    const open = await screen.findByRole("menuitem", { name: "Open in inbox" });
    expect(open.getAttribute("href")).toBe(MY_OPEN_HREF);
  });

  it("describes filters in plain words, never raw keys", () => {
    renderList();
    expect(
      screen.getAllByText("My conversations · Open · Table layout"),
    ).toHaveLength(3);
    expect(screen.queryByText(/view:|status:|layout:/)).toBeNull();
  });

  it("asks for no inbox names while no view is narrowed to one", () => {
    expect(renderList()).not.toHaveBeenCalled();
  });

  it("names the inbox a view is narrowed to, and links to it", async () => {
    const { client, wrapper, fetchSupport } = savedViews();
    const gifts = view("gifts", "Gifts to take", "personal", "agent-david");
    client.setQueryData(keys.savedViews, {
      access: personalAccess,
      savedViews: [
        {
          ...gifts,
          filter: {
            ...gifts.filter,
            view: "unassigned",
            inboxId: "inbox-gifts",
          },
        },
      ],
    });
    const names = pendingSupportResponse();
    fetchSupport.mockReturnValue(names.promise);
    render(
      <ConfirmProvider>
        <SavedViewsList />
      </ConfirmProvider>,
      { wrapper },
    );

    expect(
      screen.getByText("Unassigned · One inbox · Open · Table layout"),
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Gifts to take" }).getAttribute("href"),
    ).toBe(
      "/support?view=unassigned&layout=table&status=open&inbox=inbox-gifts",
    );
    names.resolve(
      Response.json({
        inboxes: [
          {
            id: "inbox-gifts",
            tenantId: "tenant-1",
            name: "Gifts",
            channel: "email",
            inboundAddress: null,
            fromAddress: null,
            fromName: null,
            replyToAddress: null,
            description: null,
            isDefault: false,
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
        ],
      }),
    );
    await expect(
      screen.findByText("Unassigned · Inbox: Gifts · Open · Table layout"),
    ).resolves.toBeTruthy();
    expect(fetchSupport.mock.calls.map(([path]) => path)).toEqual([
      "/api/admin/support/inboxes",
    ]);
  });

  it("names the scope, and the owner of someone else's personal view", () => {
    renderList({ agentId: "agent-david", canManageAll: true });
    expect(screen.getByText("Personal")).toBeTruthy();
    expect(screen.getByText("Personal · Emily")).toBeTruthy();
    expect(screen.getByText("Workspace")).toBeTruthy();
  });

  it("doesn't call personal views shared across the team", () => {
    renderList();
    expect(screen.queryByText(/shared across the team/)).toBeNull();
  });

  it("copies the view's full link", async () => {
    const toastStart = toast.getHistory().length;
    const notificationId: unknown = expect.any(Number);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    renderList();
    fireEvent.click(
      screen.getByRole("button", { name: "Actions for My open" }),
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: "Copy link" }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        `${window.location.origin}${MY_OPEN_HREF}`,
      ),
    );
    expect(toast.getHistory().slice(toastStart)).toContainEqual({
      type: "success",
      title: "Link copied.",
      dismissible: true,
      id: notificationId,
    });
  });

  it("says when the link couldn't be copied", async () => {
    const toastStart = toast.getHistory().length;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error("denied")) },
    });
    renderList();
    fireEvent.click(
      screen.getByRole("button", { name: "Actions for My open" }),
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: "Copy link" }));
    await waitFor(() =>
      expect(
        toast
          .getHistory()
          .slice(toastStart)
          .filter((entry) => "type" in entry && entry.type === "error"),
      ).toHaveLength(1),
    );
    expect(toast.getHistory().slice(toastStart)).not.toContainEqual(
      expect.objectContaining({ type: "success" }),
    );
  });

  it("doesn't say there are no views while they load or after a failure", async () => {
    const { wrapper, fetchSupport } = savedViews();
    const request = pendingSupportResponse();
    fetchSupport.mockReturnValueOnce(request.promise);
    render(<SavedViewsList />, { wrapper });
    expect(screen.queryByText("No saved views yet")).toBeNull();
    request.resolve(Response.json({ error: "Unavailable" }, { status: 500 }));
    await expect(
      screen.findByText("Couldn’t load saved views"),
    ).resolves.toBeTruthy();
    expect(screen.queryByText("No saved views yet")).toBeNull();
  });
});
