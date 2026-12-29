import { getQueryClient } from "@asym/database/providers";
import { onTestFinished, vi } from "vitest";
import {
  isTaskCountsRead,
  isTaskViewRead,
  taskCountsAnswer,
  taskViewAnswer,
} from "../../apps/missionary/task-server";
import { jsonBody } from "../../apps/missionary/app/tasks/task-requests";
import type { Task } from "@asym/lib/hooks/use-tasks";

type Held = {
  path: string;
  signal: AbortSignal | null | undefined;
  answer: (response?: Response) => void;
  fail: (error: Error) => void;
};

type Write = { method: string; path: string; body: unknown };

export const WORKER_REFUSED = () =>
  Response.json(
    {
      error:
        "Your sign-in isn’t connected to a worker record in this organization yet.",
      code: "WORKER_RECORD_NOT_SET_UP",
    },
    { status: 409 },
  );

export function makeTask(fields: Partial<Task> & { id: string }): Task {
  return {
    title: `Task ${fields.id}`,
    task_type: "call",
    status: "not_started",
    priority: "none",
    sort_key: 100,
    row_version: 1,
    is_auto_generated: false,
    created_at: "2026-10-22T00:00:00.000Z",
    updated_at: "2026-10-22T00:00:00.000Z",
    ...fields,
  };
}

function held(
  path: string,
  init: RequestInit,
  usual: () => Response,
  queue: Held[],
) {
  return new Promise<Response>((resolve, reject) => {
    queue.push({
      path,
      signal: init.signal,
      answer: (response) => resolve(response ?? usual()),
      fail: reject,
    });
  });
}

export function serveTaskApi(tasks: readonly Task[] = []) {
  const server = {
    tasks,
    reads: new Array<string>(),
    counts: new Array<string>(),
    writes: new Array<Write>(),
    keys: new Array<string | null>(),
    heldReads: new Array<Held>(),
    heldCounts: new Array<Held>(),
    heldWrites: new Array<Held>(),
    holdReads: false,
    holdCounts: false,
    holdWrites: false,
    read: undefined as ((path: string) => Response) | undefined,
    write: (_write: Write): Response => Response.json({ ok: true }),
  };

  const unexpected: string[] = [];

  vi.stubGlobal("fetch", async (path: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";

    if (path === "/api/auth/session?profile=1") {
      return Response.json({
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
      });
    }

    if (isTaskCountsRead(path, method)) {
      server.counts.push(path);

      const usual = () =>
        server.read?.(path) ?? taskCountsAnswer(path, server.tasks);

      return server.holdCounts
        ? await held(path, init, usual, server.heldCounts)
        : usual();
    }

    if (isTaskViewRead(path, method)) {
      server.reads.push(path);

      const usual = () =>
        server.read?.(path) ?? taskViewAnswer(path, server.tasks);

      return server.holdReads
        ? await held(path, init, usual, server.heldReads)
        : usual();
    }

    if (
      (method === "PATCH" || method === "DELETE") &&
      path.startsWith("/api/missionary/tasks/")
    ) {
      const write = {
        method,
        path,
        body: jsonBody(init),
      };

      server.writes.push(write);
      server.keys.push(new Headers(init.headers).get("idempotency-key"));

      return server.holdWrites
        ? await held(path, init, () => server.write(write), server.heldWrites)
        : server.write(write);
    }

    unexpected.push(`${method} ${path}`);
    throw new Error(`Unexpected request ${method} ${path}`);
  });

  onTestFinished(() => {
    getQueryClient().clear();
    vi.unstubAllGlobals();

    if (unexpected.length > 0) {
      throw new Error(`Unexpected requests: ${unexpected.join(", ")}`);
    }
  });

  return server;
}
