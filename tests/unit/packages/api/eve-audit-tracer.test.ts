import { assert, describe, expect, it, vi } from "vitest";

import {
  createAdminEveAuditIdentity,
  createGithubBotEveAuditIdentity,
  createServiceEveAuditIdentity,
} from "../../../../packages/api/src/eve/audit/identity";
import {
  buildEveAuditEvent,
  traceEveAuditEvent,
} from "../../../../packages/api/src/eve/audit/record";
import {
  parseBoundedReplayJson,
  redactEveAuditObject,
  redactEveAuditValue,
  redactEveReplayValue,
} from "../../../../packages/api/src/eve/audit/redaction";
import { isPlainObject } from "../../../../packages/api/src/eve/value-guards";

import type { AuthenticatedContext } from "@asym/auth/context";

const ADMIN_AUTH = {
  userId: "verified-user-1",
  email: "admin@example.com",
  tenantId: "00000000-0000-4000-8000-000000000001",
  role: "admin",
  memberships: [],
  profileId: "00000000-0000-4000-8000-000000000002",
  isAuthenticated: true,
} satisfies AuthenticatedContext;

describe("Eve audit tracer", () => {
  it("derives accountable admin identity from verified auth context", () => {
    const identity = createAdminEveAuditIdentity(ADMIN_AUTH);

    expect(identity).toMatchObject({
      actorId: "verified-user-1",
      actorProfileId: "00000000-0000-4000-8000-000000000002",
      actorRole: "admin",
      identityMode: "admin",
      initiatorId: "verified-user-1",
      initiatorType: "authenticated_admin",
      tenantId: "00000000-0000-4000-8000-000000000001",
    });
  });

  it("represents accountable service and GitHub bot initiators", () => {
    expect(
      createServiceEveAuditIdentity({
        serviceId: "eve-scheduler",
        initiatorId: "schedule:nightly-review",
        initiatorType: "schedule",
      }),
    ).toMatchObject({
      actorId: "eve-scheduler",
      identityMode: "service",
      initiatorId: "schedule:nightly-review",
    });

    expect(
      createGithubBotEveAuditIdentity({
        botId: "eve-github-app",
        initiatorId: "github-user:42",
        initiatorType: "github_sender",
      }),
    ).toMatchObject({
      actorId: "eve-github-app",
      identityMode: "github_bot",
      initiatorId: "github-user:42",
    });
  });

  it("redacts secrets, payment data, PII, one-time codes, and raw reasoning before persistence", () => {
    const record = buildEveAuditEvent(
      {
        identity: createAdminEveAuditIdentity(ADMIN_AUTH),
        policy: {
          id: "eve-governance-kernel",
          status: "ready",
          governanceStateVersion: 3,
        },
        action: "safe.inspect",
        target: "eve:global",
        result: "succeeded",
        evidence: {
          actorId: "forged-actor",
          cardNumber: "4242 4242 4242 4242",
          customerEmail: "donor@example.com",
          safeFinding: "The release gate was inspected.",
        },
        change: { stateChanged: false },
        decision: {
          rationale: "Inspection was requested. OTP: 123456",
          risk: "No mutation was performed.",
        },
        debug: {
          actor: "forged-actor",
          authorization: "Bearer raw-secret-token",
          hiddenReasoning: "private chain of thought",
          nested: {
            apiKey: "sk_live_unsafe",
            phone: "+1 555 010 0000",
          },
        },
      },
      new Date("2026-07-17T00:00:00.000Z"),
    );

    const serialized = JSON.stringify(record);
    expect(record.actorId).toBe("verified-user-1");
    expect(record.modelRole).toBe("not_used");
    expect(record.evidenceSummary).toContain("[redacted]");
    expect(record.decisionSummary).toContain("[redacted-one-time-code]");
    expect(serialized).not.toContain("forged-actor");
    expect(serialized).not.toContain("4242 4242");
    expect(serialized).not.toContain("donor@example.com");
    expect(serialized).not.toContain("raw-secret-token");
    expect(serialized).not.toContain("private chain of thought");
    expect(serialized).not.toContain("sk_live_unsafe");
    expect(serialized).not.toContain("+1 555 010 0000");
    expect(record.redactionVersion).toBe("eve-audit-v1");
  });

  it("keeps a record's id whole in the target and the summaries, however many digits it runs, while a phone number, a card number and a labelled token beside it are still redacted", () => {
    const id = "42b80fab-1a22-4096-9962-f76546e2dce9";

    const record = buildEveAuditEvent(
      {
        identity: createAdminEveAuditIdentity(ADMIN_AUTH),
        policy: {
          id: "eve-email-discord-notifications-v1",
          status: "started",
        },
        action: "notification.delivery_started",
        target: `notification:${id}`,
        result: "started",
        evidence: { note: `record ${id}, call +1 555 010 0000` },
        change: { notificationRecord: id },
        decision: {
          rationale: `card 4242 4242 4242 4242 for ${id}`,
          risk: `token=${id}`,
        },
      },
      new Date("2026-07-17T00:00:00.000Z"),
    );

    expect(record.target).toBe(`notification:${id}`);
    expect(record.changeSummary).toContain(id);
    expect(record.evidenceSummary).toContain(`record ${id}`);
    expect(record.evidenceSummary).not.toContain("+1 555 010 0000");
    expect(record.decisionSummary).toContain(`for ${id}`);
    expect(record.decisionSummary).not.toContain("4242 4242");
    expect(record.decisionSummary).not.toContain(`token=${id}`);
  });

  it("late item 10: only a well-formed UUID is exempt from number redaction: a number written in the 8-4-4-4-12 shape whose version or variant digit no UUID has is still redacted", () => {
    const invalidVariant = "12345678-1234-1234-1234-123456789012";
    const unversioned = "12345678-1234-9234-8234-123456789012";

    const redacted = redactEveAuditValue(
      `call ${invalidVariant} or ${unversioned}`,
    );

    expect(redacted).not.toContain(invalidVariant);
    expect(redacted).not.toContain(unversioned);
    expect(redactEveAuditValue("42b80fab-1a22-4096-9962-f76546e2dce9")).toBe(
      "42b80fab-1a22-4096-9962-f76546e2dce9",
    );
  });

  it("AL-2681 late finding 1: a number in the identifier's shape that is no identifier is redacted alone, so a phone number beside it is still redacted whole", () => {
    const redacted = redactEveAuditValue(
      "abcdefab-cdef-0abc-0abc-123456789012 555-123-4567, then 42b80fab-1a22-4096-9962-f76546e2dce9 555-123-4568",
    );

    expect(redacted).not.toContain("123456789012");
    expect(redacted).not.toContain("4567");
    expect(redacted).not.toContain("4568");
    expect(redacted).toContain("42b80fab-1a22-4096-9962-f76546e2dce9");
    expect(redacted.match(/\[redacted-phone\]/g)).toHaveLength(3);
  });

  it("AL-2681 carry 9: an invalid UUID-shaped token does not split a preceding phone number while valid UUIDs stay exempt", () => {
    const validUuid = "42b80fab-1a22-4096-9962-f76546e2dce9";

    const splitInput = `+49 30123456-abcd-0abc-0abc-abcdefabcdef and ${validUuid}`;

    const redacted = redactEveAuditValue(splitInput);

    expect(redacted).not.toContain("+49");
    expect(redacted).not.toContain("30123456");
    expect(redacted).toContain("[redacted-phone]");
    expect(redacted).toContain(validUuid);
  });

  it("AL-2681 carry 9 Fix R1: malformed UUID with trailing digits immediately before a formatted phone number does not leak trailing phone digits", () => {
    const validUuid = "42b80fab-1a22-4096-9962-f76546e2dce9";

    const beforePhone = redactEveAuditValue(
      `+49 30123456-abcd-0abc-0abc-abcdefabcdef and ${validUuid}`,
    );

    expect(beforePhone).not.toContain("+49");
    expect(beforePhone).not.toContain("30123456");
    expect(beforePhone).toContain("[redacted-phone]");
    expect(beforePhone).toContain(validUuid);

    const trailingDigits = redactEveAuditValue(
      `deadbeef-abcd-0abc-0abc-abcdef123456 555-234-5678 and ${validUuid}`,
    );

    expect(trailingDigits).not.toContain("555");
    expect(trailingDigits).not.toContain("5678");
    expect(trailingDigits).toBe(
      `deadbeef-abcd-0abc-0abc-abcdef123456 [redacted-phone] and ${validUuid}`,
    );
  });

  it("bounds deeply nested and oversized replay metadata", () => {
    const redacted = redactEveAuditValue({
      huge: "x".repeat(3000),
      nested: { a: { b: { c: { d: { e: { f: { g: "unsafe" } } } } } } },
    });

    const serialized = JSON.stringify(redacted);

    expect(serialized).toContain("[truncated]");
    expect(serialized).toContain("[depth-limited]");
    expect(serialized.length).toBeLessThan(2500);
  });

  it("persists one safe Eve-like action through the tracer", async () => {
    const append = vi.fn().mockResolvedValue(undefined);

    const record = await traceEveAuditEvent({
      store: { append },
      event: {
        identity: createAdminEveAuditIdentity(ADMIN_AUTH),
        policy: { id: "governance", status: "not_configured" },
        action: "governance.inspect",
        result: "succeeded",
        evidence: { releaseEnabled: false },
        change: { stateChanged: false },
        decision: {
          rationale: "An authorized admin inspected disabled state.",
        },
      },
    });

    expect(append).toHaveBeenCalledExactlyOnceWith(record);
    expect(record).toMatchObject({
      actorId: "verified-user-1",
      action: "governance.inspect",
      result: "succeeded",
      evidenceSummary: '{"releaseEnabled":false}',
      changeSummary: '{"stateChanged":false}',
    });
  });

  it("preserves undefined-valued keys and top-level undefined in persisted audit summaries", async () => {
    const append = vi.fn().mockResolvedValue(undefined);

    const record = await traceEveAuditEvent({
      store: { append },
      event: {
        identity: createAdminEveAuditIdentity(ADMIN_AUTH),
        policy: { id: "sandbox", status: "enabled" },
        action: "sandbox.inspect",
        result: "succeeded",
        evidence: { commandFingerprint: undefined, fileCount: 2 },
        change: undefined,
        decision: {
          rationale: "Preserves exact audit summary serialization.",
        },
      },
    });

    expect(record.evidenceSummary).toBe(
      '{"commandFingerprint":"undefined","fileCount":2}',
    );
    expect(record.changeSummary).toBe("undefined");
  });

  it("preserves own __proto__ keys as redacted own properties without mutating prototypes", () => {
    const payload = parseBoundedReplayJson(
      '{"__proto__":{"token":"secret-value"},"safe":"ok"}',
    );

    const redactedValue = redactEveAuditValue(payload);

    assert(isPlainObject(redactedValue));

    expect(Object.hasOwn(redactedValue, "__proto__")).toBe(true);
    expect(Object.getPrototypeOf(redactedValue)).toBe(Object.prototype);
    expect(
      Object.getOwnPropertyDescriptor(redactedValue, "__proto__")?.value,
    ).toEqual({ token: "[redacted]" });

    const objectInput = {
      ["__proto__"]: { token: "secret-value" },
      safe: "ok",
    };

    expect(Object.hasOwn(objectInput, "__proto__")).toBe(true);

    const redactedObject = redactEveAuditObject(objectInput);

    expect(Object.hasOwn(redactedObject, "__proto__")).toBe(true);
    expect(Object.getPrototypeOf(redactedObject)).toBe(Object.prototype);
    expect(
      Object.getOwnPropertyDescriptor(redactedObject, "__proto__")?.value,
    ).toEqual({ token: "[redacted]" });
  });

  it("handles deeply nested replay JSON without overflowing the stack", () => {
    const deeplyNested = `${"[".repeat(2000)}0${"]".repeat(2000)}`;
    const redacted = redactEveReplayValue(parseBoundedReplayJson(deeplyNested));

    expect(JSON.stringify(redacted)).toContain("[depth-limited]");
  });
});
