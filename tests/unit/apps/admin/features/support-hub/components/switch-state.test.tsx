// @vitest-environment jsdom

import { supportHubQueryKeys as keys } from "@asym/database/query-keys";
import {
  cleanup,
  fireEvent,
  isInaccessible,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { ReportFilters } from "../../../../../../../apps/admin/features/support-hub/components/reports/ReportFilters";
import { AutomationRuleForm } from "../../../../../../../apps/admin/features/support-hub/components/settings/automations/AutomationRuleForm";
import { BusinessHoursForm } from "../../../../../../../apps/admin/features/support-hub/components/settings/business-hours/BusinessHoursForm";
import { InboxSettingsForm } from "../../../../../../../apps/admin/features/support-hub/components/settings/inbox/InboxSettingsForm";
import { SignatureForm } from "../../../../../../../apps/admin/features/support-hub/components/settings/signatures/SignatureForm";
import { SlaPolicyForm } from "../../../../../../../apps/admin/features/support-hub/components/settings/sla/SlaPolicyForm";
import { NuqsTestingAdapter } from "../../../../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";
import { SUPPORT_INBOX_SETTINGS_FIXTURE } from "../../../../../../../packages/api/src/admin/support-hub/adapter/fixtures";
import { supportQueries } from "../support-fixture";

afterEach(cleanup);

function getSwitchWithVisualCue(
  name: string,
  checked: boolean,
  description?: RegExp,
) {
  const control = screen.getByRole("switch", { name, checked, description });
  expect(isInaccessible(screen.getByText(checked ? "On" : "Off"))).toBe(true);

  return control;
}

test.each([
  ["Donor panel", InboxSettingsForm, true, /CRM record/],
  ["Default signature", SignatureForm, false, /for its owner/],
  ["Default SLA policy", SlaPolicyForm, false, /does not attach/],
  ["Enabled", AutomationRuleForm, true, /once rules start running/],
  [
    "Default business hours",
    BusinessHoursForm,
    false,
    /reports business-hours filter/,
  ],
] as const)(
  "%s exposes its state once and keeps the visual cue in sync",
  (name, Form, checked, description) => {
    const { client, wrapper } = supportQueries();
    client.setQueryData(keys.inboxSettings, SUPPORT_INBOX_SETTINGS_FIXTURE);
    client.setQueryData(keys.inboxes, []);
    client.setQueryData(keys.signatures, []);
    client.setQueryData(keys.slaPolicies, []);
    client.setQueryData(keys.businessHours, []);
    client.setQueryData(keys.agents, []);
    client.setQueryData(keys.conversations, []);
    render(
      <Form onSaved={vi.fn<() => void>()} onCancel={vi.fn<() => void>()} />,
      { wrapper },
    );

    const control = getSwitchWithVisualCue(name, checked, description);
    fireEvent.click(control);
    expect(getSwitchWithVisualCue(name, !checked, description)).toBe(control);
  },
);

test("the business hours filter exposes its state once and keeps the visual cue in sync", () => {
  render(
    <NuqsTestingAdapter>
      <ReportFilters hideScope />
    </NuqsTestingAdapter>,
  );

  const control = getSwitchWithVisualCue("Business hours only", false);
  fireEvent.click(control);
  expect(getSwitchWithVisualCue("Business hours only", true)).toBe(control);
});
