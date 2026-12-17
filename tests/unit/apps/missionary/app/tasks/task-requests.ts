import { serveWorkspace } from "../../layout-shell";
import { vi } from "vitest";
import type { Task } from "@asym/lib/hooks/use-tasks";

export function serveTasks(
  read: () => Response | Promise<Response>,
  write?: (
    path: string,
    init: RequestInit,
  ) => Response | Promise<Response> | undefined,
) {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
  vi.stubGlobal("matchMedia", (media: string) => ({
    matches: false,
    media,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: () => false,
  }));
  serveWorkspace("missionary-1", (path, init) => {
    if (init.method === "GET" && path === "/api/missionary/tasks?") {
      return read();
    }

    if (
      (init.method ?? "GET") === "GET" &&
      path === "/api/missionary/donors?limit=100&offset=0"
    ) {
      return Response.json({ donors: [], hasMore: false, nextOffset: null });
    }

    return write?.(path, init);
  });
}

export function taskList(tasks: Task[]) {
  return Response.json({ tasks });
}
