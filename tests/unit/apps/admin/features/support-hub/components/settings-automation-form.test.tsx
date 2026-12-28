// @vitest-environment jsdom

import { toast } from "sonner";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, assert, describe, expect, it, vi } from "vitest";

import { AutomationRuleForm } from "../../../../../../../apps/admin/features/support-hub/components/settings/automations/AutomationRuleForm";

import type { SupportAutomationRule } from "../../../../../../../apps/admin/features/support-hub/types";

import { supportConversation } from "../support-conversation";
import { supportQueries, supportWriteBody } from "../support-fixture";
import { supportHubQueryKeys as keys } from "@asym/database/query-keys";

import type { ReactElement } from "react";

let beforeRule: number;

const inbox = {
  id: "inbox-1",
  name: "Donor Care",
  tenantId: "tenant-1",
  channel: "email",
  inboundAddress: "care@example.test",
  fromAddress: "care@example.test",
  fromName: "Care",
  replyToAddress: null,
  description: null,
  isDefault: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

function renderRule(element: ReactElement) {
  beforeRule = toast.getHistory().length;
  const { client, wrapper, fetchSupport } = supportQueries();
  client.setQueryData(keys.inboxes, [inbox]);
  client.setQueryData(keys.labels, []);
  client.setQueryData(keys.agents, []);
  client.setQueryData(keys.teams, []);
  client.setQueryData(keys.macros, []);
  client.setQueryData(keys.conversations, { conversations: [] });
  render(element, { wrapper });

  return fetchSupport;
}

const rule: SupportAutomationRule = {
  id: "rule-1",
  tenantId: "tenant-1",
  name: "Receipt routing",
  description: null,
  enabled: true,
  trigger: "conversation_created",
  conditions: [
    { kind: "inbox_is", inboxId: "inbox-1" },
    { kind: "subject_contains", value: "" },
  ],
  actions: [{ kind: "add_label", labelId: "" }, { kind: "mark_escalated" }],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

function describedText(element: HTMLElement): string {
  return (element.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .filter(Boolean)
    .map((id) => document.querySelector(`[id="${id}"]`)?.textContent ?? "")
    .join(" ");
}

afterEach(cleanup);

describe("Inbox rule editor", () => {
  it("previews new label actions without reading canned responses", async () => {
    const { wrapper, fetchSupport } = supportQueries();

    const label = {
      id: "label-1",
      name: "Finance",
      slug: "finance",
      tenantId: "tenant-1",
      tone: "zinc",
      description: null,
    };

    const answers = new Map<string, unknown>([
      [
        "/api/admin/support/conversations",
        { conversations: [supportConversation] },
      ],
      ["/api/admin/support/labels", { labels: [label] }],
      ["/api/admin/support/agents", { agents: [] }],
      ["/api/admin/support/teams", { teams: [] }],
      ["/api/admin/support/macros", { macros: [] }],
      ["/api/admin/support/canned-responses", { cannedResponses: [] }],
    ]);

    fetchSupport.mockImplementation(async (path) =>
      Response.json(answers.get(path)),
    );

    render(
      <AutomationRuleForm
        rule={null}
        onSaved={vi.fn<() => void>()}
        onCancel={vi.fn<() => void>()}
      />,
      { wrapper },
    );
    await screen.findByText("Rule matches");
    expect(screen.queryByText("Planned actions")).toBeNull();
    const add = screen.getByRole("button", { name: "Add action" });
    fireEvent.click(add);
    await screen.findByText("Add label: Label unavailable");
    const firstReads = fetchSupport.mock.calls.map(([path]) => path);

    fireEvent.click(screen.getByRole("combobox", { name: "Action 1 label" }));
    fireEvent.click(await screen.findByRole("option", { name: "Finance" }));
    expect(screen.getByText("Add label: Finance")).toBeTruthy();
    fireEvent.click(add);
    expect(screen.getByText("Add label: Label unavailable")).toBeTruthy();
    expect(fetchSupport).toHaveBeenCalledTimes(firstReads.length);
    expect(firstReads).not.toContain("/api/admin/support/canned-responses");
  });

  it("summarizes incomplete rows inline and focuses the first remaining issue before sending", async () => {
    const fetchSupport = renderRule(
      <AutomationRuleForm
        rule={rule}
        onSaved={vi.fn<() => void>()}
        onCancel={vi.fn<() => void>()}
      />,
    );

    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), {
      target: { value: "Receipt routing v2" },
    });
    // No inline errors until staff try to save.
    expect(screen.queryByText("Enter a word or phrase.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    const phrase = screen.getByRole("textbox", {
      name: "Condition 2 word or phrase",
    });

    expect(phrase.getAttribute("aria-invalid")).toBe("true");
    expect(describedText(phrase)).toContain("Enter a word or phrase.");
    const label = screen.getByRole("combobox", { name: "Action 1 label" });
    expect(describedText(label)).toContain("Pick a label.");
    expect(
      screen.getByText("Finish condition 2 and action 1 before saving."),
    ).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(phrase));
    fireEvent.change(phrase, { target: { value: "Receipt" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(document.activeElement).toBe(label));
    expect(toast.getHistory()).toHaveLength(beforeRule);
    expect(fetchSupport).not.toHaveBeenCalled();
  });

  it("shows a saved untimed snooze, offers no new one and asks for the hours", async () => {
    const fetchSupport = renderRule(
      <AutomationRuleForm
        rule={{
          ...rule,
          conditions: [],
          actions: [{ kind: "set_status", status: "snoozed" }],
        }}
        onSaved={vi.fn<() => void>()}
        onCancel={vi.fn<() => void>()}
      />,
    );

    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), {
      target: { value: "Receipt routing v2" },
    });
    const status = screen.getByRole("combobox", { name: "Action 1 status" });
    expect(status.textContent).toContain("Snoozed");
    fireEvent.click(status);
    await screen.findByRole("option", { name: "Pending" });
    expect(screen.queryByRole("option", { name: "Snoozed" })).toBeNull();
    fireEvent.keyDown(status, { key: "Escape" });
    fireEvent.click(
      screen.getByRole("button", { name: "Save changes", hidden: true }),
    );
    expect(status.getAttribute("aria-invalid")).toBe("true");
    expect(describedText(status)).toContain(
      "Choose Snooze and enter the number of hours.",
    );
    await waitFor(() => expect(document.activeElement).toBe(status));
    expect(toast.getHistory()).toHaveLength(beforeRule);
    expect(fetchSupport).not.toHaveBeenCalled();
  });

  it("focuses the missing name then Add action with its inline error, without a toast", async () => {
    const fetchSupport = renderRule(
      <AutomationRuleForm
        rule={null}
        onSaved={vi.fn<() => void>()}
        onCancel={vi.fn<() => void>()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Create rule" }));
    const name = screen.getByRole("textbox", { name: "Name" });
    expect(name.getAttribute("aria-invalid")).toBe("true");
    expect(describedText(name)).toContain("Give the rule a name.");
    const add = screen.getByRole("button", { name: "Add action" });
    expect(describedText(add)).toContain("Add at least one action.");
    await waitFor(() => expect(document.activeElement).toBe(name));
    fireEvent.change(name, { target: { value: "Receipt" } });
    fireEvent.click(screen.getByRole("button", { name: "Create rule" }));
    await waitFor(() => expect(document.activeElement).toBe(add));
    expect(toast.getHistory()).toHaveLength(beforeRule);
    fireEvent.click(add);
    expect(describedText(add)).not.toContain("Add at least one action.");
    expect(fetchSupport).not.toHaveBeenCalled();
  });

  it("gives every row control a unique, readable name", () => {
    renderRule(
      <AutomationRuleForm
        rule={{
          ...rule,
          conditions: [
            { kind: "is_overdue", value: true },
            { kind: "from_domain_equals", domain: "" },
          ],
          actions: [
            { kind: "set_status", status: "pending" },
            { kind: "snooze", hours: 4 },
          ],
        }}
        onSaved={vi.fn<() => void>()}
        onCancel={vi.fn<() => void>()}
      />,
    );
    expect(screen.getByRole("switch", { name: "Enabled" })).toBeTruthy();
    expect(
      screen.getByRole("switch", { name: "Condition 1: Is overdue" }),
    ).toBeTruthy();
    expect(screen.getByText("Yes")).toBeTruthy();
    expect(screen.queryByText("true")).toBeNull();
    expect(
      screen.getByRole("combobox", { name: "Condition 2 type" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("textbox", { name: "Condition 2 domain" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Remove condition 2: From domain equals",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("combobox", { name: "Action 1 type" }),
    ).toBeTruthy();
    const status = screen.getByRole("combobox", { name: "Action 1 status" });
    expect(status.textContent).toContain("Pending");
    expect(status.textContent).not.toContain("pending");
    expect(
      screen.getByRole("spinbutton", { name: "Action 2 hours to snooze" }),
    ).toBeTruthy();
    expect(screen.getByText("hours")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Remove action 2: Snooze" }),
    ).toBeTruthy();
  });

  it("moves focus to a neighbouring row, or the Add button, as rows are removed", () => {
    renderRule(
      <AutomationRuleForm
        rule={rule}
        onSaved={vi.fn<() => void>()}
        onCancel={vi.fn<() => void>()}
      />,
    );

    const remove = (name: RegExp) => {
      const button = screen.getByRole("button", { name });
      button.focus();
      fireEvent.click(button);
    };

    const nextCondition = screen.getByRole("combobox", {
      name: "Condition 2 type",
    });

    remove(/^Remove condition 1:/);
    expect(document.activeElement).toBe(nextCondition);
    remove(/^Remove condition 1:/);
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Add condition" }),
    );

    const previousAction = screen.getByRole("combobox", {
      name: "Action 1 type",
    });

    remove(/^Remove action 2:/);
    expect(document.activeElement).toBe(previousAction);
    remove(/^Remove action 1:/);
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Add action" }),
    );
  });

  it("saves once every row is complete", async () => {
    const onSaved = vi.fn<() => void>();

    const fetchSupport = renderRule(
      <AutomationRuleForm
        rule={{
          ...rule,
          conditions: [{ kind: "subject_contains", value: "receipt" }],
          actions: [{ kind: "mark_escalated" }],
        }}
        onSaved={onSaved}
        onCancel={vi.fn<() => void>()}
      />,
    );

    fetchSupport.mockImplementation(async (path, init) => {
      if (path === "/api/admin/support/automation-rules/rule-1") {
        return Response.json({
          automationRule: { ...rule, ...supportWriteBody(init) },
        });
      }

      if (path === "/api/admin/support/inboxes") {
        return Response.json({ inboxes: [inbox] });
      }

      for (const collection of [
        "labels",
        "teams",
        "agents",
        "macros",
        "conversations",
      ]) {
        if (path === `/api/admin/support/${collection}`) {
          return Response.json({ [collection]: [] });
        }
      }

      throw new Error(`Unexpected automation request: ${path}`);
    });
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), {
      target: { value: "Receipt routing v2" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
    expect(toast.getHistory().slice(beforeRule)).not.toContainEqual(
      expect.objectContaining({ type: "error" }),
    );

    const writes = fetchSupport.mock.calls.filter(
      ([, init]) => init.method === "PATCH",
    );

    expect(writes).toHaveLength(1);
    const write = writes[0];
    assert.isDefined(write);
    expect(write[0]).toBe("/api/admin/support/automation-rules/rule-1");
    expect(supportWriteBody(write[1])).toMatchObject({
      id: "rule-1",
      name: "Receipt routing v2",
    });
  });
});
