// @vitest-environment jsdom
import { supportHubQueryKeys } from "@asym/database/query-keys";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import {
  assert,
  afterEach,
  describe,
  expect,
  it,
  onTestFinished,
} from "vitest";
import { supportQueries } from "./features/support-hub/support-fixture";
import { AutomationRuleForm } from "../../../../apps/admin/features/support-hub/components/settings/automations/AutomationRuleForm";

import type { SupportAutomationRule } from "../../../../apps/admin/features/support-hub/types";

afterEach(cleanup);

const rule: SupportAutomationRule = {
  id: "rule",
  tenantId: "tenant",
  name: "Identity check",
  description: null,
  enabled: true,
  trigger: "conversation_created",
  conditions: [
    { kind: "subject_contains", value: "Alpha" },
    { kind: "subject_contains", value: "Beta" },
  ],
  actions: [
    { kind: "add_label", labelId: "First label" },
    { kind: "add_label", labelId: "Second label" },
  ],
  createdAt: "2026-01-01",
  updatedAt: "2026-01-01",
};

describe("editable automation row identity", () => {
  it.each([
    ["Beta", "Alpha"],
    ["Second label", "First label"],
  ])(
    "retains the existing %s control when the earlier row is removed",
    (retained, removed) => {
      const { client, wrapper, fetchSupport } = supportQueries();
      onTestFinished(() => expect(fetchSupport).not.toHaveBeenCalled());

      for (const key of [
        supportHubQueryKeys.inboxes,
        supportHubQueryKeys.agents,
        supportHubQueryKeys.teams,
        supportHubQueryKeys.macros,
      ]) {
        client.setQueryData(key, []);
      }

      client.setQueryData(supportHubQueryKeys.conversations, {
        conversations: [],
      });

      client.setQueryData(
        supportHubQueryKeys.labels,
        ["First label", "Second label"].map((name) => ({
          id: name,
          tenantId: rule.tenantId,
          name,
          slug: name.toLowerCase().replace(" ", "-"),
          description: null,
          tone: "blue",
        })),
      );

      const view = render(
        <AutomationRuleForm
          rule={rule}
          onSaved={() => {}}
          onCancel={() => {}}
        />,
        { wrapper },
      );

      const condition = retained === "Beta";

      const control = (value: string) =>
        condition
          ? view.getByDisplayValue(value)
          : view.getByText(value).closest("button");

      const input = control(retained);
      assert.isNotNull(input);
      const previous = control(removed);
      assert.isNotNull(previous);
      const row = previous.closest("li");
      assert.isNotNull(row);
      input.focus();
      fireEvent.click(
        within(row).getByRole("button", {
          name: condition ? /^Remove condition 1:/ : /^Remove action 1:/,
        }),
      );
      expect(previous.isConnected).toBe(false);
      expect(control(retained)).toBe(input);
      expect(document.activeElement).toBe(input);
    },
  );
});
