// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { MacroPreviewLine } from "../../../../../../../apps/admin/features/support-hub/components/macros/MacroPreviewLine";

import { supportQueries } from "../support-fixture";
import { supportHubQueryKeys as keys } from "@asym/database/query-keys";

afterEach(cleanup);

test("describes action targets without exposing identifiers", () => {
  const { client, wrapper } = supportQueries();
  client.setQueryData(keys.agents, [
    {
      id: "agent",
      name: "Alex",
      email: "alex@example.test",
      avatarUrl: null,
      title: null,
    },
  ]);
  client.setQueryData(keys.teams, [
    {
      id: "team",
      name: "Care",
      slug: "care",
      initials: "C",
      description: null,
    },
  ]);
  client.setQueryData(keys.labels, [
    {
      id: "label",
      name: "Finance",
      slug: "finance",
      tenantId: "tenant-1",
      tone: "zinc",
      description: null,
    },
  ]);
  client.setQueryData(keys.cannedResponses, []);
  render(
    <MacroPreviewLine
      actions={[
        { kind: "set_status", status: "resolved" },
        { kind: "set_priority", priority: "urgent" },
        { kind: "assign_agent", agentId: "agent" },
        { kind: "assign_team", teamId: "team" },
        { kind: "add_label", labelId: "label" },
        { kind: "remove_label", labelId: "missing" },
        { kind: "snooze", hours: 4 },
      ]}
    />,
    { wrapper },
  );

  for (const text of [
    "Set status: Resolved",
    "Set priority: Urgent",
    "Assign agent: Alex",
    "Assign team: Care",
    "Add label: Finance",
    "Remove label: Label unavailable",
    "Snooze 4 hours",
  ]) {
    expect(screen.getByText(text)).toBeTruthy();
  }
});
