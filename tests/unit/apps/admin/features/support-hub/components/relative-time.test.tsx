// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import { Activity } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { RelativeTime } from "../../../../../../../apps/admin/features/support-hub/components/RelativeTime";
import { SupportNowProvider } from "../../../../../../../apps/admin/features/support-hub/lib/now";

const OPENED = new Date("2026-12-10T15:00:00.000Z");
const SECOND = 1000;
const MINUTE = 60 * SECOND;

const after = (ms: number) => new Date(OPENED.getTime() + ms);

function page(at: Date, mode: "visible" | "hidden" = "visible") {
  return (
    <Activity mode={mode}>
      <SupportNowProvider>
        <RelativeTime value={at.toISOString()} />
      </SupportNowProvider>
    </Activity>
  );
}

beforeEach(() => {
  vi.useFakeTimers({ now: OPENED });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

test("is right at once when staff come back to a page that waited in the background", () => {
  const recorded = after(3 * MINUTE);
  const { container, rerender } = render(page(recorded));

  rerender(page(recorded, "hidden"));
  vi.setSystemTime(after(3 * MINUTE + 2 * SECOND));
  rerender(page(recorded));
  expect(container.textContent).toBe("just now");
});

test.each([
  [45 * SECOND, "just now"],
  [-45 * SECOND, "1m ago"],
  [3 * 60 * MINUTE, "in 3h"],
])("knows that its own time is up to a minute old (%i ms: %s)", (ms, label) => {
  const { container } = render(page(after(ms)));
  expect(container.textContent).toBe(label);
});
