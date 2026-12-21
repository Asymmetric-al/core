// @vitest-environment jsdom

import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { useLatestCallback } from "../../../../../apps/admin/app/(app)/_lib/use-latest-callback";

describe("useLatestCallback", () => {
  it("keeps one function across renders and calls the latest callback", () => {
    const first = vi.fn((value: string) => `first ${value}`);
    const second = vi.fn((value: string) => `second ${value}`);

    const { result, rerender } = renderHook(
      ({ callback }) => useLatestCallback(callback),
      { initialProps: { callback: first } },
    );

    const stable = result.current;
    rerender({ callback: second });

    expect(result.current).toBe(stable);
    expect(stable("row")).toBe("second row");
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith("row");
  });
});
