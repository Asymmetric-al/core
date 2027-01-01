// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, assert, expect, test, vi } from "vitest";
import { SaveViewDialog } from "../../../../../../../apps/admin/features/support-hub/components/views/SaveViewDialog";
import { SavedViewItem } from "../../../../../../../apps/admin/features/support-hub/components/views/SavedViewItem";

import { supportQueries, supportWriteBody } from "../support-fixture";
import { supportHubQueryKeys as keys } from "@asym/database/query-keys";

import { DEFAULT_SUPPORT_INBOX_ROUTE_STATE } from "../../../../../../../apps/admin/features/support-hub/types/route-state";
import type {
  SupportSavedView,
  SupportInboxRouteState,
} from "../../../../../../../apps/admin/features/support-hub/types";

const view: SupportSavedView = {
  id: "view-1",
  name: "Shared",
  slug: "shared",
  tenantId: "tenant-1",
  ownerAgentId: null,
  scope: "workspace",
  filter: {
    view: "all",
    layout: "board",
    status: "all",
    q: "",
    labelSlugs: [],
    assignee: "",
  },
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

function renderDialog(routeState: SupportInboxRouteState) {
  const { client, wrapper, fetchSupport } = supportQueries();
  const access = { agentId: "agent-1", canManageAll: false };
  client.setQueryData(keys.savedViews, { savedViews: [], access });
  const save = vi.fn<(body: ReturnType<typeof supportWriteBody>) => void>();
  fetchSupport.mockImplementation(async (path, init) => {
    if (path !== "/api/admin/support/saved-views") {
      throw new Error(`Unexpected saved views request: ${path}`);
    }

    if (init.method === "POST") {
      const body = supportWriteBody(init);
      save(body);

      return Response.json({ savedView: { ...view, ...body } });
    }

    if (init.method !== undefined) {
      throw new Error(`Unexpected method: ${init.method}`);
    }

    return Response.json({ savedViews: [], access });
  });
  render(
    <SaveViewDialog open onOpenChange={() => {}} routeState={routeState} />,
    { wrapper },
  );

  return { save, fetchSupport };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

test("restricts workspace scope and gives personal non-Latin views a slug and owner", async () => {
  const { save: saveView } = renderDialog(DEFAULT_SUPPORT_INBOX_ROUTE_STATE);
  const workspace = screen.getByRole("radio", { name: "Whole workspace" });
  expect(
    workspace.getAttribute("aria-disabled") === "true" ||
      workspace.hasAttribute("disabled"),
  ).toBe(true);
  expect(
    screen.getByText(
      "Only support admins can share a view with the whole workspace.",
    ),
  ).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "ไทย" } });
  fireEvent.click(screen.getByRole("button", { name: "Save view" }));
  await waitFor(() => expect(saveView).toHaveBeenCalledOnce());
  const saved = saveView.mock.lastCall;

  assert.isDefined(saved);
  expect(saved[0]).toMatchObject({ ownerAgentId: "agent-1" });
  expect(saved[0].slug).toMatch(/^view-/);
});

test("omits unavailable saved-view actions", () => {
  render(<SavedViewItem view={view} isActive={false} onSelect={() => {}} />);
  expect(
    screen.queryByRole("button", { name: /Saved view actions/ }),
  ).toBeNull();
});

const ROUTE_STATE: SupportInboxRouteState = {
  ...DEFAULT_SUPPORT_INBOX_ROUTE_STATE,
  view: "mine",
  status: "open",
};

test("submits the save view form once from the name field", async () => {
  const { save: saveView, fetchSupport } = renderDialog(ROUTE_STATE);
  const name = screen.getByLabelText<HTMLInputElement>("Name");
  const save = screen.getByRole("button", { name: "Save view" });
  expect(name.form).not.toBeNull();
  expect(save.closest("form")).toBe(name.form);
  expect(save.getAttribute("type")).toBe("submit");
  fireEvent.change(name, { target: { value: "Mine open" } });
  assert.isNotNull(name.form);
  fireEvent.submit(name.form);
  await waitFor(() => expect(fetchSupport).toHaveBeenCalledTimes(2));
  expect(fetchSupport).toHaveBeenNthCalledWith(
    1,
    "/api/admin/support/saved-views",
    expect.objectContaining({ method: "POST" }),
  );
  expect(fetchSupport).toHaveBeenNthCalledWith(
    2,
    "/api/admin/support/saved-views",
    expect.anything(),
  );
  expect(fetchSupport.mock.lastCall?.[1].method).toBeUndefined();
  expect(saveView).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ name: "Mine open", scope: "personal" }),
  );
});

test("saves the inbox the list is narrowed to", async () => {
  const { save: saveView } = renderDialog({
    ...ROUTE_STATE,
    view: "unassigned",
    inboxId: "inbox-gifts",
  });

  fireEvent.change(screen.getByLabelText("Name"), {
    target: { value: "Gifts to take" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save view" }));
  await waitFor(() => expect(saveView).toHaveBeenCalledOnce());
  expect(saveView.mock.lastCall?.[0]).toMatchObject({
    filter: { view: "unassigned", inboxId: "inbox-gifts" },
  });
});

test("keeps Save available and ties the missing name error to the field", () => {
  const { save: saveView, fetchSupport } = renderDialog(ROUTE_STATE);
  const name = screen.getByLabelText("Name");
  const save = screen.getByRole("button", { name: "Save view" });
  expect(save.hasAttribute("disabled")).toBe(false);
  expect(save.getAttribute("aria-disabled")).not.toBe("true");
  expect(name.getAttribute("aria-invalid")).not.toBe("true");
  save.focus();
  fireEvent.click(save);
  expect(saveView).not.toHaveBeenCalled();
  expect(fetchSupport).not.toHaveBeenCalled();
  expect(name.getAttribute("aria-invalid")).toBe("true");
  const errorId = name.getAttribute("aria-describedby");
  expect(errorId).toBeTruthy();
  assert.isNotNull(errorId);
  expect(document.querySelector(`[id="${errorId}"]`)?.textContent).toBe(
    "Enter a view name.",
  );
  expect(document.activeElement).toBe(name);
  fireEvent.change(name, { target: { value: "M" } });
  expect(name.getAttribute("aria-invalid")).not.toBe("true");
  expect(name.hasAttribute("aria-describedby")).toBe(false);
});

test("names the scope choice once, from its visible title", () => {
  renderDialog(ROUTE_STATE);
  const title = screen.getByText("Scope");
  // Not a legend that would name a wrapping group as well.
  expect(title.tagName).not.toBe("LEGEND");
  expect(title.closest("fieldset")).toBeNull();
  expect(screen.queryByRole("group", { name: "Scope" })).toBeNull();
  const radios = screen.getByRole("radiogroup", { name: "Scope" });
  expect(radios.hasAttribute("aria-label")).toBe(false);
  expect(radios.getAttribute("aria-labelledby")).toBe(title.id);
});
