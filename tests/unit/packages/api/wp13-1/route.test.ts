import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { getAdminClient } from "@asym/database/supabase/admin";
import { NextRequest } from "next/server";
import ts from "typescript";
import {
  afterAll,
  afterEach,
  assert,
  beforeEach,
  expect,
  test,
  vi,
} from "vitest";

import { GET, POST } from "../../../../../packages/api/src/admin/crm/imports";
import { IMPORT_CAPABILITY } from "../../../../../packages/api/src/admin/crm/imports/contract";
import type {
  ImportStore,
  Status,
} from "../../../../../packages/api/src/admin/crm/imports/contract";
import { humanImports } from "../../../../../packages/api/src/admin/crm/imports/rpc";
import { changeImport } from "../../../../../packages/api/src/admin/crm/imports/service";
import { createFakeSupabaseClient } from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import {
  administrator,
  callerHeaders,
  rpcFetch,
} from "../admin/organization-funds-fixture";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-imports");
});

const rpc = vi.fn<Parameters<typeof rpcFetch>[1]>();
const requestId = randomUUID();

const headers = {
  ...callerHeaders(administrator),
  "content-type": "application/json",
};

beforeEach(() => {
  vi.spyOn(crypto, "randomUUID").mockReturnValue(requestId);
  vi.stubGlobal("fetch", rpcFetch(administrator, rpc));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

afterAll(() => vi.unstubAllEnvs());

const url = "http://localhost:3030/api/admin/crm/imports";
const batch_id = randomUUID();

test("gates both handlers and reads only through the scoped caller RPC", async () => {
  const source = ts.createSourceFile(
    "index.ts",
    readFileSync(
      new URL(
        "../../../../../packages/api/src/admin/crm/imports/index.ts",
        import.meta.url,
      ),
      "utf-8",
    ),
    ts.ScriptTarget.Latest,
  );

  const declarations = source.statements
    .filter(ts.isVariableStatement)
    .flatMap((statement) => [...statement.declarationList.declarations]);

  const access = declarations.find(
    (declaration) => declaration.name.getText(source) === "access",
  )?.initializer;

  expect(IMPORT_CAPABILITY).toBe("imports.commit");

  if (
    !access ||
    !ts.isAsExpression(access) ||
    !ts.isObjectLiteralExpression(access.expression)
  ) {
    throw new Error("Expected the shared import access declaration");
  }

  expect(
    access.expression.properties
      .map((property) => property.getText(source))
      .sort(),
  ).toEqual([
    "capability: IMPORT_CAPABILITY",
    'roleClasses: ["staff"]',
    "tenantAdministrator: true",
  ]);

  const gates = declarations.flatMap(({ name, initializer }) =>
    initializer &&
    ts.isCallExpression(initializer) &&
    initializer.expression.getText(source) === "withOperation"
      ? [
          [
            name.getText(source),
            ...initializer.arguments
              .slice(1)
              .map((argument) => argument.getText(source)),
          ],
        ]
      : [],
  );

  expect(gates).toEqual([
    ["GET", "access"],
    ["POST", "access"],
  ]);

  const staff = { ...administrator, isTenantAdmin: false };
  vi.stubGlobal("fetch", rpcFetch(staff, rpc));

  for (const [method, handler] of Object.entries({ GET, POST })) {
    const refusal = await handler(
      new NextRequest(url, { method, headers: callerHeaders(staff) }),
    );

    expect(refusal.status).toBe(403);
    await expect(refusal.json()).resolves.toMatchObject({
      error: "Forbidden: requires imports.commit",
    });
  }

  expect(rpc).not.toHaveBeenCalled();
  vi.stubGlobal("fetch", rpcFetch(administrator, rpc));

  const data: Status = {
    batch_id,
    state: "uploading",
    phase: null,
    cursor: 0,
    digest: null,
    expected: null,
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
    legal_entities: {},
    reversal: null,
    addresses: null,
  };

  rpc.mockResolvedValueOnce({
    data: { ...data, payload: "private" },
    error: null,
  });

  const result = await GET(
    new NextRequest(`${url}?batch_id=${batch_id}&after=5`, { headers }),
  );

  expect(result.headers.get("cache-control")).toContain("no-store");
  await expect(result.json()).resolves.toEqual(data);
  expect(rpc).toHaveBeenCalledWith("read_import_batch", {
    p_batch_id: batch_id,
    p_after: 5,
  });
});

test("finds only the selected organization's active import through the caller session", async () => {
  for (const id of [batch_id, null]) {
    rpc.mockResolvedValueOnce({
      data: { batch_id: id, object_key: "private" },
      error: null,
    });

    const result = await GET(
      new NextRequest(`${url}?active=true`, { headers }),
    );

    expect(result.status).toBe(200);
    expect(result.headers.get("cache-control")).toContain("no-store");
    await expect(result.json()).resolves.toEqual({ batch_id: id });
    expect(rpc).toHaveBeenLastCalledWith("read_active_import", {});
  }

  for (const extra of ["tenant_id", "batch_id", "active"]) {
    const result = await GET(
      new NextRequest(`${url}?active=true&${extra}=${batch_id}`, { headers }),
    );

    expect(result.status).toBe(400);
  }

  expect(rpc).toHaveBeenCalledTimes(2);
});

test("never signs on an RPC refusal and returns the same safe response for foreign and absent batches", async () => {
  const { client } = getAdminClient();
  assert.isNotNull(client);
  const storage = vi.spyOn(client.storage, "from");
  const sign = vi.fn<ImportStore["sign"]>();
  const args = { p_source: "legacy", p_request_id: randomUUID() };

  for (const code of ["42501", "P0002"]) {
    const error = { code, message: "private" };
    rpc.mockResolvedValueOnce({ data: null, error });

    const result = await POST(
      new NextRequest(url, {
        method: "POST",
        headers,
        body: JSON.stringify({ method: "issue_import_upload", args }),
      }),
    );

    expect(rpc).toHaveBeenLastCalledWith("issue_import_upload", args);
    expect(result.status).toBe(403);
    expect(result.headers.get("cache-control")).toContain("no-store");
    await expect(result.json()).resolves.toEqual({
      error: "Import request refused.",
      requestId,
    });

    const session = createFakeSupabaseClient(async () =>
      Response.json(error, { status: 400 }),
    );

    await expect(
      changeImport(humanImports(session), sign, {
        method: "issue_import_upload",
        args,
      }),
    ).rejects.toMatchObject(error);
  }

  expect(rpc).toHaveBeenCalledTimes(2);
  expect(sign).not.toHaveBeenCalled();
  expect(storage).not.toHaveBeenCalled();
});

function requestAction(p_action: string | undefined) {
  const args = { p_batch_id: batch_id, p_action, p_reason: "Wrong file" };

  return new NextRequest(url, {
    method: "POST",
    headers,
    body: JSON.stringify({ method: "reverse_import", args }),
  });
}

test.each(["stop", "reverse"])(
  "passes %s to the command and reports a stale decision as a conflict",
  async (p_action) => {
    rpc.mockResolvedValueOnce({
      data: null,
      error: { code: "55000", message: "private" },
    });

    const result = await POST(requestAction(p_action));

    expect(rpc).toHaveBeenCalledWith("reverse_import", {
      p_batch_id: batch_id,
      p_action,
      p_reason: "Wrong file",
    });
    expect(result.status).toBe(409);
    await expect(result.json()).resolves.toEqual({
      error: "Import request refused.",
      requestId,
    });
  },
);

test("says that a People import is running, and that it can be tried again", async () => {
  rpc.mockResolvedValueOnce({
    data: null,
    error: { code: "55000", message: "people_import_running" },
  });

  const result = await POST(requestAction("reverse"));

  expect(result.status).toBe(409);
  await expect(result.json()).resolves.toEqual({
    error: "A People import is running. Try again when it's done.",
    requestId,
  });
});

test.each([undefined, "undo"])(
  "refuses an absent or unknown import action (%s) before the RPC",
  async (p_action) => {
    const result = await POST(requestAction(p_action));

    expect(rpc).not.toHaveBeenCalled();
    expect(result.status).toBe(400);
  },
);
