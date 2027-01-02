import { describe, expect, it, vi } from "vitest";

import { mailRpc } from "./mail-gateway-emulation";
import { loadReceiptDeliveryContext } from "../../../../../packages/api/src/admin/contribution-operations/operations";
import { refuseMail } from "../../../../../packages/api/src/email/gateway";
import { buildMailDependencies } from "../../../../../packages/api/src/email/gateway-core";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";

import type {
  MailRefusal,
  MailRpcClient,
} from "../../../../../packages/api/src/email/gateway";
import type { MailPurpose } from "../../../../../packages/api/src/email/gateway-core";
import type { JsonObject } from "@asym/database/types";

const TENANT = "1f1e2d3c-4b5a-4968-8776-655443322110";
const DONOR = "3f1e2d3c-4b5a-4968-8776-655443322110";
const GIFT = "4f1e2d3c-4b5a-4968-8776-655443322110";
const ADDRESS = "ada@example.test";

interface Flags {
  do_not_contact: boolean;
  do_not_email: boolean;
}

function database(flags: Flags) {
  return createFakeSupabaseClient(async (input) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);

    switch (pathname) {
      case "/rest/v1/rpc/mail_suppression_key": {
        return Response.json(ADDRESS);
      }

      case "/rest/v1/rpc/record_mail_suppression_audit": {
        return Response.json("audit");
      }

      case "/rest/v1/email_suppressions":
      case "/rest/v1/contribution_receipt_delivery_policies": {
        return Response.json([]);
      }

      case "/rest/v1/donors": {
        const own =
          searchParams.get("tenant_id") === `eq.${TENANT}` &&
          searchParams.get("id") === `eq.${DONOR}`;

        return Response.json(own ? [{ email: ADDRESS, ...flags }] : []);
      }

      default: {
        throw new Error(`Unexpected request ${pathname}`);
      }
    }
  });
}

const mailOf = (purpose: MailPurpose): MailRefusal => ({
  tenantId: TENANT,
  purpose,
  source: { kind: "staged_gift", id: GIFT },
  stagedGiftId: null,
  recipient: {
    kind: "donor",
    id: DONOR,
    email: ADDRESS,
    name: null,
    donorId: DONOR,
  },
  submissionKey: `${purpose}/${GIFT}`,
  metadata: {},
});

async function decide(purpose: MailPurpose, flags: Flags) {
  const logs: JsonObject[] = [];
  const world = { logs, gift: () => undefined };

  const client: MailRpcClient = {
    rpc: async (name, args) =>
      (await mailRpc(world, name, args)) ?? {
        data: null,
        error: { code: "42883", message: name },
      },
  };

  const outcome = await refuseMail(
    client,
    mailOf(purpose),
    buildMailDependencies(database(flags), vi.fn()),
  );

  return { outcome, logs };
}

const STOPPED_BY_DO_NOT_EMAIL: Record<MailPurpose, boolean> = {
  receipt: true,
  updated_receipt: true,
  correction_notice: false,
  approval_notice: false,
  test_send: false,
  operator_notification: false,
  auth_recovery: false,
  auth_registration: false,
  auth_invitation: false,
  auth_address_change_current: false,
  auth_address_change_new: false,
  auth_address_changed: false,
  auth_account_claim: false,
  auth_monthly_gift_proof: false,
  auth_account_address: false,
  auth_account_closure: false,
  auth_sign_in: false,
};

const isMailPurpose = (value: string): value is MailPurpose =>
  Object.hasOwn(STOPPED_BY_DO_NOT_EMAIL, value);

describe("AL-3648: do-not-email stops a receipt at the one consent gate", () => {
  it.each(
    Object.keys(STOPPED_BY_DO_NOT_EMAIL)
      .filter(isMailPurpose)
      .map((purpose) => ({
        purpose,
        stopped: STOPPED_BY_DO_NOT_EMAIL[purpose],
      })),
  )("$purpose: stopped is $stopped", async ({ purpose, stopped }) => {
    const { outcome, logs } = await decide(purpose, {
      do_not_contact: false,
      do_not_email: true,
    });

    expect(outcome?.status ?? "allowed").toBe(
      stopped ? "suppressed" : "allowed",
    );
    expect(logs).toHaveLength(stopped ? 1 : 0);
    expect(outcome?.consent.reason ?? null).toBe(
      stopped ? "do_not_email" : null,
    );
  });

  it.each([
    { do_not_contact: false, do_not_email: false },
    { do_not_contact: false, do_not_email: true },
    { do_not_contact: true, do_not_email: false },
    { do_not_contact: true, do_not_email: true },
  ])(
    "answers as the correction's receipt delivery context does for %o",
    async (flags) => {
      const { donor } = await loadReceiptDeliveryContext({
        supabaseAdmin: database(flags),
        tenantId: TENANT,
        donorId: DONOR,
      });

      const { outcome } = await decide("receipt", flags);

      expect(donor).toEqual({
        email: ADDRESS,
        doNotEmail: flags.do_not_email,
        doNotContact: flags.do_not_contact,
      });
      expect(outcome === null).toBe(!donor.doNotContact && !donor.doNotEmail);
    },
  );
});
