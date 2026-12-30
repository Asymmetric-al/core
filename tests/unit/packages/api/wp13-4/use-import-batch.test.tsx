// @vitest-environment jsdom

import { cleanup, renderHook, waitFor } from "@testing-library/react";
import * as React from "react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";

import {
  ImportRequestError,
  importApi,
  importBatchIsActive,
  putImportFile,
  useImportBatch,
} from "../../../../../packages/database/hooks/use-import-batch";
import { getQueryClient } from "../../../../../packages/database/providers/query-client";
import { QueryProvider } from "../../../../../packages/database/providers/query-provider";

import type { ImportApi, Status } from "@asym/database/types";

const BATCH_ID = "11111111-1111-4111-8111-111111111111";
const REQUEST_ID = "22222222-2222-4222-8222-222222222222";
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
    created_at: "2026-12-22T10:00:00Z",
    legal_entities: { [ENTITY_ID]: "Hope Missions Inc." },
    reversal: null,
    addresses: null,
    ...overrides,
  };
}

function answer(body: unknown, init: { status?: number } = {}) {
  return Response.json(body, {
    status: init.status ?? 200,
    headers: { "content-type": "application/json" },
  });
}

function Wrapper({ children }: { children: React.ReactNode }) {
  return <QueryProvider>{children}</QueryProvider>;
}

beforeEach(() => {
  getQueryClient().clear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  getQueryClient().clear();
});

describe("AL-2686 WP13 lane 4: the import screen's client of the imports route", () => {
  it("implements every ImportApi method", () => {
    const methods: (keyof ImportApi)[] = [
      "read_active_import",
      "issue_import_upload",
      "start_import_dry_run",
      "read_import_batch",
      "commit_import",
      "reverse_import",
      "resume_import",
      "confirm_import_addresses",
    ];

    expect(Object.keys(importApi).sort()).toEqual([...methods].sort());
  });

  it("asks for the active batch without sending a tenant or batch ID", async () => {
    const fetchMock = vi.fn(async (_input: string, _init: RequestInit) =>
      answer({ batch_id: BATCH_ID }),
    );

    vi.stubGlobal("fetch", fetchMock);

    await expect(importApi.read_active_import()).resolves.toEqual({
      batch_id: BATCH_ID,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/admin/crm/imports?active=true",
      expect.objectContaining({ method: "GET", cache: "no-store" }),
    );
  });

  it("reads a batch by GET with its id and reject cursor, never from the HTTP cache", async () => {
    const fetchMock = vi.fn(async (_input: string, _init: RequestInit) =>
      answer(status()),
    );

    vi.stubGlobal("fetch", fetchMock);

    await expect(
      importApi.read_import_batch({ p_batch_id: BATCH_ID, p_after: 50 }),
    ).resolves.toEqual(status());

    expect(fetchMock).toHaveBeenCalledOnce();
    const request = fetchMock.mock.calls[0];
    assert.isDefined(request);
    const [input, init] = request;

    const url = new URL(input, "http://localhost");

    expect(url.pathname).toBe("/api/admin/crm/imports");
    expect(url.searchParams.get("batch_id")).toBe(BATCH_ID);
    expect(url.searchParams.get("after")).toBe("50");
    expect(init.method ?? "GET").toBe("GET");
    expect(init.cache).toBe("no-store");
  });

  it("keeps a row's explanation and a reversal's counts, and reads an answer from before they existed", async () => {
    const read = () =>
      importApi.read_import_batch({ p_batch_id: BATCH_ID, p_after: 0 });

    const explained = status({
      state: "reversed",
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
        { row_no: 6, code: "invalid_json", detail: null },
      ],
      reversal: {
        people_archived: 2,
        people_kept: 1,
        gifts_stay: 1,
        funds_stay: 0,
      },
      addresses: {
        confirmed_at: "2026-12-24T10:00:00Z",
        withdrawn_at: "2026-12-26T10:00:00Z",
      },
    });

    const {
      source: _source,
      created_at: _createdAt,
      legal_entities: _legalEntities,
      reversal: _reversal,
      addresses: _addresses,
      ...earlier
    } = status();

    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(answer(explained))
        .mockResolvedValueOnce(
          answer({
            ...earlier,
            errors: [{ row_no: 5, code: "allocation_sum" }],
          }),
        ),
    );

    await expect(read()).resolves.toEqual(explained);
    await expect(read()).resolves.toEqual({
      ...earlier,
      errors: [{ row_no: 5, code: "allocation_sum", detail: null }],
      source: null,
      created_at: null,
      legal_entities: {},
      reversal: null,
      addresses: null,
    });
  });

  it("posts each command as one method and its exact arguments", async () => {
    const fetchMock = vi.fn(async (_input: string, _init: RequestInit) =>
      answer(status({ state: "committing", phase: "apply", cursor: 0 })),
    );

    vi.stubGlobal("fetch", fetchMock);

    const args = {
      p_batch_id: BATCH_ID,
      p_digest: "a".repeat(64),
      p_expected: SUMMARY,
      p_reason: "Move our history from the old system",
    };

    await expect(importApi.commit_import(args)).resolves.toMatchObject({
      state: "committing",
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    const request = fetchMock.mock.calls[0];
    assert.isDefined(request);
    const [input, init] = request;

    expect(new URL(input, "http://localhost").pathname).toBe(
      "/api/admin/crm/imports",
    );
    expect(init.method).toBe("POST");
    expect(JSON.parse(z.string().parse(init.body))).toEqual({
      method: "commit_import",
      args,
    });
  });

  it("returns the signed upload address the route issued for a new batch", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => answer({ batch_id: BATCH_ID, signedUrl: SIGNED_URL })),
    );

    await expect(
      importApi.issue_import_upload({
        p_source: "old-crm",
        p_request_id: REQUEST_ID,
      }),
    ).resolves.toEqual({ batch_id: BATCH_ID, signedUrl: SIGNED_URL });
  });

  it("refuses an answer that is not the named result", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => answer({ batch_id: BATCH_ID, state: "unknown" })),
    );

    await expect(
      importApi.start_import_dry_run({ p_batch_id: BATCH_ID }),
    ).rejects.toBeInstanceOf(ImportRequestError);
  });

  it("carries the route's refusal and status, for a batch of another organization too", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        answer({ error: "Import batch not found" }, { status: 404 }),
      ),
    );

    const refusal = await importApi
      .read_import_batch({ p_batch_id: BATCH_ID, p_after: 0 })
      .catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(ImportRequestError);
    expect(refusal).toMatchObject({
      status: 404,
      message: "Import batch not found",
    });
  });

  it("sends the file straight to the signed storage address", async () => {
    const fetchMock = vi.fn(
      async (_input: string, _init: RequestInit) =>
        new Response(null, { status: 200 }),
    );

    vi.stubGlobal("fetch", fetchMock);

    const file = new Blob(['{"kind":"donor"}\n'], {
      type: "application/x-ndjson",
    });

    await putImportFile(SIGNED_URL, file);

    expect(fetchMock).toHaveBeenCalledOnce();
    const request = fetchMock.mock.calls[0];
    assert.isDefined(request);
    const [input, init] = request;

    expect(input).toBe(SIGNED_URL);
    expect(init.method).toBe("PUT");
    expect(new Headers(init.headers).get("content-type")).toBe(
      "application/x-ndjson",
    );
    expect(init.body).toBe(file);
  });

  it("never sends the file to an address that is not a signed import upload", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const file = new Blob(["{}\n"]);

    await expect(
      putImportFile("https://elsewhere.example/upload", file),
    ).rejects.toBeInstanceOf(ImportRequestError);
    await expect(
      // oxlint-disable-next-line eslint/no-script-url -- AL-2728 The upload must reject this literal script URL before fetch.
      putImportFile("javascript:alert(1)", file),
    ).rejects.toBeInstanceOf(ImportRequestError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("treats only validating, committing and reversing as in progress", () => {
    expect(importBatchIsActive(status({ state: "validating" }))).toBe(true);
    expect(importBatchIsActive(status({ state: "committing" }))).toBe(true);
    expect(importBatchIsActive(status({ state: "reversing" }))).toBe(true);
    expect(importBatchIsActive(status({ state: "ready" }))).toBe(false);
    expect(importBatchIsActive(status({ state: "paused" }))).toBe(false);
    expect(importBatchIsActive(status({ state: "committed" }))).toBe(false);
  });

  it("polls a batch in progress and stops once it settles", async () => {
    const answers = [
      status({ state: "committing", phase: "apply", cursor: 2 }),
      status({ state: "committed", phase: null, cursor: 7, actual: SUMMARY }),
    ];

    const fetchMock = vi.fn(async () =>
      answer(answers.shift() ?? status({ state: "committed" })),
    );

    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(
      () => useImportBatch(BATCH_ID, { pollMs: 20 }),
      { wrapper: Wrapper },
    );

    await waitFor(() => expect(result.current.data?.state).toBe("committed"));
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await new Promise<void>((resolve) => {
      setTimeout(resolve, 100);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("reads nothing without a batch", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    renderHook(() => useImportBatch(null), { wrapper: Wrapper });

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("carries the schema failure as the error's cause for an unreadable answer (ISM-04)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => answer({ not: "the schema we expect" })),
    );

    const refusal = await importApi
      .read_import_batch({ p_batch_id: BATCH_ID, p_after: 0 })
      .catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(ImportRequestError);
    assert(refusal instanceof ImportRequestError);
    expect(refusal.cause).toBeDefined();
  });
});
