// @vitest-environment jsdom

import { importBatchQueryKey, useImportBatch } from "@asym/database/hooks";
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  ActiveImportNotice,
  ImportBatchPanel,
} from "../../../../../apps/admin/app/(app)/crm/imports/import-batch-panel";
import {
  importNotFound,
  pendingImportStart,
  startImportCheck,
} from "../../../../../apps/admin/app/(app)/crm/imports/import-model";

import { BatchView } from "../../../../../apps/admin/app/(app)/crm/imports/page-client";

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
    discard_at: null,
    discarded: false,
    purge_problem: null,
    ...overrides,
  };
}

function answer(body: unknown, code = 200) {
  return Response.json(body, {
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

    const body: unknown = JSON.parse(z.string().parse(init?.body));
    calls.push({ method: "POST", body });

    return post(z.object({ method: z.string() }).parse(body).method);
  });

  vi.stubGlobal("fetch", fetchMock);

  return calls;
}

beforeEach(() => {
  getQueryClient().clear();

  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
  }));

  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  getQueryClient().clear();
});

describe("AL-2686 the import screen", () => {
  it("shows every minor unit when the dry run exceeds the safe integer range", () => {
    render(
      <QueryProvider>
        <ImportBatchPanel
          status={status({
            expected: {
              ...SUMMARY,
              totals: {
                [`${ENTITY_ID}/usd`]: "9223999999999990776",
                "44444444-4444-4444-8444-444444444444/jpy": "9007199254740993",
                "55555555-5555-4555-8555-555555555555/kwd": "7",
              },
            },
          })}
        />
      </QueryProvider>,
    );

    expect(screen.getByText("$92,239,999,999,999,907.76")).toBeTruthy();
    expect(screen.getByText("¥9,007,199,254,740,993")).toBeTruthy();
    expect(screen.getByText("KWD 0.007")).toBeTruthy();
  });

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

    const api = {
      issue_import_upload: issue,
      start_import_dry_run: start,
      read_import_batch: vi.fn(async () => status({ state: "uploading" })),
    };

    const file = new File(['{"kind":"donor"}\n'], "history.ndjson");

    const first = pendingImportStart(null, "old-crm", file, () => "r1");
    await expect(startImportCheck(api, put, first)).rejects.toThrow(
      "Import unavailable.",
    );

    const again = pendingImportStart(first, "old-crm", file, () => "r2");
    await expect(startImportCheck(api, put, again)).resolves.toMatchObject({
      state: "validating",
    });

    expect(issue).toHaveBeenCalledOnce();
    expect(put).toHaveBeenCalledOnce();
    expect(start.mock.calls).toEqual([
      [{ p_batch_id: BATCH_ID }],
      [{ p_batch_id: BATCH_ID }],
    ]);
  });

  it("checks the newly selected file even when its metadata matches an earlier upload", async () => {
    const select = (donor: string) =>
      new File([JSON.stringify({ donor })], "history.ndjson", {
        lastModified: 20,
      });

    const original = select("A");
    const correction = select("B");
    const pending = pendingImportStart(null, "crm", original, () => "r1");
    pending.batchId = BATCH_ID;

    expect(pendingImportStart(pending, "crm", original, () => "unused")).toBe(
      pending,
    );
    expect(
      pendingImportStart(pending, "crm", correction, () => "r2"),
    ).toMatchObject({
      requestId: "r2",
      batchId: null,
    });
    expect(
      pendingImportStart(pending, "other", original, () => "r3"),
    ).toMatchObject({
      requestId: "r3",
      batchId: null,
    });
  });

  it.each(["ready", "rejected"] as const)(
    "opens a %s batch when the dry-run response was lost",
    async (state) => {
      const file = new File(["record"], "history.ndjson");
      const pending = pendingImportStart(null, "crm", file, () => "r1");
      const put = vi.fn(async () => undefined);

      const api = {
        issue_import_upload: vi.fn(async () => ({
          batch_id: BATCH_ID,
          signedUrl: SIGNED_URL,
        })),
        start_import_dry_run: vi
          .fn()
          .mockRejectedValueOnce(new Error("Lost response"))
          .mockRejectedValue(new Error("Already checked")),
        read_import_batch: vi.fn(async () => status({ state })),
      };

      await expect(startImportCheck(api, put, pending)).rejects.toThrow(
        "Lost response",
      );
      const retry = pendingImportStart(pending, "crm", file, () => "r2");
      await expect(startImportCheck(api, put, retry)).resolves.toEqual(
        status({ state }),
      );
      expect(api.read_import_batch.mock.calls).toEqual([
        [{ p_batch_id: BATCH_ID, p_after: 0 }],
      ]);
      expect(api.issue_import_upload).toHaveBeenCalledOnce();
      expect(put).toHaveBeenCalledOnce();
      expect(api.start_import_dry_run).toHaveBeenCalledOnce();
    },
  );

  it("uses a fresh upload after losing the storage response", async () => {
    const file = new File(["record"], "history.ndjson");
    const pending = pendingImportStart(null, "crm", file, () => "r1");
    const nextId = "55555555-5555-4555-8555-555555555555";
    const nextUrl = SIGNED_URL.replace(BATCH_ID, nextId);

    const api = {
      issue_import_upload: vi
        .fn()
        .mockResolvedValueOnce({ batch_id: BATCH_ID, signedUrl: SIGNED_URL })
        .mockResolvedValueOnce({ batch_id: nextId, signedUrl: nextUrl }),
      start_import_dry_run: vi.fn(async () =>
        status({ batch_id: nextId, state: "validating" }),
      ),
      read_import_batch: vi.fn(),
    };

    const put = vi
      .fn()
      .mockRejectedValueOnce(new Error("Lost storage response"))
      .mockResolvedValueOnce(undefined);

    await expect(startImportCheck(api, put, pending)).rejects.toThrow(
      "Lost storage response",
    );
    expect(api.start_import_dry_run).not.toHaveBeenCalled();
    const again = pendingImportStart(pending, "crm", file, () => "r2");
    await startImportCheck(api, put, again);
    expect(api.issue_import_upload.mock.calls).toEqual([
      [{ p_source: "crm", p_request_id: "r1" }],
      [{ p_source: "crm", p_request_id: "r2" }],
    ]);
    expect(put.mock.calls).toEqual([
      [SIGNED_URL, file],
      [nextUrl, file],
    ]);
    expect(api.start_import_dry_run.mock.calls).toEqual([
      [{ p_batch_id: nextId }],
    ]);
  });

  it("keeps tracking the committed command when an older ready read arrives last", async () => {
    const client = getQueryClient();
    const queryKey = importBatchQueryKey(BATCH_ID);
    client.setQueryData(queryKey, status());
    const pending = Promise.withResolvers<Response>();

    const read = vi.fn(async (_input: string, init?: RequestInit) =>
      init?.method === "POST"
        ? answer(status({ state: "committing", phase: "apply", cursor: 0 }))
        : await pending.promise,
    );

    vi.stubGlobal("fetch", read);
    render(
      <QueryProvider>
        <Batch />
      </QueryProvider>,
    );
    await waitFor(() => expect(read).toHaveBeenCalledOnce());
    fireEvent.change(screen.getByLabelText("Reason for importing"), {
      target: { value: "Import after checking totals" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Import these records" }),
    );
    await expect(screen.findByText("Importing")).resolves.toBeTruthy();

    await act(async () => {
      pending.resolve(answer(status()));
      await pending.promise;
    });
    await waitFor(() => expect(client.isFetching({ queryKey })).toBe(0));
    expect(client.getQueryData<Status>(queryKey)?.state).toBe("committing");
    expect(screen.queryByLabelText("Reason for importing")).toBeNull();
  });

  it("explains how to recover when the uploaded file is missing", () => {
    render(
      <QueryProvider>
        <ImportBatchPanel
          status={status({
            state: "rejected",
            cursor: 0,
            expected: null,
            problem: "upload_missing",
          })}
        />
      </QueryProvider>,
    );
    expect(
      screen.getByText(/could not find the uploaded file.*start a new import/i),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Import these records" }),
    ).toBeNull();
    expect(screen.queryByRole("table", { name: "Rejected rows" })).toBeNull();
  });

  it("tells staff the date from which a draft and its file can be discarded, without promising when", () => {
    render(
      <QueryProvider>
        <ImportBatchPanel
          status={status({ discard_at: "2027-01-05T10:00:00.000Z" })}
        />
      </QueryProvider>,
    );

    expect(
      screen.getByText(
        "If nothing changes, this draft and its file can be discarded from January 5, 2027.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/will be discarded/)).toBeNull();
  });

  it("shows a check paused while it waits as a draft with its discard date", () => {
    render(
      <QueryProvider>
        <ImportBatchPanel
          status={status({
            state: "paused",
            phase: "validate",
            problem: "authority_revoked",
            discard_at: "2027-01-05T10:00:00.000Z",
          })}
        />
      </QueryProvider>,
    );

    expect(screen.getByText("The import stopped and is waiting")).toBeTruthy();
    expect(
      screen.getByText(
        "If nothing changes, this draft and its file can be discarded from January 5, 2027.",
      ),
    ).toBeTruthy();
  });

  it("says Discarded once a draft is discarded, and offers nothing to do with it", () => {
    render(
      <QueryProvider>
        <ImportBatchPanel
          status={status({
            state: "rejected",
            problem: "expired",
            discarded: true,
          })}
        />
      </QueryProvider>,
    );

    expect(screen.getByText("Discarded")).toBeTruthy();
    expect(screen.queryByText("File rejected")).toBeNull();
    expect(screen.queryByText(/can be discarded/)).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Import these records" }),
    ).toBeNull();
  });

  it("counts an unchanged gift as processed without claiming it was written again", () => {
    const repeated = { ...SUMMARY, created: 6, unchanged: 1 };

    render(
      <QueryProvider>
        <ImportBatchPanel
          status={status({
            state: "committed",
            actual: repeated,
            expected: repeated,
          })}
        />
      </QueryProvider>,
    );

    expect(
      screen.getByRole("columnheader", { name: "Processed" }),
    ).toBeTruthy();
    expect(screen.getByRole("row", { name: "Gifts 3 3" })).toBeTruthy();
    expect(screen.queryByText("Written to Core")).toBeNull();
  });

  it("retires the reversal form at its deadline without waiting for another batch read", () => {
    vi.useFakeTimers();
    const reverse = "Reason for reversing";
    const now = Date.now();
    const deadline = 30 * 24 * 60 * 60 * 1000;

    render(
      <QueryProvider>
        <ImportBatchPanel
          status={status({
            state: "committed",
            actual: SUMMARY,
            reverse_until: new Date(now + deadline).toISOString(),
          })}
        />
      </QueryProvider>,
    );
    expect(screen.getByLabelText(reverse)).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(deadline - 1);
    });
    expect(screen.getByLabelText(reverse)).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByLabelText(reverse)).toBeNull();
  });

  it("shows a failed refresh and retries it instead of presenting a stale ready action", async () => {
    const key = importBatchQueryKey(BATCH_ID);
    getQueryClient().setQueryData(key, status());

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(answer({ error: "Refresh failed." }, 503))
      .mockResolvedValueOnce(
        answer(status({ state: "committed", actual: SUMMARY })),
      );

    vi.stubGlobal("fetch", fetchMock);
    render(
      <QueryProvider>
        <BatchView batchId={BATCH_ID} onReset={vi.fn<() => void>()} />
      </QueryProvider>,
    );
    await expect(screen.findByText("Refresh failed.")).resolves.toBeTruthy();
    expect(screen.queryByLabelText("Reason for importing")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await expect(screen.findByText("Imported")).resolves.toBeTruthy();
    expect(screen.queryByText("Refresh failed.")).toBeNull();
  });

  it("does not keep a cached batch visible when access is refused on refresh", async () => {
    getQueryClient().setQueryData(importBatchQueryKey(BATCH_ID), status());
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => answer({ error: "Refused." }, 403)),
    );
    render(
      <QueryProvider>
        <BatchView batchId={BATCH_ID} onReset={vi.fn<() => void>()} />
      </QueryProvider>,
    );
    await expect(
      screen.findByText("This import was not found"),
    ).resolves.toBeTruthy();
    expect(screen.queryByText(BATCH_ID)).toBeNull();
    expect(screen.queryByLabelText("Reason for importing")).toBeNull();
  });

  it("explains a gift total limit before posting without inventing a rejected row", () => {
    render(
      <QueryProvider>
        <ImportBatchPanel
          status={status({
            state: "rejected",
            problem: "gift_total_overflow",
          })}
        />
      </QueryProvider>,
    );

    const alert = screen.getByText(/nothing was posted/i);
    expect(alert.textContent).toMatch(/donor.*monthly giving/i);
    expect(alert.textContent).toMatch(/check.*amounts.*existing gifts/i);
    expect(alert.textContent).toMatch(/check the file again/i);
    expect(screen.queryByRole("table", { name: "Rejected rows" })).toBeNull();
    expect(screen.queryByRole("button", { name: /import|resume/i })).toBeNull();
  });

  it("warns that earlier gifts stay posted if a total reaches its limit during import", () => {
    render(
      <QueryProvider>
        <ImportBatchPanel
          status={status({
            state: "paused",
            phase: "apply",
            problem: "gift_total_overflow",
          })}
        />
      </QueryProvider>,
    );

    const alert = screen.getByText(/already posted/i);
    expect(alert.textContent).toMatch(/limit/i);
    expect(alert.textContent).toMatch(/existing gifts.*resume or stop/i);
    expect(screen.queryByText(/nothing was posted/i)).toBeNull();
    expect(screen.getByLabelText("Reason for resuming")).toBeTruthy();
    expect(screen.getByLabelText("Reason for stopping")).toBeTruthy();
  });

  it("names the row and the field when a donor's type is refused (AL-3544)", () => {
    render(
      <QueryProvider>
        <ImportBatchPanel
          status={status({
            state: "rejected",
            rejected: 1,
            errors: [{ row_no: 7, code: "invalid_donor_type" }],
          })}
        />
      </QueryProvider>,
    );

    expect(
      within(screen.getByRole("table", { name: "Rejected rows" })).getByRole(
        "row",
        { name: /^7 invalid_donor_type.*invalid donor type$/ },
      ),
    ).toBeTruthy();
  });

  it("shows all rejected rows in order as staff ask for later pages", async () => {
    const entries = Array.from({ length: 51 }, (_, i) => ({
      row_no: i + 1,
      code: "invalid_row",
    }));

    const rejected = status({
      state: "rejected",
      rejected: entries.length,
      errors: entries.slice(0, 50),
    });

    const read = vi.fn(async () =>
      answer({ ...rejected, errors: entries.slice(50) }),
    );

    vi.stubGlobal("fetch", read);
    render(
      <QueryProvider>
        <ImportBatchPanel status={rejected} />
      </QueryProvider>,
    );

    const summary = screen.getByRole("table", { name: "What the file holds" });
    expect(
      within(summary).queryByRole("columnheader", { name: "Processed" }),
    ).toBeNull();

    const table = screen.getByRole("table", { name: "Rejected rows" });
    expect(within(table).getAllByRole("row")).toHaveLength(51);
    fireEvent.click(
      screen.getByRole("button", { name: "Show more rejected rows" }),
    );
    await expect(
      within(table).findByRole("row", { name: /^51 invalid_row/ }),
    ).resolves.toBeTruthy();
    expect(within(table).getAllByRole("row")).toHaveLength(52);
    expect(
      within(table)
        .getAllByRole("row")
        .slice(1)
        .map((row) => within(row).getAllByRole("cell")[0]?.textContent),
    ).toEqual(entries.map((row) => String(row.row_no)));
    expect(read).toHaveBeenCalledOnce();
    expect(
      screen.queryByRole("button", { name: "Show more rejected rows" }),
    ).toBeNull();
  }, 15_000);

  it("tells staff that rows after an oversized line were not checked", () => {
    render(
      <QueryProvider>
        <ImportBatchPanel
          status={status({
            state: "rejected",
            rejected: 1,
            problem: "row_too_large_remaining_rows_unchecked",
          })}
        />
      </QueryProvider>,
    );

    const message = screen.getByText(/later rows were not checked/i);
    expect(
      message.closest('[hidden], [aria-hidden="true"], .sr-only'),
    ).toBeNull();
    expect(window.getComputedStyle(message).display).not.toBe("none");
  });

  it("withdraws the recovery link when a refresh is refused and retries without a stale ID", async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce(answer({ batch_id: BATCH_ID }))
      .mockResolvedValueOnce(answer({ error: "Refused." }, 403))
      .mockResolvedValueOnce(answer({ batch_id: null }));

    vi.stubGlobal("fetch", read);
    render(
      <QueryProvider>
        <ActiveImportNotice />
      </QueryProvider>,
    );
    const name = "Open current import";
    expect(
      (await screen.findByRole("link", { name })).getAttribute("href"),
    ).toBe(`/crm/imports?batch=${BATCH_ID}`);
    expect(screen.getByRole("status").textContent).toContain(
      "An import is still open",
    );
    await act(async () => {
      await getQueryClient().invalidateQueries();
    });
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(retry.getAttribute("type")).toBe("button");
    expect(screen.queryByRole("link", { name })).toBeNull();
    fireEvent.click(retry);
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(read).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole("link", { name })).toBeNull();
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

    await expect(
      screen.findByText("Import request refused."),
    ).resolves.toBeTruthy();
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

    await expect(
      screen.findByLabelText("Reason for resuming"),
    ).resolves.toBeTruthy();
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

    await expect(
      screen.findByLabelText("Reason for reversing"),
    ).resolves.toHaveProperty("value", "");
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

    await expect(
      screen.findByLabelText("Reason for resuming"),
    ).resolves.toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Stop this import" }),
    ).toBeNull();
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

    await expect(screen.findByText("Stopped")).resolves.toBeTruthy();
    expect(screen.getByText(/This import was stopped/)).toBeTruthy();
    expect(screen.queryAllByRole("button")).toEqual([]);
  });
});
