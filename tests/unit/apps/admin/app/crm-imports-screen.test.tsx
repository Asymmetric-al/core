/** @vitest-environment jsdom */

import { useImportBatch } from "@asym/database/hooks";
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ImportBatchPanel } from "../../../../../apps/admin/app/(app)/crm/imports/import-batch-panel";
import {
  importNotFound,
  pendingImportStart,
  startImportCheck,
} from "../../../../../apps/admin/app/(app)/crm/imports/import-model";

import type { Status } from "@asym/database/types";

const BATCH_ID = "11111111-1111-4111-8111-111111111111";
const ENTITY_ID = "33333333-3333-4333-8333-333333333333";
const SIGNED_URL = `https://project.supabase.co/storage/v1/object/upload/sign/core-imports/t/${BATCH_ID}/input.ndjson?token=abc`;

const SUMMARY = {
  counts: { worker: 1, fund: 1, donor: 2, gift: 3 },
  totals: { [`${ENTITY_ID}/usd`]: "15000" },
  created: 7,
  unchanged: 0,
};

function status(overrides: Partial<Status> = {}): Status {
  return {
    batch_id: BATCH_ID,
    state: "ready",
    phase: null,
    cursor: 7,
    digest: "a".repeat(64),
    expected: SUMMARY,
    actual: null,
    rejected: 0,
    errors: [],
    problem: null,
    reverse_until: null,
    ...overrides,
  };
}

function answer(body: unknown, code = 200) {
  return new Response(JSON.stringify(body), {
    status: code,
    headers: { "content-type": "application/json" },
  });
}

function Batch() {
  const batch = useImportBatch(BATCH_ID);

  return batch.data ? <ImportBatchPanel status={batch.data} /> : null;
}

function serve(read: () => Status, post: (method: string) => Response) {
  const calls: { method: string; body: unknown }[] = [];

  const fetchMock = vi.fn(async (_input: string, init?: RequestInit) => {
    if ((init?.method ?? "GET") === "GET") {
      calls.push({ method: "GET", body: null });

      return answer(read());
    }

    const body = JSON.parse(String(init?.body)) as { method: string };
    calls.push({ method: "POST", body });

    return post(body.method);
  });

  vi.stubGlobal("fetch", fetchMock);

  return calls;
}

beforeEach(() => {
  getQueryClient().clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  getQueryClient().clear();
});

describe("AL-2686 the import screen", () => {
  it("reads a refused batch, 403 as the route answers or 404, as not found", () => {
    expect(importNotFound(403)).toBe(true);
    expect(importNotFound(404)).toBe(true);
    expect(importNotFound(409)).toBe(false);
    expect(importNotFound(503)).toBe(false);
    expect(importNotFound(undefined)).toBe(false);
  });

  it("starts a check again without issuing or storing the stored file again", async () => {
    const issue = vi.fn(async () => ({
      batch_id: BATCH_ID,
      signedUrl: SIGNED_URL,
    }));

    const start = vi
      .fn()
      .mockRejectedValueOnce(new Error("Import unavailable."))
      .mockResolvedValueOnce(status({ state: "validating" }));

    const put = vi.fn(async () => undefined);
    const api = { issue_import_upload: issue, start_import_dry_run: start };
    const file = new File(['{"kind":"donor"}\n'], "history.ndjson");

    const first = pendingImportStart(null, "old-crm", file, () => "r1");
    await expect(
      startImportCheck(api, put, first, "old-crm", file),
    ).rejects.toThrow("Import unavailable.");

    const again = pendingImportStart(first, "old-crm", file, () => "r2");
    await expect(
      startImportCheck(api, put, again, "old-crm", file),
    ).resolves.toMatchObject({ state: "validating" });

    expect(issue).toHaveBeenCalledOnce();
    expect(put).toHaveBeenCalledOnce();
    expect(start.mock.calls).toEqual([
      [{ p_batch_id: BATCH_ID }],
      [{ p_batch_id: BATCH_ID }],
    ]);
  });

  it("shows a refused import and reads the batch again", async () => {
    const calls = serve(
      () => status(),
      () => answer({ error: "Import request refused." }, 409),
    );

    render(
      <QueryProvider>
        <Batch />
      </QueryProvider>,
    );

    fireEvent.change(await screen.findByLabelText("Reason for importing"), {
      target: { value: "Moving from the old system" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Import these records" }),
    );

    expect(await screen.findByText("Import request refused.")).toBeTruthy();
    await waitFor(() => {
      const post = calls.findIndex((call) => call.method === "POST");

      expect(post).toBeGreaterThanOrEqual(0);
      expect(calls.slice(post + 1).some((call) => call.method === "GET")).toBe(
        true,
      );
    });
  });

  it("stops a batch paused while importing, with a reason", async () => {
    const calls = serve(
      () =>
        status({
          state: "paused",
          phase: "apply",
          cursor: 3,
          problem: "gift_target_unavailable",
        }),
      () => answer(status({ state: "reversing", phase: "reverse", cursor: 0 })),
    );

    render(
      <QueryProvider>
        <Batch />
      </QueryProvider>,
    );

    expect(await screen.findByLabelText("Reason for resuming")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Reason for stopping"), {
      target: { value: "The fund was closed" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Stop this import" }));

    await waitFor(() => {
      expect(calls.filter((call) => call.method === "POST")).toEqual([
        {
          method: "POST",
          body: {
            method: "reverse_import",
            args: {
              p_batch_id: BATCH_ID,
              p_action: "stop",
              p_reason: "The fund was closed",
            },
          },
        },
      ]);
    });
  });

  it("refreshes a refused Stop and waits for a separate Reverse decision", async () => {
    let current = status({ state: "paused", phase: "apply", cursor: 0 });

    const calls = serve(
      () => current,
      () => {
        current = status({
          state: "committed",
          actual: SUMMARY,
          reverse_until: "2099-01-01T00:00:00Z",
        });

        return answer({ error: "Import request refused." }, 409);
      },
    );

    render(
      <QueryProvider>
        <Batch />
      </QueryProvider>,
    );

    fireEvent.change(await screen.findByLabelText("Reason for stopping"), {
      target: { value: "Stop before applying" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Stop this import" }));

    expect(await screen.findByLabelText("Reason for reversing")).toHaveProperty(
      "value",
      "",
    );
    expect(screen.queryByLabelText("Reason for stopping")).toBeNull();
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
  });

  it("offers no stop for a batch paused while checking", async () => {
    serve(
      () => status({ state: "paused", phase: "validate", cursor: 3 }),
      () => answer({}, 409),
    );

    render(
      <QueryProvider>
        <Batch />
      </QueryProvider>,
    );

    expect(await screen.findByLabelText("Reason for resuming")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Stop this import" })).toBe(
      null,
    );
  });

  it("says a stopped batch was stopped and offers nothing more", async () => {
    serve(
      () => status({ state: "stopped", actual: SUMMARY }),
      () => answer({}, 409),
    );

    render(
      <QueryProvider>
        <Batch />
      </QueryProvider>,
    );

    expect(await screen.findByText("Stopped")).toBeTruthy();
    expect(screen.getByText(/This import was stopped/)).toBeTruthy();
    expect(screen.queryAllByRole("button")).toEqual([]);
  });
});
