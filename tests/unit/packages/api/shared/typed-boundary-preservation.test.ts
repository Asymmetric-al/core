import { describe, expect, expectTypeOf, it } from "vitest";

import { getHeaderValue } from "../../../../../packages/api/src/email/webhooks/resend";
import { requesterOf } from "../../../../../packages/api/src/follower-requests/requester";
import { withTenant } from "../../../../../packages/api/src/identity/tenant-guard";
import {
  ensureJsonBody,
  readJsonBodyOrNull,
} from "../../../../../packages/api/src/shared/http-errors";
import {
  findFirstString,
  getNestedName,
  isRecord,
} from "../../../../../packages/api/src/shared/json-coerce";
import { createWorkflowDispatcher } from "../../../../../packages/api/src/workflows/dispatch";
import {
  CONTRIBUTION_RECEIPT_RESEND_EVENT,
  MEMBER_INVITATION_EVENT,
  WORKFLOW_SMOKE_EVENT,
} from "../../../../../packages/api/src/workflows/events";
import { createFakeSupabaseClient } from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { jsonValueSchema } from "../../../../../packages/database/types/json";

import type { Json } from "@asym/database/types";

const tenantId = "11111111-1111-4111-8111-111111111111";
const otherTenant = "22222222-2222-4222-8222-222222222222";
const requestId = "33333333-3333-4333-8333-333333333333";

describe("workflow dispatch validation", () => {
  const envelope = {
    tenantId,
    schemaVersion: 1,
    subject: { type: "test", id: "row" },
  } as const;

  it("reserves the generic envelope for events without a specialized contract", async () => {
    const sent: string[] = [];

    const dispatch = createWorkflowDispatcher({
      send(payload) {
        sent.push(payload.name);

        return Promise.resolve({ ids: ["accepted"] });
      },
    });

    for (const name of [
      MEMBER_INVITATION_EVENT,
      CONTRIBUTION_RECEIPT_RESEND_EVENT,
    ]) {
      const result = await dispatch({
        name,
        envelope: { ...envelope, workflowName: name },
      });

      expect(result.dispatched).toBe(false);
      expect(result.eventIds).toEqual([]);
      expect(result.error).toContain("workflow_envelope_invalid");
    }

    await expect(
      dispatch({
        name: WORKFLOW_SMOKE_EVENT,
        envelope: { ...envelope, workflowName: WORKFLOW_SMOKE_EVENT },
      }),
    ).resolves.toEqual({
      dispatched: true,
      eventIds: ["accepted"],
      error: null,
    });
    expect(sent).toEqual([WORKFLOW_SMOKE_EVENT]);
  });

  it("validates each specialized subject and hides invitation send failures only", async () => {
    const dispatch = createWorkflowDispatcher({
      send() {
        return Promise.reject(new Error("provider unavailable"));
      },
    });

    for (const [name, type, error] of [
      [
        MEMBER_INVITATION_EVENT,
        "membership_invitation",
        "workflow_dispatch_failed",
      ],
      [
        CONTRIBUTION_RECEIPT_RESEND_EVENT,
        "staged_gift",
        "provider unavailable",
      ],
    ] as const) {
      await expect(
        dispatch({
          name,
          envelope: {
            ...envelope,
            workflowName: name,
            dispatchRequestId: requestId,
            subject: { type, id: requestId },
          },
        }),
      ).resolves.toEqual({ dispatched: false, eventIds: [], error });
    }
  });
});

describe("untrusted boundary values", () => {
  it("keeps unvalidated fields unknown and JSON fields available for name lookup", () => {
    const raw: unknown = JSON.parse(
      '{"name":" ","displayName":{"value":" Ada "},"lastName":false}',
    );

    if (!isRecord(raw)) {
      throw new Error("Expected a source record");
    }

    expectTypeOf(raw.name).toBeUnknown();

    const parsed = jsonValueSchema.parse(raw);

    if (!isRecord(parsed)) {
      throw new Error("Expected a JSON object");
    }

    expectTypeOf(parsed.name).toEqualTypeOf<Json | undefined>();
    expect(getNestedName(parsed)).toBe("Ada");
    expect(findFirstString(parsed, ["name", "lastName"])).toBe("false");
  });

  it("rejects another tenant before and after a guarded call", async () => {
    const calls: string[] = [];

    const client = createFakeSupabaseClient(() => {
      calls.push("sent");

      return Promise.resolve(
        Response.json({ tenant_id: otherTenant, released: true }),
      );
    });

    const release = (tenant: string) =>
      withTenant(
        tenantId,
        (guarded) =>
          guarded.rpc("release_workflow_work_claim", {
            p_tenant_id: tenant,
            p_claim_id: requestId,
          }),
        client,
      );

    await expect(release(otherTenant)).rejects.toThrow(
      "was given another tenant",
    );
    expect(calls).toEqual([]);
    await expect(release(tenantId)).rejects.toThrow(
      "did not echo the guard tenant",
    );
    expect(calls).toEqual(["sent"]);
  });

  it("keeps exact money strings, literal keys and false in both JSON readers", async () => {
    const request = new Request("https://example.test", {
      body: '{"amount":"9007199254740993.01","__proto__":[false,null]}',
      method: "POST",
      headers: { "content-type": "application/json" },
    });

    const expected = {
      amount: "9007199254740993.01",
      ["__proto__"]: [false, null],
    };

    await expect(ensureJsonBody(request.clone())).resolves.toStrictEqual(
      expected,
    );
    await expect(readJsonBodyOrNull(request)).resolves.toStrictEqual(expected);
  });

  it("keeps malformed consent withheld while accepting an explicit true flag", () => {
    for (const flag of [1, "true", null, undefined, {}, false]) {
      expect(requesterOf({ named_to_worker: flag }).shown).toBe(false);
    }

    expect(requesterOf({ named_to_worker: true }).shown).toBe(true);
  });

  it("skips malformed headers and keeps the first matching nonempty value as received", () => {
    const names = ["Message-ID"];
    expect(
      getHeaderValue(
        [
          null,
          { name: "message-id", value: 3 },
          { name: "message-id", value: "" },
          { name: "MESSAGE-ID", value: " first " },
          { name: "message-id", value: "later" },
        ],
        names,
      ),
    ).toBe(" first ");
    expect(
      getHeaderValue({ "Message-Id": false, "MESSAGE-ID": "second" }, names),
    ).toBe("second");
    expect(getHeaderValue("Message-ID", names)).toBeNull();
  });
});
