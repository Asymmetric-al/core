// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { MacroPreviewLine } from "../../../../../../../apps/admin/features/support-hub/components/macros/MacroPreviewLine";
import { MacroList } from "../../../../../../../apps/admin/features/support-hub/components/settings/macros/MacroList";

import { pendingSupportResponse, supportQueries } from "../support-fixture";
import { supportHubQueryKeys as keys } from "@asym/database/query-keys";

afterEach(cleanup);

function cannedResponseQueries() {
  const queries = supportQueries();
  queries.client.setQueryData(keys.agents, []);
  queries.client.setQueryData(keys.teams, []);
  queries.client.setQueryData(keys.labels, []);

  return queries;
}

const response = {
  id: "thanks",
  tenantId: "tenant-1",
  shortCode: "thanks",
  title: "Thank you",
  bodyText: "Thank you for reaching out.",
  bodyHtml: null,
  ownerAgentId: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

test("the macro list warms canned responses before opening a status-only macro", async () => {
  const { client, wrapper, fetchSupport } = cannedResponseQueries();
  client.setQueryData(keys.macros, [
    {
      id: "resolve",
      name: "Resolve",
      description: null,
      actions: [{ kind: "set_status", status: "resolved" }],
    },
  ]);
  fetchSupport.mockResolvedValueOnce(
    Response.json({ cannedResponses: [response] }),
  );
  render(<MacroList />, { wrapper });
  await waitFor(() =>
    expect(client.getQueryData(keys.cannedResponses)).toEqual([response]),
  );

  fireEvent.click(screen.getByRole("button", { name: "Edit Resolve" }));
  await screen.findByRole("combobox", { name: "Action 1 type" });
  expect(fetchSupport).toHaveBeenCalledExactlyOnceWith(
    "/api/admin/support/canned-responses",
    expect.anything(),
  );
});

test("a mixed automation preview refreshes only while a canned response is needed", async () => {
  const { client, wrapper, fetchSupport } = cannedResponseQueries();
  const pending = pendingSupportResponse();
  const refreshResult = pendingSupportResponse();
  fetchSupport
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(Response.json({ cannedResponses: [response] }))
    .mockReturnValueOnce(refreshResult.promise);

  const mixed = (
    <MacroPreviewLine
      context="automation"
      actions={[
        { kind: "snooze", hours: 1 },
        { kind: "send_canned_response", cannedResponseId: response.id },
      ]}
    />
  );

  const { rerender } = render(mixed, { wrapper });
  expect(screen.getByText("Snooze 1 hour")).toBeTruthy();
  expect(screen.getByText("Insert canned response")).toBeTruthy();
  pending.resolve(Response.json({ error: "Forbidden" }, { status: 403 }));
  await screen.findByText("Insert canned response: Response unavailable");
  expect(fetchSupport).toHaveBeenCalledExactlyOnceWith(
    "/api/admin/support/canned-responses",
    expect.anything(),
  );

  const refresh = () =>
    client.invalidateQueries({ queryKey: keys.cannedResponses });

  await act(refresh);
  await screen.findByText("Insert canned response: Thank you");
  expect(fetchSupport).toHaveBeenCalledTimes(2);

  rerender(
    <MacroPreviewLine
      context="automation"
      actions={[{ kind: "snooze", hours: 1 }]}
    />,
  );
  await act(refresh);
  expect(fetchSupport).toHaveBeenCalledTimes(2);

  rerender(mixed);
  expect(screen.getByText("Insert canned response: Thank you")).toBeTruthy();
  refreshResult.resolve(
    Response.json({
      cannedResponses: [{ ...response, title: "Thanks again" }],
    }),
  );
  await screen.findByText("Insert canned response: Thanks again");
  expect(fetchSupport).toHaveBeenCalledTimes(3);
});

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
