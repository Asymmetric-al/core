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
import { toast } from "sonner";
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

import {
  BatchView,
  StartImport,
} from "../../../../../apps/admin/app/(app)/crm/imports/page-client";

import type { ImportRowDetail, Status } from "@asym/database/types";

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
    source: "old-crm",
    created_at: "2026-12-22T15:00:00Z",
    legal_entities: { [ENTITY_ID]: "Hope Missions Inc." },
    reversal: null,
    addresses: null,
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

  it("retires the reversal, and its open dialog, at the deadline without waiting for another batch read", () => {
    vi.useFakeTimers();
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
    fireEvent.click(screen.getByRole("button", { name: "Prepare reversal" }));
    expect(screen.getByLabelText("Reason")).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(deadline - 1);
    });
    expect(screen.getByLabelText("Reason")).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByLabelText("Reason")).toBeNull();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Prepare reversal" }),
    ).toBeNull();
  });

  it("keeps the loaded batch and ready action on a transient refresh failure (ISM-04)", async () => {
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
    await expect(
      screen.findByText(/may be out of date/i),
    ).resolves.toBeTruthy();
    expect(screen.getByLabelText("Reason for importing")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await expect(screen.findByText("Imported")).resolves.toBeTruthy();
    expect(screen.queryByText(/may be out of date/i)).toBeNull();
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
    expect(
      screen.getAllByRole("button").map((button) => button.textContent),
    ).toEqual(["Copy import ID"]);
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
    expect(
      screen.getByRole("button", { name: "Stop this import" }),
    ).toBeTruthy();
  });

  it("names the row and the field when a donor's type is refused (AL-3544)", () => {
    render(
      <QueryProvider>
        <ImportBatchPanel
          status={status({
            state: "rejected",
            rejected: 1,
            errors: [
              {
                row_no: 7,
                code: "invalid_donor_type",
                detail: { field: "type", reason: "not_allowed" },
              },
            ],
          })}
        />
      </QueryProvider>,
    );

    expect(
      within(screen.getByRole("table", { name: "Rejected rows" })).getByRole(
        "row",
        {
          name: '7 "type" must be one of: individual, church, foundation, organization. What the file says isn\'t shown here. Look at row 7 in your file. invalid_donor_type',
        },
      ),
    ).toBeTruthy();
  });

  it("shows all rejected rows in order as staff ask for later pages", async () => {
    const entries = Array.from({ length: 51 }, (_, i) => ({
      row_no: i + 1,
      code: "invalid_row",
      detail: { field: `lines.${i + 1}`, reason: "unknown_field" },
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
      within(table).findByRole("row", { name: /^51 Line 51 has a field/ }),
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

  it("keeps the open-import notice and link on a transient refresh failure (ISM-04)", async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce(answer({ batch_id: BATCH_ID }))
      .mockResolvedValueOnce(answer({ error: "Transient" }, 503));

    vi.stubGlobal("fetch", read);
    render(
      <QueryProvider>
        <ActiveImportNotice />
      </QueryProvider>,
    );
    const name = "Open current import";
    await screen.findByRole("link", { name });
    await act(async () => {
      await getQueryClient().invalidateQueries();
    });
    await screen.findByText(/may be out of date/i);
    expect(screen.getByRole("link", { name })).toBeTruthy();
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
    fireEvent.click(screen.getByRole("button", { name: "Stop this import" }));

    const dialog = screen.getByRole("alertdialog", {
      name: "Stop this import for good?",
    });

    expect(dialog.textContent).toContain("It can't be resumed.");
    fireEvent.change(within(dialog).getByLabelText("Reason"), {
      target: { value: "The fund was closed" },
    });
    expect(calls.filter((call) => call.method === "POST")).toEqual([]);
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Stop import" }),
    );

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

    fireEvent.click(
      await screen.findByRole("button", { name: "Stop this import" }),
    );
    fireEvent.change(screen.getByLabelText("Reason"), {
      target: { value: "Stop before applying" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Stop import" }));

    const prepare = await screen.findByRole("button", {
      name: "Prepare reversal",
    });

    expect(screen.queryByRole("alertdialog")).toBeNull();
    fireEvent.click(prepare);
    expect(screen.getByLabelText("Reason")).toHaveProperty("value", "");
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
    expect(
      screen.getAllByRole("button").map((button) => button.textContent),
    ).toEqual(["Copy import ID"]);
  });
});

describe("AL-2671 FR-73: the import screen explains itself", () => {
  const COMMITTED = {
    state: "committed",
    actual: SUMMARY,
    reverse_until: "2099-01-01T00:00:00Z",
  } as const;

  const show = (overrides: Partial<Status>) =>
    render(
      <QueryProvider>
        <ImportBatchPanel status={status(overrides)} />
      </QueryProvider>,
    );

  const posts = (calls: ReturnType<typeof serve>) =>
    calls.filter((call) => call.method === "POST");

  function useClipboard(writeText: (value: string) => Promise<void>) {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
  }

  afterEach(() => {
    Reflect.deleteProperty(navigator, "clipboard");
    vi.restoreAllMocks();
  });

  async function openReversal(answerPost: () => Response | Promise<Response>) {
    const calls: { method: string; body: unknown }[] = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, init?: RequestInit) => {
        const method = init?.method ?? "GET";
        calls.push({
          method,
          body:
            method === "POST"
              ? JSON.parse(z.string().parse(init?.body))
              : input,
        });

        if (method === "POST") {
          return await answerPost();
        }

        return answer(
          input.includes("active=true")
            ? { batch_id: "55555555-5555-4555-8555-555555555555" }
            : status(COMMITTED),
        );
      }),
    );
    render(
      <QueryProvider>
        <Batch />
      </QueryProvider>,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Prepare reversal" }),
    );

    return { calls, dialog: screen.getByRole("alertdialog") };
  }

  it("shows the sentence, the value and the code of a rejected row as visible text", () => {
    show({
      state: "rejected",
      rejected: 3,
      errors: [
        {
          row_no: 5,
          code: "allocation_sum",
          detail: {
            field: "amount",
            reason: "lines_differ",
            value: "1000",
            total: "900",
          },
        },
        {
          row_no: 7,
          code: "invalid_gift",
          detail: { field: "amount", reason: "amount_format", value: "-500" },
        },
        {
          row_no: 9,
          code: "invalid_email",
          detail: { field: "email", reason: "format" },
        },
      ],
    });

    const table = screen.getByRole("table", { name: "Rejected rows" });

    expect(
      within(table)
        .getAllByRole("row")
        .slice(1)
        .map((row) =>
          within(row)
            .getAllByRole("cell")
            .map((cell) => cell.textContent),
        ),
    ).toEqual([
      [
        "5",
        "The lines add up to 900, but the gift amount is 1000.allocation_sum",
      ],
      [
        "7",
        '"amount" must be a whole number of the smallest currency unit, such as cents, above zero.In the file: -500invalid_gift',
      ],
      [
        "9",
        "This isn't a complete email address.What the file says isn't shown here. Look at row 9 in your file.invalid_email",
      ],
    ]);
    expect(table.querySelector('.sr-only, [aria-hidden="true"]')).toBeNull();
    expect(screen.getByText(/more than one problem/).textContent).toContain(
      "check the file again after you fix it",
    );
  });

  it("says where to look in the file, and not what the file says, for every field but an amount or a date", () => {
    const look = (row: number) =>
      `What the file says isn't shown here. Look at row ${row} in your file.`;

    const cases: [string, ImportRowDetail, string][] = [
      [
        "invalid_row",
        { reason: "unknown_field" },
        `This row has a field Core doesn't know for this kind of record. Remove it.${look(1)}invalid_row`,
      ],
      [
        "invalid_row",
        { field: "lines.1", reason: "unknown_field" },
        `Line 1 has a field Core doesn't know. A line can have only "kind", "target_ref" and "amount".${look(2)}invalid_row`,
      ],
      [
        "invalid_row",
        { field: "source", reason: "other_source" },
        `"source" must be "old-crm", the source of this import.${look(3)}invalid_row`,
      ],
      [
        "invalid_row",
        { field: "kind", reason: "not_allowed" },
        `"kind" must be one of: worker, fund, donor, gift.${look(4)}invalid_row`,
      ],
      [
        "duplicate_id",
        { field: "external_id", reason: "repeated" },
        `An earlier row in this file already uses this ID.${look(5)}duplicate_id`,
      ],
      [
        "target_unavailable",
        { field: "donor_ref", reason: "not_found" },
        `This gift's donor isn't earlier in this file or active in Core.${look(6)}target_unavailable`,
      ],
      [
        "target_unavailable",
        { field: "lines.1.target_ref", reason: "not_found" },
        `Line 1 names a worker or fund that isn't earlier in this file or can't take gifts in Core.${look(7)}target_unavailable`,
      ],
      [
        "currency_mismatch",
        { field: "currency", reason: "entity_currency" },
        `This gift's currency isn't the legal entity's currency.${look(8)}currency_mismatch`,
      ],
      [
        "invalid_gift",
        { field: "gift_date", reason: "format", value: "2026-02-30" },
        '"gift_date" must be a real date, written like 2026-05-31.In the file: 2026-02-30invalid_gift',
      ],
      [
        "invalid_gift",
        { field: "gift_date", reason: "format" },
        `"gift_date" must be a real date, written like 2026-05-31.${look(10)}invalid_gift`,
      ],
      [
        "invalid_gift",
        { field: "amount", reason: "amount_format" },
        `"amount" must be a whole number of the smallest currency unit, such as cents, above zero.${look(11)}invalid_gift`,
      ],
    ];

    show({
      state: "rejected",
      rejected: cases.length,
      errors: cases.map(([code, detail], index) => ({
        row_no: index + 1,
        code,
        detail,
      })),
    });

    expect(
      within(screen.getByRole("table", { name: "Rejected rows" }))
        .getAllByRole("row")
        .slice(1)
        .map((row) => within(row).getAllByRole("cell")[1]?.textContent),
    ).toEqual(cases.map((entry) => entry[2]));
  });

  it("names a legal entity, and falls back to its short ID", () => {
    show({
      expected: {
        ...SUMMARY,
        totals: {
          [`${ENTITY_ID}/usd`]: "15000",
          "44444444-4444-4444-8444-444444444444/usd": "100",
          "55555555-5555-4555-8555-555555555555/usd": "200",
          "66666666-6666-4666-8666-666666666666/usd": "300",
        },
      },
      legal_entities: {
        [ENTITY_ID]: "Hope Missions Inc.",
        "44444444-4444-4444-8444-444444444444": "Hope Canada",
        "55555555-5555-4555-8555-555555555555": "Hope Canada",
      },
    });

    expect(
      screen.getAllByText(/^Gift total/).map((term) => term.textContent),
    ).toEqual([
      "Gift total, Hope Missions Inc.",
      "Gift total, Hope Canada 44444444",
      "Gift total, Hope Canada 55555555",
      "Gift total, legal entity 66666666",
    ]);
  });

  it("is titled by its source and start day, and copies its ID instead of showing it", async () => {
    vi.spyOn(toast, "success");
    vi.spyOn(toast, "error");
    const writeText = vi.fn(async (_value: string) => undefined);
    useClipboard(writeText);
    const { container, rerender } = show(COMMITTED);

    expect(screen.getByText("Import from old-crm")).toBeTruthy();
    expect(screen.getByText("Started December 22, 2026")).toBeTruthy();
    expect(container.textContent).not.toContain(BATCH_ID);

    fireEvent.click(screen.getByRole("button", { name: "Copy import ID" }));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Import ID copied"),
    );
    expect(writeText).toHaveBeenCalledExactlyOnceWith(BATCH_ID);

    writeText.mockRejectedValueOnce(new Error("Refused"));
    fireEvent.click(screen.getByRole("button", { name: "Copy import ID" }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Could not copy to clipboard"),
    );

    rerender(
      <QueryProvider>
        <ImportBatchPanel status={status({ source: null, created_at: null })} />
      </QueryProvider>,
    );
    expect(screen.getByText("Import", { exact: true })).toBeTruthy();
    expect(screen.queryByText(/^Started/)).toBeNull();
  });

  it("changes nothing until the reversal is confirmed with a reason, and sends it once", async () => {
    const reply = Promise.withResolvers<Response>();
    const { calls, dialog } = await openReversal(() => reply.promise);

    expect(dialog.textContent).toContain(
      "Archive the people this import added?",
    );
    expect(dialog.textContent).toContain("Gifts and funds stay.");
    expect(
      within(dialog).queryByRole("button", { name: /revers|undo/i }),
    ).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: "Prepare reversal" }));
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: "Prepare reversal" }));

    const confirm = screen.getByRole("button", {
      name: "Archive untouched people",
    });

    fireEvent.click(confirm);
    expect(
      screen.getByText("Give a reason. It is kept with the import's record."),
    ).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Reason"), {
      target: { value: "   " },
    });
    fireEvent.click(confirm);
    expect(posts(calls)).toEqual([]);

    fireEvent.change(screen.getByLabelText("Reason"), {
      target: { value: "Wrong file " },
    });
    act(() => {
      confirm.click();
      confirm.click();
    });
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
    expect(screen.getByLabelText("Reason")).toHaveProperty(
      "value",
      "Wrong file ",
    );

    await act(async () => {
      reply.resolve(
        answer(status({ state: "reversing", phase: "reverse", cursor: 0 })),
      );
      await reply.promise;
    });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(posts(calls)).toEqual([
      {
        method: "POST",
        body: {
          method: "reverse_import",
          args: {
            p_batch_id: BATCH_ID,
            p_action: "reverse",
            p_reason: "Wrong file",
          },
        },
      },
    ]);
  });

  it("keeps a refusal in the dialog, with the link to the import that is still open", async () => {
    const { dialog } = await openReversal(() =>
      answer({ error: "Import request refused." }, 409),
    );

    fireEvent.change(within(dialog).getByLabelText("Reason"), {
      target: { value: "Wrong file" },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Archive untouched people" }),
    );

    await expect(
      within(dialog).findByText("Import request refused."),
    ).resolves.toBeTruthy();
    expect(
      (
        await within(dialog).findByRole("link", { name: "Open current import" })
      ).getAttribute("href"),
    ).toBe("/crm/imports?batch=55555555-5555-4555-8555-555555555555");
    expect(within(dialog).getByLabelText("Reason")).toHaveProperty(
      "value",
      "Wrong file",
    );
  });

  it.each(["reversed", "stopped"] as const)(
    "shows what a %s import undid above what it had brought in",
    (state) => {
      show({
        state,
        actual: SUMMARY,
        reversal: {
          people_archived: 2,
          people_kept: 1,
          gifts_stay: 3,
          funds_stay: 0,
        },
      });

      expect(
        screen
          .getAllByRole("table")
          .map((table) => table.getAttribute("aria-label")),
      ).toEqual([
        "What happened to its records",
        "What this import had brought in",
      ]);
      expect(
        within(
          screen.getByRole("table", { name: "What happened to its records" }),
        )
          .getAllByRole("row")
          .slice(1)
          .map((row) => row.textContent),
      ).toEqual([
        "People archived2",
        "People kept1",
        "Gifts that stay3",
        "Funds that stay0",
      ]);
      expect(
        screen.getByText(
          "Kept people have been used or changed in Core since the import. A gift from this same file counts.",
        ),
      ).toBeTruthy();
    },
  );

  it("counts people while a reversal runs, and says nothing of gifts until it ends", () => {
    const reversal = {
      people_archived: 2,
      people_kept: 0,
      gifts_stay: null,
      funds_stay: null,
    };

    show({
      state: "reversing",
      phase: "reverse",
      cursor: 2,
      actual: SUMMARY,
      reversal,
    });

    expect(screen.getByRole("status").textContent).toBe(
      "In progress: 2 people archived and 0 kept so far.",
    );
    cleanup();

    show({ state: "paused", phase: "reverse", actual: SUMMARY, reversal });
    expect(
      within(
        screen.getByRole("table", { name: "What happened to its records" }),
      )
        .getAllByRole("row")
        .slice(1)
        .map((row) => row.textContent),
    ).toEqual(["People archived2", "People kept0"]);
    expect(screen.queryByText(/^Kept people/)).toBeNull();
  });

  it("says that a reversed import's counts are not available, and never calls what it brought in the file's contents", () => {
    show({ state: "reversed", actual: SUMMARY, reversal: null });

    expect(
      screen.getByText(
        "This import was reversed. We can’t show what happened to its records right now. Reload the page in a few minutes.",
      ),
    ).toBeTruthy();
    expect(
      screen
        .getAllByRole("table")
        .map((table) => table.getAttribute("aria-label")),
    ).toEqual(["What this import had brought in"]);
  });

  it("has no reversal table before a reversal", () => {
    show(COMMITTED);

    expect(
      screen
        .getAllByRole("table")
        .map((table) => table.getAttribute("aria-label")),
    ).toEqual(["What the file holds"]);
    expect(screen.queryByText(/This import was reversed/)).toBeNull();
  });
});

describe("UI-116 starting an import", () => {
  const FORMAT = "Use letters, numbers, dashes or underscores, up to 100.";
  const REQUIRED = "Enter the source system.";

  function submitWith(source: string) {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    render(
      <QueryProvider>
        <StartImport onStarted={vi.fn<(batchId: string) => void>()} />
      </QueryProvider>,
    );

    const field = screen.getByLabelText("Source system");
    fireEvent.change(field, { target: { value: source } });
    fireEvent.click(screen.getByRole("button", { name: "Upload and check" }));

    return { field, fetchMock };
  }

  it.each([
    ["empty", ""],
    ["whitespace-only", "   "],
  ])("says the source system is required when it is %s", async (_, source) => {
    const { field, fetchMock } = submitWith(source);

    await expect(screen.findByText(REQUIRED)).resolves.toBeTruthy();
    expect(screen.queryByText(FORMAT)).toBeNull();
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText("Choose the file to import.")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("explains the allowed characters when the source system is malformed", async () => {
    const { field, fetchMock } = submitWith("old crm");

    await expect(screen.findByText(FORMAT)).resolves.toBeTruthy();
    expect(screen.queryByText(REQUIRED)).toBeNull();
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("accepts a valid source system and keeps the demo and retention warning", async () => {
    const { field, fetchMock } = submitWith("old-crm");

    await expect(
      screen.findByText("Choose the file to import."),
    ).resolves.toBeTruthy();
    expect(screen.queryByText(REQUIRED)).toBeNull();
    expect(screen.queryByText(FORMAT)).toBeNull();
    expect(field.getAttribute("aria-invalid")).toBeNull();
    expect(
      screen.getByText(
        /Use demo data only\. An uploaded file and its checked rows can be deleted/,
      ),
    ).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

const STATEMENT =
  "These addresses came from the donors, or from our own contact with them. As far as we know, each one belongs to the donor on that record.";

const CONFIRM_BUTTON = "Let these donors claim their records";

const accounts = () =>
  screen.queryByRole("region", { name: "Online accounts for these donors" });

const LEFT_OUT =
  /Left out: churches and other organizations, shared addresses such as info@, addresses that somebody else in your records also uses, restricted people, and addresses changed since the import\./u;

describe("AL-2671 confirming where an import's addresses came from", () => {
  const show = (overrides: Partial<Status>) =>
    render(
      <QueryProvider>
        <ImportBatchPanel status={status(overrides)} />
      </QueryProvider>,
    );

  it.each<[string, Partial<Status>, boolean]>([
    ["ready", { state: "ready" }, false],
    ["committing", { state: "committing", phase: "apply" }, true],
    ["paused while writing", { state: "paused", phase: "apply" }, true],
    ["paused while checking", { state: "paused", phase: "validate" }, false],
    ["committed", { state: "committed" }, true],
    [
      "committed without donors",
      {
        state: "committed",
        expected: { ...SUMMARY, counts: { ...SUMMARY.counts, donor: 0 } },
      },
      false,
    ],
    ["reversing", { state: "reversing", phase: "reverse" }, false],
    ["reversed", { state: "reversed" }, false],
    ["stopped", { state: "stopped" }, false],
  ])("offers it for a batch that is %s: %s", (_label, overrides, offered) => {
    show(overrides);
    expect(accounts() !== null).toBe(offered);
  });

  it("starts without the tick, asks for it and for a reason, and sends the confirmation once both are there", async () => {
    let current = status({ state: "committed" });

    const calls = serve(
      () => current,
      () => {
        current = status({
          state: "committed",
          addresses: {
            confirmed_at: "2026-12-28T12:00:00Z",
            withdrawn_at: null,
          },
        });

        return answer(current);
      },
    );

    render(
      <QueryProvider>
        <Batch />
      </QueryProvider>,
    );
    const tick = await screen.findByRole("checkbox", { name: STATEMENT });
    expect(tick.getAttribute("aria-checked")).toBe("false");
    expect(
      screen.getByLabelText("How do you know?").getAttribute("aria-required"),
    ).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: CONFIRM_BUTTON }));
    expect(
      screen.getByText(
        "Tick the statement first. If you're not sure, leave this for later. Your import isn't affected.",
      ),
    ).toBeTruthy();

    expect(screen.getByText(LEFT_OUT)).toBeTruthy();
    fireEvent.click(tick);
    fireEvent.click(screen.getByRole("button", { name: CONFIRM_BUTTON }));
    expect(
      screen.getByText("Give a reason. It is kept with the import's record."),
    ).toBeTruthy();
    expect(calls.filter(({ method }) => method === "POST")).toEqual([]);

    fireEvent.change(screen.getByLabelText("How do you know?"), {
      target: { value: "Our own gift receipts" },
    });
    fireEvent.click(screen.getByRole("button", { name: CONFIRM_BUTTON }));

    await expect(
      screen.findByText(
        "Donors from this import can claim their records. Confirmed on December 28, 2026.",
      ),
    ).resolves.toBeTruthy();
    expect(calls.filter(({ method }) => method === "POST")).toEqual([
      {
        method: "POST",
        body: {
          method: "confirm_import_addresses",
          args: {
            p_batch_id: BATCH_ID,
            p_action: "confirm",
            p_reason: "Our own gift receipts",
          },
        },
      },
    ]);
    expect(screen.getByText(LEFT_OUT)).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: STATEMENT })).toBeNull();
  });

  it("keeps what was entered and shows the answer when the confirmation is refused", async () => {
    serve(
      () => status({ state: "committed" }),
      () => answer({ error: "Import request refused." }, 409),
    );
    render(
      <QueryProvider>
        <Batch />
      </QueryProvider>,
    );
    fireEvent.click(await screen.findByRole("checkbox", { name: STATEMENT }));
    fireEvent.change(screen.getByLabelText("How do you know?"), {
      target: { value: "Our own gift receipts" },
    });
    fireEvent.click(screen.getByRole("button", { name: CONFIRM_BUTTON }));
    await expect(
      screen.findByText("Import request refused."),
    ).resolves.toBeTruthy();
    expect(screen.getByLabelText("How do you know?")).toHaveProperty(
      "value",
      "Our own gift receipts",
    );
  });

  it("stops new claims after a question that says what stays", async () => {
    const calls = serve(
      () => status({ state: "committed" }),
      () => answer(status({ state: "committed" })),
    );

    show({
      state: "committed",
      addresses: { confirmed_at: "2026-12-28T12:00:00Z", withdrawn_at: null },
    });
    fireEvent.click(screen.getByRole("button", { name: "Stop new claims" }));

    const dialog = await screen.findByRole("alertdialog", {
      name: "Stop new claims from this import?",
    });

    expect(
      within(dialog).getByText(
        "Donors who have already added their history keep it. Unused claim links stop working.",
      ),
    ).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText("Reason"), {
      target: { value: "The list was bought" },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Stop new claims" }),
    );
    await waitFor(() =>
      expect(calls.at(-1)?.body ?? calls).toMatchObject({
        method: "confirm_import_addresses",
        args: { p_action: "withdraw", p_reason: "The list was bought" },
      }),
    );
  });

  it("says when new claims were stopped and lets an administrator confirm again", () => {
    show({
      state: "committed",
      addresses: {
        confirmed_at: "2026-12-20T12:00:00Z",
        withdrawn_at: "2026-12-28T12:00:00Z",
      },
    });
    expect(
      screen.getByText(
        "New claims from this import were stopped on December 28, 2026. Donors who have already added their history keep it.",
      ),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("checkbox", { name: STATEMENT })
        .getAttribute("aria-checked"),
    ).toBe("false");
  });
});
