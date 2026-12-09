/** @vitest-environment jsdom */

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TaskDialog } from "../../../../packages/missionary/components/task-dialog";
import {
  createInitialTaskFormValues,
  toMissionaryTaskPayload,
} from "../../../../packages/missionary/components/task-form-model";

vi.mock("@asym/lib/hooks", () => ({ useAuth: () => ({ profile: null }) }));

afterEach(cleanup);

describe("Audit 3 M4: TaskDialog omits unpersisted reminder date and internal notes controls", () => {
  it("does not render Reminder date or Internal notes fields in TaskDialog", () => {
    render(<TaskDialog open onOpenChange={vi.fn()} />);

    expect(screen.getByRole("textbox", { name: /Title/ })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Description" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Due date/ })).toBeTruthy();

    expect(screen.queryByRole("button", { name: /Reminder date/ })).toBeNull();
    expect(screen.queryByText(/Reminder date/i)).toBeNull();
    expect(
      screen.queryByRole("textbox", { name: /Internal notes/i }),
    ).toBeNull();
    expect(screen.queryByText(/Internal notes/i)).toBeNull();
  });

  it("omits reminder_date and notes from task form defaults and payload", () => {
    const initial = createInitialTaskFormValues({});
    expect(Object.hasOwn(initial, "reminder_date")).toBe(false);
    expect(Object.hasOwn(initial, "notes")).toBe(false);

    const payload = toMissionaryTaskPayload({
      missionaryId: "missionary-1",
      values: initial,
    });
    expect(Object.hasOwn(payload, "reminder_date")).toBe(false);
    expect(Object.hasOwn(payload, "notes")).toBe(false);
  });
});
