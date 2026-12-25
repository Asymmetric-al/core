import { supportHubQueryKeys } from "@asym/database/query-keys";
import { SearchableSelect } from "@asym/ui/components/shadcn/searchable-select";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { useState } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";

import { ConversationLabelMenu } from "../../../apps/admin/features/support-hub/components/detail/ConversationLabelMenu";
import { LabelFilter } from "../../../apps/admin/features/support-hub/components/toolbar/LabelFilter";
import { TaskPartnerSelect } from "../../../packages/missionary/components/task-partner-select";
import { DataTableFacetedFilter } from "../../../packages/ui/components/shadcn/data-table/data-table-faceted-filter";
import {
  FilterMultiSelectInput,
  FilterSelectInput,
} from "../../../packages/ui/components/shadcn/data-table/filters/filter-select-inputs";
import type {
  FilterFieldDefinition,
  FilterValue,
} from "../../../packages/ui/components/shadcn/data-table/filters/types";
import {
  dataTableFeatures,
  useTable,
} from "../../../packages/ui/components/shadcn/data-table/tanstack";
import type { ColumnDef } from "../../../packages/ui/components/shadcn/data-table/tanstack";

import type {
  SupportConversation,
  SupportLabel,
} from "../../../apps/admin/features/support-hub/types";

const names = Array.from({ length: 60 }, (_, index) => `Option ${index + 1}`);
const options = names.map((name) => ({ value: name, label: name }));

const labels: SupportLabel[] = names.map((name) => ({
  id: name,
  tenantId: "tenant-a",
  name,
  slug: name.toLowerCase().replace(" ", "-"),
  tone: "blue",
  description: null,
}));

const partners = names.map((name) => ({
  id: name,
  name,
  email: "partner@example.test",
}));

const field: FilterFieldDefinition = {
  id: "choice",
  label: "Choice",
  type: "select",
  options,
};

const at = "2026-01-01T00:00:00.000Z";

const conversation: SupportConversation = {
  id: "conversation-a",
  tenantId: "tenant-a",
  inboxId: "inbox-a",
  subject: "Fixture conversation",
  status: "open",
  priority: "normal",
  channel: "email",
  assignee: null,
  team: null,
  externalContactEmail: "contact@example.test",
  externalContactName: null,
  contact: null,
  labels: [],
  unreadCount: 0,
  messageCount: 1,
  firstMessageAt: at,
  lastMessageAt: at,
  lastCustomerMessageAt: at,
  lastMessageDirection: "inbound",
  firstRespondedAt: null,
  firstResponseDueAt: null,
  nextResponseDueAt: null,
  resolvedAt: null,
  snoozedUntil: null,
  escalatedAt: null,
  boardOrder: 0,
  slaPolicyId: null,
  createdAt: at,
  updatedAt: at,
};

const client = new QueryClient();

client.setQueryData(supportHubQueryKeys.labels, labels);

const rows = [{ choice: "Option 1" }];

const columns: ColumnDef<{ choice: string }>[] = [
  { accessorKey: "choice", filterFn: "arrIncludesSome" },
];

function FacetedFilter() {
  const table = useTable({
    features: dataTableFeatures,
    data: rows,
    columns,
    initialState: { columnFilters: [{ id: "choice", value: ["Option 1"] }] },
    autoResetPageIndex: false,
  });

  return (
    <DataTableFacetedFilter
      column={table.getColumn("choice")}
      title="Choice"
      options={options}
    />
  );
}

function SingleFilter() {
  const [value, setValue] = useState<FilterValue>("");

  return (
    <FilterSelectInput
      field={field}
      operator="equals"
      value={value}
      onChange={setValue}
    />
  );
}

function MultipleFilter() {
  const [value, setValue] = useState<FilterValue>(["Option 1"]);

  return (
    <FilterMultiSelectInput
      field={field}
      operator="in"
      value={value}
      onChange={setValue}
    />
  );
}

function PartnerPicker() {
  const [value, setValue] = useState("");
  const [open, setOpen] = useState(false);

  return (
    <TaskPartnerSelect
      donors={partners}
      value={value}
      loading={false}
      onChange={setValue}
      open={open}
      onOpenChange={setOpen}
    />
  );
}

function LabelsFilter() {
  const [value, setValue] = useState(["option-1"]);

  return <LabelFilter value={value} onValueChange={setValue} />;
}

const controls = new Map<string, ReactNode>([
  [
    "searchable select",
    <SearchableSelect key="select" aria-label="Choice" items={options} />,
  ],
  ["table column filter", <FacetedFilter key="column" />],
  ["table filter with one choice", <SingleFilter key="single" />],
  ["table filter with several choices", <MultipleFilter key="multiple" />],
  ["partner picker", <PartnerPicker key="partner" />],
  ["support label filter", <LabelsFilter key="filter" />],
  [
    "conversation labels",
    <ConversationLabelMenu key="labels" conversation={conversation} />,
  ],
]);

const root = document.querySelector<HTMLElement>("#root");

if (!root) {
  throw new Error("Missing #root mount element.");
}

createRoot(root).render(
  <QueryClientProvider client={client}>
    <main style={{ position: "fixed", top: "45%", left: 16, width: 280 }}>
      {controls.get(root.dataset.control ?? "")}
    </main>
  </QueryClientProvider>,
);
