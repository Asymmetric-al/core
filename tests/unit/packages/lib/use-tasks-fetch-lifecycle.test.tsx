// @vitest-environment jsdom
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryProvider } from "@asym/database/providers";
import { useTasks } from "@asym/lib/hooks/use-tasks";
import { serveTaskApi } from "./task-api-server";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("task fetch result lifecycle", () => {
  it("clears loading and exposes a network rejection through the non-throwing result boundary", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    serveTaskApi().read = () => {
      throw new Error("network unavailable");
    };

    const { result } = renderHook(() => useTasks(), { wrapper: QueryProvider });
    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toContain("network unavailable");
    expect(result.current.tasks).toEqual([]);
  });

  it("clears loading for HTTP failures and preserves their readable error", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    serveTaskApi().read = () =>
      Response.json(
        { error: "No task access" },
        {
          status: 403,
          headers: { "content-type": "text/plain;charset=UTF-8" },
        },
      );

    const { result } = renderHook(() => useTasks(), { wrapper: QueryProvider });
    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBe("No task access");
  });
});
