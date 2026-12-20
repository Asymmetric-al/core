import { mailRequests } from "./mail-requests";
import { defined } from "../../../../../packages/api/tests/fixtures/defined";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  createFakeSupabaseClient,
  FAKE_SUPABASE_URL,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";

import { evaluateEmailConsent } from "../../../../../packages/api/src/email/consent";

type TableResult = {
  data?: unknown;
  error?: { message: string } | null;
};

mailRequests();

const unexpected: unknown[] = [];

afterEach(() => {
  if (unexpected.length > 0) {
    throw new AggregateError(
      unexpected.splice(0),
      "Unexpected consent requests",
    );
  }
});

function buildClient(handlers: Record<string, () => TableResult>) {
  const calls: Record<string, { eq: unknown[][]; ilike: unknown[][] }> = {};

  const client = createFakeSupabaseClient(async (input, init) => {
    try {
      const request = new Request(input, init);

      if (new URL(request.url).origin !== FAKE_SUPABASE_URL) {
        throw new Error("Unexpected database destination");
      }

      const { pathname, searchParams } = new URL(request.url);

      if (
        request.method === "POST" &&
        (pathname === "/rest/v1/rpc/mail_suppression_key" ||
          pathname === "/rest/v1/rpc/normalize_email")
      ) {
        const { raw } = z
          .strictObject({ raw: z.string() })
          .parse(await request.json());

        return Response.json(raw.trim().toLowerCase());
      }

      const table = pathname.slice("/rest/v1/".length);
      const handler = handlers[table];

      if (
        request.method !== "GET" ||
        !pathname.startsWith("/rest/v1/") ||
        handler === undefined ||
        (table !== "donors" && table !== "email_suppressions")
      ) {
        throw new Error(`Unexpected consent request ${pathname}`);
      }

      const record = calls[table] ?? { eq: [], ilike: [] };
      calls[table] = record;

      for (const [column, value] of searchParams) {
        if (value.startsWith("eq.")) {
          record.eq.push([column, value.slice(3)]);
        } else if (value.startsWith("ilike.")) {
          record.ilike.push([column, value.slice(6)]);
        } else if (column !== "select" && column !== "limit") {
          throw new Error(`Unexpected consent filter ${column}`);
        }
      }

      const { data, error } = handler();

      if (error) {
        return Response.json(error, { status: 400 });
      }

      if (table === "donors") {
        return Response.json(data === null ? [] : [data]);
      }

      return Response.json(data);
    } catch (error) {
      unexpected.push(error);
      throw error;
    }
  });

  return { client, calls };
}

const cleanDonor = () => ({
  data: { do_not_email: false, do_not_contact: false },
  error: null,
});

const noDonor = () => ({ data: null, error: null });
const noSuppression = () => ({ data: [], error: null });

const suppressedWith =
  (...types: string[]) =>
  () => ({
    data: types.map((suppression_type) => ({ suppression_type })),
    error: null,
  });

describe("evaluateEmailConsent", () => {
  it("allows transactional and marketing sends to a clean recipient", async () => {
    for (const messageType of ["transactional", "marketing"] as const) {
      const { client } = buildClient({
        donors: cleanDonor,
        email_suppressions: noSuppression,
      });

      const decision = await evaluateEmailConsent({
        supabaseAdmin: client,
        tenantId: "tenant-1",
        email: "ada@example.com",
        donorId: "donor-1",
        messageType,
      });

      expect(decision).toEqual({ allowed: true });
    }
  });

  it("blocks all mail when the donor has do_not_contact set", async () => {
    for (const messageType of ["transactional", "marketing"] as const) {
      const { client } = buildClient({
        donors: () => ({
          data: { do_not_email: false, do_not_contact: true },
          error: null,
        }),
        email_suppressions: noSuppression,
      });

      const decision = await evaluateEmailConsent({
        supabaseAdmin: client,
        tenantId: "tenant-1",
        email: "ada@example.com",
        donorId: "donor-1",
        messageType,
      });

      expect(decision).toEqual({ allowed: false, reason: "do_not_contact" });
    }
  });

  it("blocks marketing but allows transactional for a do_not_email donor", async () => {
    const donors = () => ({
      data: { do_not_email: true, do_not_contact: false },
      error: null,
    });

    const marketing = await evaluateEmailConsent({
      supabaseAdmin: buildClient({ donors, email_suppressions: noSuppression })
        .client,
      tenantId: "tenant-1",
      email: "ada@example.com",
      donorId: "donor-1",
      messageType: "marketing",
    });

    expect(marketing).toEqual({ allowed: false, reason: "do_not_email" });

    const transactional = await evaluateEmailConsent({
      supabaseAdmin: buildClient({ donors, email_suppressions: noSuppression })
        .client,
      tenantId: "tenant-1",
      email: "ada@example.com",
      donorId: "donor-1",
      messageType: "transactional",
    });

    expect(transactional).toEqual({ allowed: true });
  });

  it("blocks marketing but allows transactional for an unsubscribe suppression", async () => {
    const marketing = await evaluateEmailConsent({
      supabaseAdmin: buildClient({
        donors: cleanDonor,
        email_suppressions: suppressedWith("unsubscribe"),
      }).client,
      tenantId: "tenant-1",
      email: "ada@example.com",
      donorId: "donor-1",
      messageType: "marketing",
    });

    expect(marketing).toEqual({
      allowed: false,
      reason: "suppressed",
      suppressionType: "unsubscribe",
    });

    const transactional = await evaluateEmailConsent({
      supabaseAdmin: buildClient({
        donors: cleanDonor,
        email_suppressions: suppressedWith("unsubscribe"),
      }).client,
      tenantId: "tenant-1",
      email: "ada@example.com",
      donorId: "donor-1",
      messageType: "transactional",
    });

    expect(transactional).toEqual({ allowed: true });
  });

  it("refuses an unclassified message when the recipient has unsubscribed", async () => {
    const { client } = buildClient({
      donors: cleanDonor,
      email_suppressions: suppressedWith("unsubscribe"),
    });

    const decision = await evaluateEmailConsent({
      supabaseAdmin: client,
      tenantId: "tenant-1",
      email: "ada@example.com",
      donorId: "donor-1",
      // @ts-expect-error AL-2728: unclassified mail is outside EmailMessageType and must still honor unsubscribes at runtime.
      messageType: "unclassified",
    });

    expect(decision, "an unsubscribe must block unclassified mail").toEqual({
      allowed: false,
      reason: "suppressed",
      suppressionType: "unsubscribe",
    });
  });

  it.each(["bounce", "spam", "manual"])(
    "blocks even transactional mail for a %s suppression",
    async (suppressionType) => {
      const { client } = buildClient({
        donors: cleanDonor,
        email_suppressions: suppressedWith(suppressionType),
      });

      const decision = await evaluateEmailConsent({
        supabaseAdmin: client,
        tenantId: "tenant-1",
        email: "bounced@example.com",
        donorId: "donor-1",
        messageType: "transactional",
      });

      expect(decision).toEqual({
        allowed: false,
        reason: "suppressed",
        suppressionType,
      });
    },
  );

  it("lets a hard bounce block transactional mail even alongside an unsubscribe", async () => {
    const { client } = buildClient({
      donors: cleanDonor,
      email_suppressions: suppressedWith("unsubscribe", "bounce"),
    });

    const decision = await evaluateEmailConsent({
      supabaseAdmin: client,
      tenantId: "tenant-1",
      email: "ada@example.com",
      donorId: "donor-1",
      messageType: "transactional",
    });

    expect(decision).toEqual({
      allowed: false,
      reason: "suppressed",
      suppressionType: "bounce",
    });
  });

  it("reports do_not_contact ahead of a suppression when both apply", async () => {
    const { client } = buildClient({
      donors: () => ({
        data: { do_not_email: true, do_not_contact: true },
        error: null,
      }),
      email_suppressions: suppressedWith("bounce"),
    });

    const decision = await evaluateEmailConsent({
      supabaseAdmin: client,
      tenantId: "tenant-1",
      email: "ada@example.com",
      donorId: "donor-1",
      messageType: "marketing",
    });

    expect(decision).toEqual({ allowed: false, reason: "do_not_contact" });
  });

  it("allows when no donor row exists and the address is not suppressed", async () => {
    const { client } = buildClient({
      donors: noDonor,
      email_suppressions: noSuppression,
    });

    const decision = await evaluateEmailConsent({
      supabaseAdmin: client,
      tenantId: "tenant-1",
      email: "stranger@example.com",
      messageType: "marketing",
    });

    expect(decision).toEqual({ allowed: true });
  });

  it("resolves donor consent by donor id scoped to tenant when donorId is given", async () => {
    const { client, calls } = buildClient({
      donors: cleanDonor,
      email_suppressions: noSuppression,
    });

    const decision = await evaluateEmailConsent({
      supabaseAdmin: client,
      tenantId: "tenant-1",
      email: "ada@example.com",
      donorId: "donor-1",
      messageType: "transactional",
    });

    expect(decision).toEqual({ allowed: true });
    expect(defined(calls.donors).eq).toContainEqual(["id", "donor-1"]);
    expect(defined(calls.donors).eq).toContainEqual(["tenant_id", "tenant-1"]);
  });

  it("resolves donor consent by tenant + email (escaped) when no donorId is given", async () => {
    const { client, calls } = buildClient({
      donors: () => ({
        data: { do_not_email: true, do_not_contact: false },
        error: null,
      }),
      email_suppressions: noSuppression,
    });

    const decision = await evaluateEmailConsent({
      supabaseAdmin: client,
      tenantId: "tenant-1",
      email: "ada_lovelace@example.com",
      messageType: "marketing",
    });

    expect(decision).toEqual({ allowed: false, reason: "do_not_email" });
    expect(defined(calls.donors).eq).toContainEqual(["tenant_id", "tenant-1"]);
    expect(defined(calls.donors).ilike).toContainEqual([
      "email",
      "ada\\_lovelace@example.com",
    ]);
    expect(calls.email_suppressions?.eq).toContainEqual([
      "email",
      "ada_lovelace@example.com",
    ]);
    expect(calls.email_suppressions?.ilike).toEqual([]);
  });

  it("fails closed (throws) when the donor consent lookup errors", async () => {
    const { client } = buildClient({
      donors: () => ({ data: null, error: { message: "donor boom" } }),
      email_suppressions: noSuppression,
    });

    await expect(
      evaluateEmailConsent({
        supabaseAdmin: client,
        tenantId: "tenant-1",
        email: "ada@example.com",
        donorId: "donor-1",
        messageType: "transactional",
      }),
    ).rejects.toThrow("Failed to load donor consent flags");
  });

  it("fails closed (throws) when the suppression lookup errors", async () => {
    const { client } = buildClient({
      donors: cleanDonor,
      email_suppressions: () => ({
        data: null,
        error: { message: "suppression boom" },
      }),
    });

    await expect(
      evaluateEmailConsent({
        supabaseAdmin: client,
        tenantId: "tenant-1",
        email: "ada@example.com",
        donorId: "donor-1",
        messageType: "transactional",
      }),
    ).rejects.toThrow("Failed to load email suppression");
  });

  it("throws when the recipient address is blank", async () => {
    const { client } = buildClient({
      donors: cleanDonor,
      email_suppressions: noSuppression,
    });

    await expect(
      evaluateEmailConsent({
        supabaseAdmin: client,
        tenantId: "tenant-1",
        email: "   ",
        donorId: "donor-1",
        messageType: "transactional",
      }),
    ).rejects.toThrow("without a recipient address");
  });
});
