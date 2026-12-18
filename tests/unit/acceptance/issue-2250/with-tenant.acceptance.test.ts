/**
 * #2250 withTenant unit acceptance (spec r1 = issue comment 6384739115 +
 * conditions 6384790093): criteria 6, 10, 16(ii).
 *
 * Owned by Acceptance. Implementers must not edit this file to satisfy their PR.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { GuardedClient } from "../../../../packages/api/src/identity/tenant-guard";
import {
  createFakeSupabaseClient,
  FAKE_SUPABASE_URL,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const CLAIM = "55555555-5555-4555-8555-555555555555";
const ACQ = "acquire_workflow_work_claim";
const REL = "release_workflow_work_claim";

const ACQ_ARGS = {
  p_subject_type: "s",
  p_subject_id: "1",
  p_claimed_by: "acc",
};

const GUARD = "../../../../packages/api/src/identity/tenant-guard";

const payload = z.looseObject({ p_tenant_id: z.string() });

const rpc =
  vi.fn<(name: string, args: z.infer<typeof payload>) => Promise<Response>>();

const unexpected: string[] = [];
let nextRpc: string | undefined;

const client = createFakeSupabaseClient(async (input, init) => {
  try {
    const url = postgrestRequestUrl(input);
    const name = url.pathname.slice("/rest/v1/rpc/".length);

    if (
      init?.method !== "POST" ||
      (name !== ACQ && name !== REL) ||
      url.href !== `${FAKE_SUPABASE_URL}/rest/v1/rpc/${name}` ||
      name !== nextRpc
    ) {
      throw new Error(`Unexpected RPC: ${init?.method} ${url.pathname}`);
    }

    nextRpc = undefined;
    const body = payload.parse(await new Response(init.body).json());

    return await rpc(name, body);
  } catch (error) {
    unexpected.push(String(error));
    throw error;
  }
});

const guard = () =>
  import(
    /* @vite-ignore */ "../../../../packages/api/src/identity/tenant-guard"
  );

const run = async <T>(id: string, fn: (g: GuardedClient) => T) =>
  await (await guard()).withTenant(id, fn, client);

/** The client answers every RPC with this jsonb (or the PostgREST error). */
const answer = (data: unknown, error: { message: string } | null = null) => {
  rpc.mockImplementation(async () =>
    error ? Response.json(error, { status: 400 }) : Response.json(data),
  );
};

beforeEach(() => {
  nextRpc = undefined;
  answer({ acquired: true, released: true, claim_id: CLAIM, tenant_id: A });
});

afterEach(() => {
  if (unexpected.length > 0) {
    throw new Error(unexpected.splice(0).join("\n"));
  }
});

describe("#2250 withTenant fail-closed (criteria 6, 16(ii))", () => {
  it.each([undefined, null, "", "not-a-uuid", `{${A}}`, A.replaceAll("-", "")])(
    "rejects tenant id %j with TenantGuardError before any I/O or fn call",
    async (id) => {
      const { TenantGuardError } = await guard();
      const fn = vi.fn();
      // @ts-expect-error AL-2728: The null and undefined cases deliberately pass non-string tenant IDs to verify rejection before I/O.
      await expect(run(id, fn)).rejects.toBeInstanceOf(TenantGuardError);
      expect([fn.mock.calls.length, rpc.mock.calls.length]).toEqual([0, 0]);
    },
  );

  it.each([
    [ACQ, "mismatched", { acquired: true, tenant_id: B }],
    [ACQ, "missing", { acquired: true }],
    [REL, "mismatched", { released: true, tenant_id: B }],
    [REL, "missing", { released: true }],
  ])(
    "16(ii): %s with a %s tenant_id echo throws TenantGuardError",
    async (name, _kind, data) => {
      const { TenantGuardError } = await guard();
      nextRpc = name;
      answer(data);
      const args = name === ACQ ? ACQ_ARGS : { p_claim_id: CLAIM };
      await expect(run(A, (g) => g.rpc(name, args))).rejects.toBeInstanceOf(
        TenantGuardError,
      );
      expect(rpc).toHaveBeenCalledOnce();
    },
  );

  it("an uppercase tenant id is the same tenant: accepted, and the lowercase echo matches (uuid compare, not string)", async () => {
    const C = "abcdefab-cdef-4abc-8def-abcdefabcdef";
    nextRpc = ACQ;
    answer({ acquired: true, tenant_id: C });
    await run(C.toUpperCase(), (g) => g.rpc(ACQ, ACQ_ARGS));
    expect(rpc.mock.calls[0]?.[1].p_tenant_id.toLowerCase()).toBe(C);
  });

  it("injects p_tenant_id; a caller-supplied other tenant never reaches the client", async () => {
    nextRpc = ACQ;
    await run(A, (g) => g.rpc(ACQ, ACQ_ARGS));
    expect(rpc).toHaveBeenCalledWith(
      ACQ,
      expect.objectContaining({ ...ACQ_ARGS, p_tenant_id: A }),
    );
    nextRpc = REL;
    await run(A, (g) =>
      g.rpc(REL, { p_tenant_id: B, p_claim_id: CLAIM }),
    ).catch(() => undefined);
    expect(rpc.mock.calls.map((c) => c[1].p_tenant_id)).not.toContain(B);
  });

  it("a name outside the frozen allow-list throws with 0 client calls", async () => {
    const { TenantGuardError } = await guard();
    await expect(
      run(A, (g) => g.rpc("begin_donation_saga", {})),
    ).rejects.toBeInstanceOf(TenantGuardError);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("an error from fn propagates unchanged and nothing is retried", async () => {
    const boom = new Error("boom");
    const fn = vi.fn().mockRejectedValue(boom);
    await expect(run(A, fn)).rejects.toBe(boom);
    expect(fn).toHaveBeenCalledOnce();
    nextRpc = ACQ;
    answer(null, { message: "pg down" });
    await expect(run(A, (g) => g.rpc(ACQ, ACQ_ARGS))).rejects.toThrow(
      "pg down",
    );
    expect(rpc).toHaveBeenCalledOnce();
  });

  it("identity/index.ts re-exports withTenant and TenantGuardError", async () => {
    const index: unknown = await import(/* @vite-ignore */ `${GUARD}/../index`);
    expect(index).toMatchObject(await guard());
  });
});

describe("#2250 claims routed through withTenant (criterion 10)", () => {
  const claims = () => import("../../../../packages/api/src/workflows/claims");

  const input = (tenantId: string) => ({
    tenantId,
    subject: { type: "t", id: "1" },
    claimedBy: "acc",
  });

  it("acquireWorkClaim with an invalid tenant id throws before the client is called", async () => {
    await expect(
      (await claims()).acquireWorkClaim(client, input("nope")),
    ).rejects.toThrow("tenant_guard: tenant id must be a canonical UUID");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("acquireWorkClaim fails closed on a mismatched echo", async () => {
    nextRpc = ACQ;
    answer({ acquired: true, claim_id: CLAIM, tenant_id: B });
    await expect(
      (await claims()).acquireWorkClaim(client, input(A)),
    ).rejects.toThrow(`tenant_guard: ${ACQ} did not echo the guard tenant`);
  });

  it("releaseWorkClaim sends the acquiring tenant, reads released from jsonb, and checks the echo", async () => {
    const { releaseWorkClaim } = await claims();

    const release = () =>
      releaseWorkClaim(client, { tenantId: A, claimId: CLAIM });

    nextRpc = REL;
    await expect(release()).resolves.toBe(true);
    expect(rpc).toHaveBeenCalledWith(REL, {
      p_tenant_id: A,
      p_claim_id: CLAIM,
      p_status: "released",
    });
    nextRpc = REL;
    answer({ released: true, tenant_id: B });
    await expect(release()).rejects.toThrow(
      `tenant_guard: ${REL} did not echo the guard tenant`,
    );
  });
});
