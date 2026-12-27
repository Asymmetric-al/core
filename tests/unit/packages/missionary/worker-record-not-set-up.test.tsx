// @vitest-environment jsdom
import {
  cleanup,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { assert, afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { useDonationMetrics } from "@asym/lib/hooks/use-donation-metrics";
import { QueryProvider } from "@asym/database/providers";
import { useTasks } from "@asym/lib/hooks/use-tasks";
import { isTaskCountsRead } from "../../apps/missionary/task-server";

import { parseJsonResponse } from "../../../../packages/database/http/parse-json-response";
import { jsonValueSchema } from "../../../../packages/database/types/json";
import {
  WORKER_RECORD_NOT_SET_UP,
  WORKER_RECORD_NOT_SET_UP_MESSAGE,
  isWorkerRecordNotSetUpError,
} from "../../../../packages/database/worker-record-state";
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import {
  WorkerRecordNotSetUp,
  WorkerRecordStatus,
} from "../../../../packages/missionary/components/worker-record-not-set-up";
import { metricsPath } from "../../../fixtures/missionary-metrics";

const NOT_SET_UP_BODY = {
  error: WORKER_RECORD_NOT_SET_UP_MESSAGE,
  code: WORKER_RECORD_NOT_SET_UP,
};

const answer = (status: number, body: unknown) =>
  Response.json(body, {
    status,
    headers: { "Content-Type": "application/json" },
  });

const failures: unknown[] = [];

function workspaceRequests(path: string, alsoTasks = false) {
  const sent = vi.fn(async (input: string, init?: RequestInit) => {
    try {
      if (
        input === "/api/auth/session?profile=1" &&
        init?.method === "GET" &&
        alsoTasks
      ) {
        return Response.json({
          user: { id: "user-1", email: null },
          profile: {
            id: "missionary-test",
            user_id: "user-1",
            email: null,
            first_name: null,
            last_name: null,
            display_name: null,
            avatar_url: null,
          },
        });
      }

      const isCounts = alsoTasks && isTaskCountsRead(input, init?.method);

      expect(isCounts || input === path, `Asked for ${path}`).toBe(true);
      expect(init?.method ?? "GET").toBe("GET");

      return answer(409, NOT_SET_UP_BODY);
    } catch (error) {
      failures.push(error);
      throw error;
    }
  });

  vi.stubGlobal("fetch", sent);

  return sent;
}

afterEach(() => {
  cleanup();
  getQueryClient().clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  assert.deepEqual(failures.splice(0), []);
});

describe("AL-2678 WP5 rest part C: the workspace's not-set-up answer on the pages' readers", () => {
  it("the portal's reader keeps the answer's code, so the home page can tell the state from a failure (red: only the status rides on the error)", async () => {
    const failure = await parseJsonResponse(
      answer(409, NOT_SET_UP_BODY),
      jsonValueSchema,
    ).catch((error: unknown) => error);

    expect(isWorkerRecordNotSetUpError(failure)).toBe(true);

    const other = await parseJsonResponse(
      answer(409, { error: "Conflict", code: "SOMETHING_ELSE" }),
      jsonValueSchema,
    ).catch((error: unknown) => error);

    expect(isWorkerRecordNotSetUpError(other)).toBe(false);
  });

  it("the tasks hook says the workspace is not set up instead of offering no tasks (red: the hook has no such state)", async () => {
    vi.spyOn(console, "error").mockReturnValue(undefined);

    const sent = workspaceRequests(
      "/api/missionary/tasks?view=board&limit=25",
      true,
    );

    const { result } = renderHook(() => useTasks(), { wrapper: QueryProvider });
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.notSetUp).toBe(true);
    expect(result.current.tasks).toEqual([]);
  });

  it("the gift history hook keeps the answer's code, so the analytics page and the home tiles can show the state (red: only the status's words)", async () => {
    const sent = workspaceRequests(metricsPath("missionary-test"));

    const { result } = renderHook(() => useDonationMetrics("missionary-test"));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(sent).toHaveBeenCalledOnce();
    expect(isWorkerRecordNotSetUpError(result.current.error)).toBe(true);
  });

  it("the shared state says the one sentence and offers no Try again; the page's live region announces it, so the card is no second status (D-18, fix round C5)", () => {
    render(<WorkerRecordNotSetUp />);
    expect(screen.getByTestId("worker-record-not-set-up").textContent).toBe(
      WORKER_RECORD_NOT_SET_UP_MESSAGE,
    );
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("fix round C5: the notice takes focus when it replaces the control the person was on (red: focus stays on the removed control, so on the page's body)", () => {
    render(<WorkerRecordNotSetUp focusOnMount />);
    expect(document.activeElement).toBe(
      screen.getByTestId("worker-record-not-set-up"),
    );
  });

  it("fix round C5: the page's live region is empty until the answer, then says the sentence (red: there is no such region)", () => {
    const view = render(<WorkerRecordStatus notSetUp={false} />);
    const region = screen.getByTestId("worker-record-status");
    expect(region.getAttribute("role")).toBe("status");
    expect(region.textContent).toBe("");
    view.rerender(<WorkerRecordStatus notSetUp />);
    expect(screen.getByTestId("worker-record-status")).toBe(region);
    expect(region.textContent).toBe(WORKER_RECORD_NOT_SET_UP_MESSAGE);
    view.rerender(<WorkerRecordStatus notSetUp quiet />);
    expect(region.textContent).toBe("");
  });

  it("fix round C5: the pages' query client never retries the not-set-up answer, and still retries a failure (red: three retries, about seven seconds, before the notice)", () => {
    const retry = z
      .function({
        input: [z.number(), z.instanceof(Error)],
        output: z.boolean(),
      })
      .parse(getQueryClient().getDefaultOptions().queries?.retry);

    expect(
      retry(
        0,
        Object.assign(new Error("not set up"), {
          status: 409,
          code: WORKER_RECORD_NOT_SET_UP,
        }),
      ),
    ).toBe(false);
    expect(retry(0, Object.assign(new Error("down"), { status: 500 }))).toBe(
      true,
    );
  });
});
