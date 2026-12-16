// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { pendingSupportResponse, supportQueries } from "../support-fixture";
import { ConfirmProvider } from "../../../../../../../apps/admin/features/support-hub/components/workspace/confirm-provider";
import { LabelsSettingsPanel } from "../../../../../../../apps/admin/features/support-hub/components/settings/labels/LabelsSettingsPanel";
import { LabelForm } from "../../../../../../../apps/admin/features/support-hub/components/labels/LabelForm";
import { MacroPreviewLine } from "../../../../../../../apps/admin/features/support-hub/components/macros/MacroPreviewLine";
import { DeleteSavedViewConfirm } from "../../../../../../../apps/admin/features/support-hub/components/views/DeleteSavedViewConfirm";
import { DEFAULT_SUPPORT_INBOX_ROUTE_STATE } from "../../../../../../../apps/admin/features/support-hub/types/route-state";

const mocks = vi.hoisted(() => ({
  save: vi.fn().mockResolvedValue("label"),
  remove: vi.fn(),
}));

vi.mock(
  "../../../../../../../apps/admin/features/support-hub/hooks/use-support-mutations",
  () => ({
    useDeleteSupportLabel: () => ({
      mutateAsync: mocks.remove,
      isPending: false,
    }),
    useSaveSupportLabel: () => ({ mutateAsync: mocks.save, isPending: false }),
    useDeleteSupportSavedView: () => ({
      mutateAsync: mocks.remove,
      isPending: false,
    }),
  }),
);

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

test("reports label draft changes and saves a non-Latin label with a nonempty slug", async () => {
  const onStateChange = vi.fn<() => void>();
  render(
    <LabelForm
      onSaved={vi.fn<() => void>()}
      onCancel={vi.fn<() => void>()}
      onStateChange={onStateChange}
    />,
  );
  expect(onStateChange).toHaveBeenLastCalledWith({
    hasChanges: false,
    isSaving: false,
  });
  fireEvent.change(screen.getByLabelText("Name"), {
    target: { value: "ช่วยเหลือ" },
  });
  expect(onStateChange).toHaveBeenLastCalledWith({
    hasChanges: true,
    isSaving: false,
  });
  expect(
    screen.getByLabelText("Name").closest("form")?.className,
  ).not.toContain("border");
  fireEvent.click(screen.getByRole("button", { name: "Create label" }));
  const slug: unknown = expect.stringMatching(/^label-.+/);

  await waitFor(() =>
    expect(mocks.save).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "ช่วยเหลือ",
        slug,
      }),
    ),
  );
});

test("does not call loading macro targets unavailable", async () => {
  const { wrapper, fetchSupport } = supportQueries();
  const agents = pendingSupportResponse();

  fetchSupport.mockImplementation(async (path) => {
    switch (path) {
      case "/api/admin/support/agents": {
        return await agents.promise;
      }

      case "/api/admin/support/teams": {
        return Response.json({ teams: [] });
      }

      case "/api/admin/support/labels": {
        return Response.json({ labels: [] });
      }

      case "/api/admin/support/canned-responses": {
        return Response.json({ cannedResponses: [] });
      }

      default: {
        throw new Error(`Unexpected support request: ${path}`);
      }
    }
  });

  const { rerender } = render(
    <MacroPreviewLine
      actions={[
        { kind: "assign_agent", agentId: "agent-1" },
        { kind: "add_label", labelId: "label-1" },
        { kind: "send_canned_response", cannedResponseId: "response-1" },
      ]}
    />,
    { wrapper },
  );

  expect(screen.queryByText(/unavailable/)).toBeNull();
  expect(screen.getByText("Assign agent")).toBeTruthy();
  agents.resolve(Response.json({ agents: [] }));
  rerender(
    <MacroPreviewLine
      actions={[{ kind: "assign_agent", agentId: "agent-1" }]}
    />,
  );
  await expect(
    screen.findByText("Assign agent: Agent unavailable"),
  ).resolves.toBeTruthy();
});

test("keeps failed view deletion open, blocks duplicate deletion, and permits retry", async () => {
  const { promise, reject } = Promise.withResolvers<never>();
  mocks.remove.mockReturnValueOnce(promise).mockResolvedValueOnce(undefined);
  const close = vi.fn<() => void>();
  render(
    <DeleteSavedViewConfirm
      view={{
        id: "view-1",
        name: "My view",
        slug: "my-view",
        tenantId: "tenant-1",
        ownerAgentId: "agent-1",
        scope: "personal",
        filter: DEFAULT_SUPPORT_INBOX_ROUTE_STATE,
        createdAt: "2026-11-09T10:00:00Z",
        updatedAt: "2026-11-09T10:00:00Z",
      }}
      onClose={close}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Delete view" }));
  expect(
    screen.getByRole("button", { name: "Cancel" }).hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Delete view" }));
  fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
  expect(close).not.toHaveBeenCalled();
  expect(mocks.remove).toHaveBeenCalledOnce();
  reject(new Error("Failed"));
  await screen.findByRole("alert");
  expect(close).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Delete view" }));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
});

test("asks before discarding a changed label from settings", async () => {
  const { wrapper, fetchSupport } = supportQueries();
  fetchSupport.mockResolvedValue(Response.json({ labels: [] }));
  render(
    <ConfirmProvider>
      <LabelsSettingsPanel />
    </ConfirmProvider>,
    { wrapper },
  );
  const add = await screen.findByRole("button", { name: "New label" });
  await waitFor(() => expect(add).toHaveProperty("disabled", false));
  fireEvent.click(add);
  fireEvent.change(await screen.findByLabelText("Name"), {
    target: { value: "Unfinished" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await expect(
    screen.findByRole("alertdialog", {
      name: "Discard unsaved changes?",
    }),
  ).resolves.toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
  expect(screen.getByLabelText<HTMLInputElement>("Name").value).toBe(
    "Unfinished",
  );
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Discard changes" }),
  );
  await waitFor(() => expect(screen.queryByLabelText("Name")).toBeNull());
});
