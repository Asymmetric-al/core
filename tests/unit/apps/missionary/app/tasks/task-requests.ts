import { getQueryClient } from "@asym/database/providers";
import { jsonObjectSchema } from "../../../../../../packages/database/types/json";
import { serveWorkspace } from "../../layout-shell";
import {
  isTaskCountsRead,
  isTaskViewRead,
  taskCountsAnswer,
  taskViewAnswer,
} from "../../task-server";
import { onTestFinished, vi } from "vitest";
import { z } from "zod";
import type { Task } from "@asym/lib/hooks/use-tasks";

export function jsonBody({ body }: RequestInit) {
  return jsonObjectSchema.parse(JSON.parse(z.string().parse(body)));
}

export type TaskAnswer = Response | readonly Task[];

export function serveTasks(
  read: (path: string) => TaskAnswer | Promise<TaskAnswer>,
  write?: (
    path: string,
    init: RequestInit,
  ) => Response | Promise<Response> | undefined,
) {
  let latest: Promise<TaskAnswer> | undefined;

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
  onTestFinished(() => getQueryClient().clear());

  const answerView = async (path: string) => {
    latest = Promise.resolve(read(path));
    const answer = await latest;

    return answer instanceof Response
      ? answer.clone()
      : taskViewAnswer(path, answer);
  };

  const answerCounts = async (path: string) => {
    const answer = await (latest ?? read(path));

    return answer instanceof Response
      ? answer.clone()
      : taskCountsAnswer(path, answer);
  };

  serveWorkspace("missionary-1", (path, init) => {
    if (isTaskViewRead(path, init.method)) {
      return answerView(path);
    }

    if (isTaskCountsRead(path, init.method)) {
      return answerCounts(path);
    }

    if (
      (init.method ?? "GET") === "GET" &&
      path === "/api/missionary/donors?limit=100&offset=0&view=task-picker"
    ) {
      return Response.json({ donors: [], hasMore: false, nextOffset: null });
    }

    return write?.(path, init);
  });
}

export function taskList(tasks: readonly Task[]): TaskAnswer {
  return tasks;
}
