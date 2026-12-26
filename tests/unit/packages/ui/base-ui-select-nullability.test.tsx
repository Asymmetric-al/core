// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render as renderControl,
  screen,
  waitFor,
} from "@testing-library/react";
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import { QueryClientProvider } from "../../../../packages/ui/node_modules/@tanstack/react-query/build/modern/index.js";
import {
  supportHubQueryKeys,
  getAdminSurfaceQueryKey,
} from "../../../../packages/database/query-keys";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LocationEditor } from "../../../../apps/admin/features/mission-control/locations/components/LocationEditor";
import { ReportFilters } from "../../../../apps/admin/features/support-hub/components/reports/ReportFilters";
import { ReportScopeSelect } from "../../../../apps/admin/features/support-hub/components/reports/ReportScopeSelect";
import { AutomationActionRow } from "../../../../apps/admin/features/support-hub/components/settings/automations/AutomationActionRow";
import { AutomationConditionRow } from "../../../../apps/admin/features/support-hub/components/settings/automations/AutomationConditionRow";
import { AutomationRuleForm } from "../../../../apps/admin/features/support-hub/components/settings/automations/AutomationRuleForm";
import { MacroActionEditor } from "../../../../apps/admin/features/support-hub/components/settings/macros/MacroActionEditor";
import { StatusFilter } from "../../../../apps/admin/features/support-hub/components/toolbar/StatusFilter";
import { TaskDialog } from "../../../../packages/missionary/components/task-dialog";
import { DataGridCell } from "../../../../packages/ui/components/shadcn/data-grid/data-grid-cell";
import { DataTablePagination } from "../../../../packages/ui/components/shadcn/data-table/data-table-pagination";
import {
  dataTableFeatures,
  useTable,
} from "../../../../packages/ui/components/shadcn/data-table/tanstack";

import { NuqsTestingAdapter } from "../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";
import type { Select } from "../../../../packages/ui/node_modules/@base-ui/react/select/index.mjs";

const { emitChanges, setReportState } = vi.hoisted(() => ({
  emitChanges: new Map<string, (value: string | null) => void>(),
  setReportState: vi.fn<(params: URLSearchParams) => void>(),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Base UI Select has no action to emit null or invalid sizes for a required selection. Capture its callback while rendering the real Root.
vi.mock(
  "../../../../packages/ui/node_modules/@base-ui/react/select/index.mjs",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../../packages/ui/node_modules/@base-ui/react/select/index.mjs")
      >();

    return {
      ...actual,
      Select: {
        ...actual.Select,
        Root: (props: Select.Root.Props<string>) => {
          emitChanges.set(String(props.value), (value) =>
            props.onValueChange?.(value, {
              reason: "none",
              event: new Event("change"),
              cancel() {},
              allowPropagation() {},
              isCanceled: false,
              isPropagationAllowed: false,
              trigger: undefined,
            }),
          );

          return <actual.Select.Root {...props} />;
        },
      },
    };
  },
);

const initialReport = {
  scopeKind: "inbox",
  scopeId: "inbox-1",
  groupBy: "day",
  from: "2026-05-01",
  to: "2026-05-02",
  businessHoursOnly: "false",
};

const client = getQueryClient();
const defaults = client.getDefaultOptions();
const unexpected: string[] = [];

function render(element: React.ReactElement) {
  return renderControl(element, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>
        <NuqsTestingAdapter
          searchParams={initialReport}
          hasMemory
          onUrlUpdate={({ searchParams }) => setReportState(searchParams)}
        >
          {children}
        </NuqsTestingAdapter>
      </QueryClientProvider>
    ),
  });
}

beforeEach(() => {
  client.setDefaultOptions({ queries: { enabled: false, retry: false } });
  client.setQueryData(supportHubQueryKeys.agents, []);
  client.setQueryData(supportHubQueryKeys.teams, []);
  client.setQueryData(supportHubQueryKeys.inboxes, [
    { id: "inbox-1", name: "General Inbox" },
  ]);
  client.setQueryData(supportHubQueryKeys.labels, []);
  client.setQueryData(supportHubQueryKeys.macros, []);
  client.setQueryData(supportHubQueryKeys.cannedResponses, []);
  client.setQueryData(supportHubQueryKeys.conversations, { conversations: [] });
  client.setQueryData(getAdminSurfaceQueryKey("locations"), {
    locations: [],
    linkedEntities: { missionaries: [], projects: [] },
  });
  unexpected.length = 0;
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      if (input === "/api/auth/session?profile=1" && init?.method === "GET") {
        return Response.json({ user: null, profile: null });
      }

      unexpected.push(input instanceof Request ? input.url : String(input));
      throw new Error("Unexpected select consumer request");
    },
  );

  emitChanges.clear();
  setReportState.mockReset();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );

  if (!("scrollIntoView" in Element.prototype)) {
    Object.assign(Element.prototype, { scrollIntoView: () => {} });
  }
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  client.clear();
  client.setDefaultOptions(defaults);

  if (unexpected.length > 0) {
    throw new Error(
      `Unexpected select consumer requests: ${unexpected.join(", ")}`,
    );
  }
});

function emitChange(currentValue: string, nextValue: string | null) {
  const emit = emitChanges.get(currentValue);
  expect(emit).toBeDefined();
  act(() => emit?.(nextValue));
}

async function choose(name: string, option: string) {
  fireEvent.mouseDown(screen.getByRole("combobox", { name }));
  const item = await screen.findByRole("option", { name: option });
  fireEvent.pointerDown(item, { pointerType: "mouse", buttons: 1 });
  fireEvent.click(item);
}

describe("required Select consumers", () => {
  it("preserves report scope on null and still clears the id for a real scope change", async () => {
    render(<ReportScopeSelect />);
    emitChange("inbox", null);
    expect(setReportState).not.toHaveBeenCalled();
    await choose("Scope", "All");
    await waitFor(() =>
      expect(setReportState).toHaveBeenCalledExactlyOnceWith(
        new URLSearchParams({
          groupBy: "day",
          from: "2026-05-01",
          to: "2026-05-02",
          businessHoursOnly: "false",
        }),
      ),
    );
  });

  it.each([
    { name: "Task type", value: "to_do", label: "To-do", next: "Call" },
    { name: "Priority", value: "none", label: "None", next: "High" },
    {
      name: "Status",
      value: "not_started",
      label: "Not started",
      next: "Waiting",
    },
  ])(
    "preserves $name on null and accepts a listed option",
    async ({ name, value, label, next }) => {
      render(<TaskDialog open onOpenChange={vi.fn<() => void>()} />);
      const trigger = screen.getByRole("combobox", { name });
      expect(trigger.textContent).toContain(label);
      emitChange(value, null);
      expect(trigger.textContent).toContain(label);
      await choose(name, next);
      expect(trigger.textContent).toContain(next);
    },
  );

  it("preserves marker type on null and still updates the linked-entity field", async () => {
    render(
      <LocationEditor
        isOpen
        location={null}
        onOpenChange={vi.fn<() => void>()}
      />,
    );
    const trigger = screen.getByRole("combobox", { name: "Marker type" });
    expect(trigger.textContent).toContain("Custom");
    emitChange("custom", null);
    expect(trigger.textContent).toContain("Custom");
    expect(screen.queryByRole("note")).toBeNull();
    await choose("Marker type", "Project");
    expect(trigger.textContent).toContain("Project");
    // Project markers can't link to a project record yet: the editor says so
    // instead of offering a project picker.
    expect(screen.getByRole("note").textContent).toContain(
      "Project links aren’t available yet",
    );
    expect(screen.queryByRole("combobox", { name: /link to/i })).toBeNull();
    await choose("Marker type", "Missionary");
    expect(trigger.textContent).toContain("Missionary");
    expect(screen.queryByRole("note")).toBeNull();
    expect(screen.getByText("Link to missionary")).toBeTruthy();
  });
});

const rows = Array.from({ length: 11 }, (_, index) => ({ id: String(index) }));
const columns = [{ accessorKey: "id" }];

function PaginationHarness() {
  const table = useTable({
    features: dataTableFeatures,
    data: rows,
    columns,
    initialState: { pagination: { pageIndex: 0, pageSize: 5 } },
  });

  return (
    <>
      <DataTablePagination table={table} />
      <output>
        {table.getRowModel().rows.length} rows; {table.getPageCount()} pages
      </output>
    </>
  );
}

describe("pagination Select values", () => {
  it.each([null, "0", "-1", "NaN", "1.5"])(
    "ignores invalid page size %s",
    (value) => {
      render(<PaginationHarness />);
      emitChange("5", value);
      expect(screen.getByRole("status").textContent).toBe("5 rows; 3 pages");
      expect(
        screen.getByRole("combobox", { name: "Rows per page" }).textContent,
      ).toContain("5");
    },
  );
});

describe("remaining single-Select callback contracts", () => {
  it("does not commit or end a data-grid edit on null", async () => {
    const onChange = vi.fn<() => void>();
    const onEndEdit = vi.fn<() => void>();
    render(
      <DataGridCell
        label="Plan"
        value="basic"
        cellType="select"
        isEditing
        isSelected
        options={[
          { value: "basic", label: "Basic" },
          { value: "premium", label: "Premium" },
        ]}
        onChange={onChange}
        onEndEdit={onEndEdit}
        onStartEdit={vi.fn<() => void>()}
      />,
    );
    emitChange("basic", null);
    expect(onChange).not.toHaveBeenCalled();
    expect(onEndEdit).not.toHaveBeenCalled();
    const option = await screen.findByRole("option", { name: "Premium" });
    fireEvent.pointerDown(option, { pointerType: "mouse", buttons: 1 });
    fireEvent.click(option);
    expect(onChange).toHaveBeenCalledExactlyOnceWith("premium");
    expect(onEndEdit).toHaveBeenCalledWith();
  });

  it("preserves required inbox status", async () => {
    const onValueChange = vi.fn<() => void>();
    render(<StatusFilter value="open" onValueChange={onValueChange} />);
    emitChange("open", null);
    expect(onValueChange).not.toHaveBeenCalled();
    await choose("Status filter", "Resolved");
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith("resolved");
  });

  it("preserves required report grouping", async () => {
    render(<ReportFilters hideScope />);
    emitChange("day", null);
    expect(setReportState).not.toHaveBeenCalled();
    await choose("Group by", "Week");
    await waitFor(() =>
      expect(setReportState).toHaveBeenCalledExactlyOnceWith(
        new URLSearchParams({ ...initialReport, groupBy: "week" }),
      ),
    );
  });

  it("preserves automation condition kind", async () => {
    const onChange = vi.fn<() => void>();
    render(
      <ul>
        <AutomationConditionRow
          index={0}
          condition={{ kind: "inbox_is", inboxId: "inbox-1" }}
          onChange={onChange}
          onRemove={vi.fn<() => void>()}
        />
      </ul>,
    );
    emitChange("inbox_is", null);
    expect(onChange).not.toHaveBeenCalled();
    emitChange("inbox_is", "subject_contains");
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "subject_contains" }),
    );
  });

  it("preserves the automation trigger", () => {
    render(
      <AutomationRuleForm
        onSaved={vi.fn<() => void>()}
        onCancel={vi.fn<() => void>()}
      />,
    );
    const trigger = screen.getByRole("combobox", { name: "Trigger" });
    const label = trigger.textContent;
    emitChange("conversation_created", null);
    expect(trigger.textContent).toBe(label);
    emitChange("conversation_created", "message_received");
    expect(trigger.textContent).not.toBe(label);
  });

  it("preserves automation action kind", () => {
    const onChange = vi.fn<() => void>();
    render(
      <ul>
        <AutomationActionRow
          index={0}
          action={{ kind: "set_status", status: "open" }}
          onChange={onChange}
          onRemove={vi.fn<() => void>()}
        />
      </ul>,
    );
    emitChange("set_status", null);
    expect(onChange).not.toHaveBeenCalled();
    emitChange("set_status", "set_priority");
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "set_priority" }),
    );
  });

  it("preserves automation priority", () => {
    const onChange = vi.fn<() => void>();
    render(
      <ul>
        <AutomationActionRow
          index={0}
          action={{ kind: "set_priority", priority: "low" }}
          onChange={onChange}
          onRemove={vi.fn<() => void>()}
        />
      </ul>,
    );
    emitChange("low", null);
    expect(onChange).not.toHaveBeenCalled();
    emitChange("low", "high");
    expect(onChange).toHaveBeenCalledExactlyOnceWith({
      kind: "set_priority",
      priority: "high",
    });
  });

  it("preserves automation status", () => {
    const onChange = vi.fn<() => void>();
    render(
      <ul>
        <AutomationActionRow
          index={0}
          action={{ kind: "set_status", status: "open" }}
          onChange={onChange}
          onRemove={vi.fn<() => void>()}
        />
      </ul>,
    );
    emitChange("open", null);
    expect(onChange).not.toHaveBeenCalled();
    emitChange("open", "resolved");
    expect(onChange).toHaveBeenCalledExactlyOnceWith({
      kind: "set_status",
      status: "resolved",
    });
  });

  it("preserves macro action kind", () => {
    const onChange = vi.fn<() => void>();
    render(
      <MacroActionEditor
        rows={[{ id: "row-1", value: { kind: "set_status", status: "open" } }]}
        onChange={onChange}
      />,
    );
    emitChange("set_status", null);
    expect(onChange).not.toHaveBeenCalled();
    emitChange("set_status", "set_priority");
    const priority: unknown = expect.objectContaining({ kind: "set_priority" });
    expect(onChange).toHaveBeenCalledWith([{ id: "row-1", value: priority }]);
  });

  it("preserves macro status", () => {
    const onChange = vi.fn<() => void>();
    render(
      <MacroActionEditor
        rows={[{ id: "row-1", value: { kind: "set_status", status: "open" } }]}
        onChange={onChange}
      />,
    );
    emitChange("open", null);
    expect(onChange).not.toHaveBeenCalled();
    emitChange("open", "resolved");
    expect(onChange).toHaveBeenCalledExactlyOnceWith([
      { id: "row-1", value: { kind: "set_status", status: "resolved" } },
    ]);
  });

  it("preserves macro priority", () => {
    const onChange = vi.fn<() => void>();
    render(
      <MacroActionEditor
        rows={[
          { id: "row-1", value: { kind: "set_priority", priority: "low" } },
        ]}
        onChange={onChange}
      />,
    );
    emitChange("low", null);
    expect(onChange).not.toHaveBeenCalled();
    emitChange("low", "high");
    expect(onChange).toHaveBeenCalledExactlyOnceWith([
      { id: "row-1", value: { kind: "set_priority", priority: "high" } },
    ]);
  });
});
