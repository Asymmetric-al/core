// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, assert, expect, test, vi } from "vitest";

import { LabelForm } from "../../../../../../../apps/admin/features/support-hub/components/labels/LabelForm";
import { LabelManagerDialog } from "../../../../../../../apps/admin/features/support-hub/components/labels/LabelManagerDialog";

import { supportQueries, supportWriteBody } from "../support-fixture";
import { supportHubQueryKeys as keys } from "@asym/database/query-keys";

const labels = [
  {
    id: "a",
    tenantId: "tenant-1",
    name: "Receipts",
    slug: "receipts",
    tone: "blue",
    description: "Giving",
  },
  {
    id: "b",
    tenantId: "tenant-1",
    name: "Care",
    slug: "care",
    tone: "rose",
    description: "Care requests",
  },
];

function renderManager() {
  const { client, wrapper, fetchSupport } = supportQueries();
  client.setQueryData(keys.labels, labels);
  const save = vi.fn<(body: ReturnType<typeof supportWriteBody>) => void>();
  fetchSupport.mockImplementation(async (path, init) => {
    if (init.method === "POST" || init.method === "PATCH") {
      const body = supportWriteBody(init);
      save(body);

      return Response.json({
        label: { id: "new", tenantId: "tenant-1", ...body },
      });
    }

    if (path !== "/api/admin/support/labels") {
      throw new Error(`Unexpected labels request: ${path}`);
    }

    return Response.json({ labels });
  });
  render(<LabelManagerDialog open onOpenChange={vi.fn<() => void>()} />, {
    wrapper,
  });

  return save;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

test("associates an inline required-name error and uses plain colour names", () => {
  const { wrapper, fetchSupport } = supportQueries();

  const view = render(
    <LabelForm onSaved={vi.fn<() => void>()} onCancel={vi.fn<() => void>()} />,
    { wrapper },
  );

  const form = view.container.querySelector("form");
  expect(form).not.toBeNull();
  assert.isNotNull(form);
  fireEvent.submit(form);
  expect(screen.getByLabelText("Name").getAttribute("aria-invalid")).toBe(
    "true",
  );
  expect(screen.getByText("Enter a label name.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Use Red tone" })).toBeTruthy();
  expect(fetchSupport).not.toHaveBeenCalled();
});

test("resets the editor when switching labels without closing the dialog", async () => {
  const save = renderManager();
  fireEvent.click(screen.getByRole("button", { name: "Edit Receipts" }));
  fireEvent.change(screen.getByLabelText("Name"), {
    target: { value: "Unsaved" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Edit Care" }));
  expect(screen.getByLabelText<HTMLInputElement>("Name").value).toBe("Care");
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "b",
        name: "Care",
        tone: "rose",
        description: "Care requests",
      }),
    ),
  );
});

test("returns focus to the edited label's Edit button, or to New label, when the inline form closes", async () => {
  renderManager();
  // The dialog focuses its first control one animation frame after it opens.
  // Let it finish opening first: a frame that is still pending would move
  // focus to Edit Receipts after a later step had returned it.
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Edit Receipts" }),
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "Edit Care" }));
  const cancel = screen.getByRole("button", { name: "Cancel" });
  cancel.focus();
  fireEvent.click(cancel);
  expect(screen.queryByLabelText("Name")).toBeNull();
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Edit Care" }),
  );

  fireEvent.click(screen.getByRole("button", { name: "Edit Receipts" }));
  const saveChanges = screen.getByRole("button", { name: "Save changes" });
  saveChanges.focus();
  fireEvent.click(saveChanges);
  await waitFor(() => expect(screen.queryByLabelText("Name")).toBeNull());
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Edit Receipts" }),
  );

  fireEvent.click(screen.getByRole("button", { name: "New label" }));
  fireEvent.change(screen.getByLabelText("Name"), {
    target: { value: "Urgent" },
  });
  const create = screen.getByRole("button", { name: "Create label" });
  create.focus();
  fireEvent.click(create);
  await waitFor(() => expect(screen.queryByLabelText("Name")).toBeNull());
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "New label" }),
  );
});
