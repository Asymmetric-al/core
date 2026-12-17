// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TaskDialog } from "../../../../packages/missionary/components/task-dialog";
import {
  createInitialTaskFormValues,
  toMissionaryTaskPayload,
} from "../../../../packages/missionary/components/task-form-model";

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      if (input !== "/api/auth/session?profile=1") {
        throw new Error("Unexpected task dialog request");
      }

      return Response.json({ user: null, profile: null }, { status: 401 });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Audit 3 M4: TaskDialog omits unpersisted reminder date and internal notes controls", () => {
  it("does not render Reminder date or Internal notes fields in TaskDialog", () => {
    render(<TaskDialog open onOpenChange={vi.fn<() => void>()} />);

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

    const payload = toMissionaryTaskPayload({ values: initial });
    expect(Object.hasOwn(payload, "reminder_date")).toBe(false);
    expect(Object.hasOwn(payload, "notes")).toBe(false);
  });
});
