// @vitest-environment jsdom
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useTasks } from "@asym/lib/hooks/use-tasks";

function stubTaskRequests(
  tasks: (input: string, init?: RequestInit) => Promise<Response>,
) {
  vi.stubGlobal("fetch", (input: string, init?: RequestInit) => {
    if (input === "/api/auth/session?profile=1") {
      return Promise.resolve(
        Response.json({
          user: { id: "user-test", email: null },
          profile: {
            id: "missionary-test",
            user_id: "user-test",
            email: null,
            first_name: null,
            last_name: null,
            display_name: null,
            avatar_url: null,
          },
        }),
      );
    }

    return tasks(input, init);
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("task fetch result lifecycle", () => {
  it("clears loading and exposes a network rejection through the non-throwing result boundary", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    stubTaskRequests(
      vi.fn().mockRejectedValue(new Error("network unavailable")),
    );
    const { result } = renderHook(() => useTasks());
    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toContain("network unavailable");
    expect(result.current.tasks).toEqual([]);
  });

  it("clears loading for HTTP failures and preserves their readable error", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    stubTaskRequests(
      vi.fn().mockResolvedValue(
        Response.json(
          { error: "No task access" },
          {
            status: 403,
            headers: { "content-type": "text/plain;charset=UTF-8" },
          },
        ),
      ),
    );
    const { result } = renderHook(() => useTasks());
    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBe("No task access");
  });
});
