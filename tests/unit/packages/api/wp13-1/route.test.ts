import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import { expect, test, vi } from "vitest";

import { GET, POST } from "../../../../../packages/api/src/admin/crm/imports";

const { rpc, sign, gates } = vi.hoisted(() => ({
  rpc: vi.fn(),
  sign: vi.fn(),
  gates: [] as unknown[],
}));

vi.mock("../../../../../packages/api/src/shared/with-operation", () => ({
  withOperation: (
    handler: (context: unknown) => Promise<Response>,
    gate: unknown,
  ) => {
    gates.push(gate);

    return (request: Request) => handler({ sessionClient: { rpc }, request });
  },
}));

vi.mock("../../../../../packages/api/src/storage/import-store", () => ({
  signImportUpload: sign,
}));

const url = "http://localhost:3030/api/admin/crm/imports";
const batch_id = randomUUID();

test("gates both handlers and reads only through the scoped caller RPC", async () => {
  const access = {
    capability: "imports.commit",
    roleClasses: ["staff"],
    tenantAdministrator: true,
  };

  expect(gates).toEqual([access, access]);

  const data = {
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
  };

  rpc.mockResolvedValueOnce({
    data: { ...data, payload: "private" },
    error: null,
  });

  const result = await GET(
    new NextRequest(`${url}?batch_id=${batch_id}&after=5`),
  );

  expect(result.headers.get("cache-control")).toContain("no-store");
  await expect(result.json()).resolves.toEqual(data);
  expect(rpc).toHaveBeenCalledWith("read_import_batch", {
    p_batch_id: batch_id,
    p_after: 5,
  });
});

test("never signs on an RPC refusal and returns the same safe response for foreign and absent batches", async () => {
  const args = { p_source: "legacy", p_request_id: randomUUID() };

  for (const code of ["42501", "P0002"]) {
    rpc.mockResolvedValueOnce({
      data: null,
      error: { code, message: "private" },
    });

    const result = await POST(
      new NextRequest(url, {
        method: "POST",
        body: JSON.stringify({ method: "issue_import_upload", args }),
      }),
    );

    expect(result.status).toBe(403);
    expect(result.headers.get("cache-control")).toContain("no-store");
    await expect(result.json()).resolves.toEqual({
      error: "Import request refused.",
    });
  }

  expect(sign).not.toHaveBeenCalled();
});

function requestAction(p_action: string | undefined) {
  const args = { p_batch_id: batch_id, p_action, p_reason: "Wrong file" };

  return new NextRequest(url, {
    method: "POST",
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
    });
  },
);

test.each([undefined, "undo"])(
  "refuses an absent or unknown import action (%s) before the RPC",
  async (p_action) => {
    const result = await POST(requestAction(p_action));

    expect(rpc).not.toHaveBeenCalled();
    expect(result.status).toBe(400);
  },
);
