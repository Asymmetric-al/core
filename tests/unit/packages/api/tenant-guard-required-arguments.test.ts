import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  TenantGuardError,
  withTenant,
} from "../../../../packages/api/src/identity/tenant-guard";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";

const TENANT = "11111111-1111-4111-8111-111111111111";
const CLAIM = "55555555-5555-4555-8555-555555555555";

const complete = {
  acquire_workflow_work_claim: {
    p_claimed_by: "worker-1",
    p_subject_id: "subject-1",
    p_subject_type: "donation",
  },
  release_workflow_work_claim: { p_claim_id: CLAIM },
};

type GuardedName = keyof typeof complete;

const names: GuardedName[] = [
  "acquire_workflow_work_claim",
  "release_workflow_work_claim",
];

const requiredArguments: [GuardedName, string][] = [
  ["acquire_workflow_work_claim", "p_claimed_by"],
  ["acquire_workflow_work_claim", "p_subject_id"],
  ["acquire_workflow_work_claim", "p_subject_type"],
  ["release_workflow_work_claim", "p_claim_id"],
];

const sentBody = z.record(z.string(), z.json());

function recordingClient() {
  const sent: { name: string; body: z.infer<typeof sentBody> }[] = [];

  const client = createFakeSupabaseClient(async (input, init) => {
    sent.push({
      name: postgrestRequestUrl(input).pathname.slice("/rest/v1/rpc/".length),
      body: sentBody.parse(await new Response(init?.body).json()),
    });

    return Response.json({ acquired: true, released: true, tenant_id: TENANT });
  });

  return { client, sent };
}

describe("the tenant guard refuses a payload that lacks an argument its SQL function requires", () => {
  it.each(requiredArguments)(
    "refuses %s without %s with TenantGuardError before any client call",
    async (name, missing) => {
      const { client, sent } = recordingClient();

      const short = Object.fromEntries(
        Object.entries(complete[name]).filter(([key]) => key !== missing),
      );

      const refused = withTenant(
        TENANT,
        (guarded) => guarded.rpc(name, short),
        client,
      );

      await expect(refused).rejects.toBeInstanceOf(TenantGuardError);
      await expect(refused).rejects.toThrow(
        `tenant_guard: ${name} received invalid arguments`,
      );
      expect(sent).toEqual([]);
    },
  );

  it.each(names)(
    "sends %s with every required argument and the guard tenant, leaving the optional ones out",
    async (name) => {
      const { client, sent } = recordingClient();

      await withTenant(
        TENANT,
        (guarded) => guarded.rpc(name, complete[name]),
        client,
      );

      expect(sent).toEqual([
        { name, body: { ...complete[name], p_tenant_id: TENANT } },
      ]);
    },
  );
});
