import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import {
  AUTOMATION_TRIGGER_LABELS,
  AUTOMATION_CONDITION_LABELS,
  AUTOMATION_ACTION_LABELS,
  MACRO_ACTION_LABELS,
  INBOX_VIEW_LABELS,
  INBOX_LAYOUT_LABELS,
  SAVED_VIEW_SCOPE_LABELS,
} from "../../../../../../../apps/admin/features/support-hub/lib/status-labels";

test("uses one typed sentence-case settings vocabulary", () => {
  expect(AUTOMATION_TRIGGER_LABELS.past_due_reached).toBe("Past-due reached");
  expect(AUTOMATION_CONDITION_LABELS.assignee_is_present).toBe(
    "Assignee is present",
  );
  expect(AUTOMATION_ACTION_LABELS.mark_escalated).toBe("Mark escalated");
  expect(MACRO_ACTION_LABELS.send_canned_response).toBe(
    "Insert canned response",
  );
  expect(INBOX_VIEW_LABELS.mine).toBe("Mine");
  expect(INBOX_LAYOUT_LABELS.table).toBe("Table");
  expect(SAVED_VIEW_SCOPE_LABELS.personal).toBe("Personal");
});

test("reuses view and layout label maps at both switchers", () => {
  const switchers: [string, string][] = [
    ["components/tabs/ViewTabs.tsx", "INBOX_VIEW_LABELS"],
    ["components/toolbar/LayoutToggle.tsx", "INBOX_LAYOUT_LABELS"],
  ];

  for (const [file, map] of switchers) {
    expect(
      readFileSync(
        path.resolve("apps/admin/features/support-hub", file),
        "utf-8",
      ),
    ).toContain(map);
  }
});
