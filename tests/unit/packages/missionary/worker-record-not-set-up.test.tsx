// @vitest-environment jsdom
import {
  cleanup,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useDonationMetrics } from "@asym/lib/hooks/use-donation-metrics";
import { useTasks } from "@asym/lib/hooks/use-tasks";

import { parseJsonResponse } from "../../../../packages/database/http/parse-json-response";
import {
  WORKER_RECORD_NOT_SET_UP,
  WORKER_RECORD_NOT_SET_UP_MESSAGE,
  isWorkerRecordNotSetUpError,
} from "../../../../packages/database/worker-record-state";
import { WorkerRecordNotSetUp } from "../../../../packages/missionary/components/worker-record-not-set-up";

vi.mock("../../../../packages/lib/hooks/use-auth", () => ({
  useAuth: () => ({ profile: { id: "missionary-test" } }),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

/**
 * AL-2678, WP5 rest part C: a workspace page meets the server's 409
 * WORKER_RECORD_NOT_SET_UP as one plain state, never an empty list. Each
 * reader keeps the answer's status and code, and the shared state shows the
 * one sentence. The pages themselves are proved in the browser.
 */
const NOT_SET_UP_BODY = {
  error: WORKER_RECORD_NOT_SET_UP_MESSAGE,
  code: WORKER_RECORD_NOT_SET_UP,
};
const answer = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("AL-2678 WP5 rest part C: the workspace's not-set-up answer on the pages' readers", () => {
  it("the portal's reader keeps the answer's code, so the home page can tell the state from a failure (red: only the status rides on the error)", async () => {
    const failure = await parseJsonResponse(answer(409, NOT_SET_UP_BODY)).catch(
      (error: unknown) => error,
    );
    expect(isWorkerRecordNotSetUpError(failure)).toBe(true);
    const other = await parseJsonResponse(
      answer(409, { error: "Conflict", code: "SOMETHING_ELSE" }),
    ).catch((error: unknown) => error);
    expect(isWorkerRecordNotSetUpError(other)).toBe(false);
  });

  it("the tasks hook says the workspace is not set up instead of offering no tasks (red: the hook has no such state)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(answer(409, NOT_SET_UP_BODY)),
    );
    const { result } = renderHook(() => useTasks());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.notSetUp).toBe(true);
    expect(result.current.tasks).toEqual([]);
  });

  it("the gift history hook keeps the answer's code, so the analytics page and the home tiles can show the state (red: only the status's words)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(answer(409, NOT_SET_UP_BODY)),
    );
    const { result } = renderHook(() => useDonationMetrics("missionary-test"));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(isWorkerRecordNotSetUpError(result.current.error)).toBe(true);
  });

  it("the shared state says the one sentence and offers no Try again", () => {
    render(<WorkerRecordNotSetUp />);
    expect(screen.getByRole("status").textContent).toBe(
      WORKER_RECORD_NOT_SET_UP_MESSAGE,
    );
    expect(screen.queryByRole("button")).toBeNull();
  });
});
