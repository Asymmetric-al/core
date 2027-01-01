import { afterAll, afterEach, assert, vi } from "vitest";
import { z } from "zod";

import type * as Links from "../../../packages/api/src/identity/protected-links";

const unexpected: string[] = [];

function offline(): never {
  unexpected.push("fetch outside an identity request");
  throw new Error("Unexpected network access");
}

vi.stubGlobal("fetch", offline);

afterEach(() => {
  vi.stubGlobal("fetch", offline);
  assert.deepEqual(unexpected.splice(0), []);
});

afterAll(() => {
  vi.unstubAllGlobals();
  assert.deepEqual(unexpected, []);
});

export class ExpectedOutageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExpectedOutageError";
  }
}

type Handlers = Partial<
  Pick<
    typeof Links,
    | "takeLinkIssuance"
    | "takeLinkIssuanceLease"
    | "extendLinkIssuanceLease"
    | "releaseLinkIssuanceLease"
    | "readSoleRecoveryAssignment"
    | "readOrganizationAccount"
    | "readOrganizationAccountSite"
    | "readDonorAccountAddresses"
    | "admitLinkRecipient"
    | "issueProtectedLink"
    | "issueRegistrationLink"
    | "linkNamesGivingHistory"
    | "beginLoginConfirmation"
    | "openLoginConfirmation"
    | "resetUnconfirmedLogin"
    | "reserveLoginFinish"
    | "issueAccountClaimLink"
    | "issueInvitationLink"
    | "issueAddressChange"
    | "endUnsentProtectedLink"
    | "readLoginLinkEpoch"
    | "advanceLoginLinkEpoch"
    | "readProtectedLinkOrigin"
    | "readProtectedLanding"
    | "pressProtectedLink"
    | "redeemSignIn"
    | "openProtectedLanding"
    | "confirmProtectedLanding"
    | "consumeProtectedLanding"
    | "stashProtectedLandingSession"
    | "recordAddressChange"
    | "finishAddressChange"
    | "readLoginAddress"
    | "reserveDonorLogin"
  >
>;

const text = z.string();
const surface = z.enum(["staff", "missionary", "donor_account"]);

const bytea = text
  .regex(/^\\x(?:[0-9a-f]{2})+$/)
  .transform((value) => Buffer.from(value.slice(2), "hex"));

const account = { p_account: text };
const user = { p_user_id: text };
const selector = { p_selector: text };
const link = { ...selector, p_verifier_digest: bytea };
const credential = { ...link, p_sealed_credential: bytea };

const recipient = {
  p_surface: surface,
  p_recipient_user_id: text.nullable(),
  p_recipient_email: text,
  p_lifetime_seconds: z.int(),
};

const admission = { p_surface: surface, p_email: text, p_kind: text };

const landing = {
  ...selector,
  p_surface: surface,
  p_landing_digest: bytea,
  p_name_generation: z.int(),
};

const opening = { ...landing, p_kind: text };
const confirmation = { ...opening, p_recipient_user_id: text };

const address = {
  ...confirmation,
  p_kind: z.enum(["address_change_current", "address_change_new"]),
};

function landingKey(args: z.infer<typeof landingSchema>) {
  return {
    selector: args.p_selector,
    surface: args.p_surface,
    nameGeneration: args.p_name_generation,
    landingDigest: args.p_landing_digest,
  };
}

const landingSchema = z.strictObject(landing);

function issued(result: { host: string; expiresAt: string } | null) {
  return result === null
    ? { issued: false }
    : { issued: true, host: result.host, expires_at: result.expiresAt };
}

async function answer(name: string, body: unknown, db: Handlers) {
  switch (name) {
    case "login_address_at": {
      const args = z
        .strictObject({ p_tenant_id: text, p_mailbox: text })
        .parse(body);

      assert.isDefined(db.readLoginAddress);

      return await db.readLoginAddress(args.p_tenant_id, args.p_mailbox);
    }

    case "reserve_donor_login": {
      const args = z
        .strictObject({
          p_mailbox: text,
          p_site_id: text,
          p_link_selector: z.null(),
        })
        .parse(body);

      assert.isDefined(db.reserveDonorLogin);

      const login = await db.reserveDonorLogin(
        { kind: "site", siteId: args.p_site_id },
        args.p_mailbox,
      );

      return login === null ? [] : [{ login_address: login, user_id: null }];
    }

    case "take_link_issuance": {
      const args = z.strictObject({ ...account, p_address: text }).parse(body);
      assert.isDefined(db.takeLinkIssuance);

      return await db.takeLinkIssuance(args.p_account, args.p_address);
    }

    case "take_link_issuance_lease": {
      const args = z.strictObject(account).parse(body);
      assert.isDefined(db.takeLinkIssuanceLease);

      return await db.takeLinkIssuanceLease(args.p_account);
    }

    case "extend_link_issuance_lease": {
      const args = z
        .strictObject({ ...account, p_token: text, p_seconds: z.int() })
        .parse(body);

      assert.isDefined(db.extendLinkIssuanceLease);

      return await db.extendLinkIssuanceLease(
        args.p_account,
        args.p_token,
        args.p_seconds,
      );
    }

    case "release_link_issuance_lease": {
      const args = z.strictObject({ ...account, p_token: text }).parse(body);
      assert.isDefined(db.releaseLinkIssuanceLease);
      await db.releaseLinkIssuanceLease(args.p_account, args.p_token);

      return null;
    }

    case "sole_recovery_membership": {
      const args = z.strictObject({ p_email: text }).parse(body);
      assert.isDefined(db.readSoleRecoveryAssignment);
      const row = await db.readSoleRecoveryAssignment(args.p_email);

      return row === null
        ? []
        : [{ membership_id: row.membershipId, tenant_id: row.tenantId }];
    }

    case "organization_account_membership": {
      const args = z
        .strictObject({ p_tenant_id: text, p_email: text })
        .parse(body);

      assert.isDefined(db.readOrganizationAccount);

      return await db.readOrganizationAccount(args.p_tenant_id, args.p_email);
    }

    case "organization_account_site": {
      const args = z.strictObject({ p_tenant_id: text }).parse(body);
      assert.isDefined(db.readOrganizationAccountSite);

      return await db.readOrganizationAccountSite(args.p_tenant_id);
    }

    case "donor_account_addresses": {
      const args = z.strictObject({ p_email: text }).parse(body);
      assert.isDefined(db.readDonorAccountAddresses);
      const places = await db.readDonorAccountAddresses(args.p_email);

      return places.map((place) => ({
        tenant_id: place.tenantId,
        membership_id: place.membershipId,
        user_id: place.userId,
        email: place.email,
        host: place.host,
      }));
    }

    case "admit_site_link_recipient":
    case "admit_membership_link_recipient": {
      const args =
        name === "admit_site_link_recipient"
          ? z.strictObject({ ...admission, p_site_id: text }).parse(body)
          : z.strictObject({ ...admission, p_membership_id: text }).parse(body);

      assert.isDefined(db.admitLinkRecipient);

      return await db.admitLinkRecipient(
        "p_site_id" in args
          ? { site: args.p_site_id }
          : { membership: args.p_membership_id },
        args.p_surface,
        args.p_kind,
        args.p_email,
      );
    }

    case "issue_site_protected_link":
    case "issue_membership_protected_link": {
      const { LINK_KINDS } =
        await import("../../../packages/api/src/identity/protected-links");

      const common = {
        ...credential,
        ...recipient,
        p_kind: z.enum(LINK_KINDS),
      };

      const args =
        name === "issue_site_protected_link"
          ? z.strictObject({ ...common, p_site_id: text }).parse(body)
          : z.strictObject({ ...common, p_membership_id: text }).parse(body);

      assert.isDefined(db.issueProtectedLink);

      return issued(
        await db.issueProtectedLink({
          anchor:
            "p_site_id" in args
              ? { site: args.p_site_id }
              : { membership: args.p_membership_id },
          surface: args.p_surface,
          kind: args.p_kind,
          recipientUserId: args.p_recipient_user_id,
          recipientEmail: args.p_recipient_email,
          selector: args.p_selector,
          verifierDigest: args.p_verifier_digest,
          sealedCredential: args.p_sealed_credential,
          lifetimeSeconds: args.p_lifetime_seconds,
        }),
      );
    }

    case "issue_registration_link": {
      const { p_surface: _surface, ...person } = recipient;

      const args = z
        .strictObject({ ...credential, ...person, p_site_id: text })
        .parse(body);

      assert.isDefined(db.issueRegistrationLink);

      return issued(
        await db.issueRegistrationLink({
          site: args.p_site_id,
          recipientUserId: args.p_recipient_user_id,
          recipientEmail: args.p_recipient_email,
          selector: args.p_selector,
          verifierDigest: args.p_verifier_digest,
          sealedCredential: args.p_sealed_credential,
          lifetimeSeconds: args.p_lifetime_seconds,
        }),
      );
    }

    case "link_names_giving_history": {
      const args = z.strictObject(selector).parse(body);
      assert.isDefined(db.linkNamesGivingHistory);

      return await db.linkNamesGivingHistory(args.p_selector);
    }

    case "begin_login_confirmation": {
      const args = z
        .strictObject({
          ...landing,
          p_recipient_user_id: text,
          p_lease_token: text,
        })
        .parse(body);

      assert.isDefined(db.beginLoginConfirmation);

      return await db.beginLoginConfirmation(
        landingKey(args),
        args.p_recipient_user_id,
        args.p_lease_token,
      );
    }

    case "open_login_confirmation": {
      const args = landingSchema.parse(body);
      const row = await db.openLoginConfirmation?.(landingKey(args));

      if (row?.status === "busy") {
        return row;
      }

      return row
        ? {
            status: "retry",
            kind: row.kind,
            surface: row.surface,
            recipient_user_id: row.recipientUserId,
            sealed_credential: row.sealed.toString("base64"),
          }
        : { status: "refused" };
    }

    case "reset_unconfirmed_login": {
      const args = z.strictObject(user).parse(body);
      assert.isDefined(db.resetUnconfirmedLogin);

      return await db.resetUnconfirmedLogin(args.p_user_id);
    }

    case "reserve_login_finish": {
      const args = z.strictObject(user).parse(body);
      assert.isDefined(db.reserveLoginFinish);

      return await db.reserveLoginFinish(args.p_user_id);
    }

    case "issue_account_claim_link": {
      const args = z
        .strictObject({
          ...credential,
          ...user,
          p_site_id: text,
          p_token_sha256: bytea,
        })
        .parse(body);

      assert.isDefined(db.issueAccountClaimLink);

      const row = await db.issueAccountClaimLink({
        site: args.p_site_id,
        userId: args.p_user_id,
        selector: args.p_selector,
        verifierDigest: args.p_verifier_digest,
        sealedCredential: args.p_sealed_credential,
        tokenSha256: args.p_token_sha256,
      });

      return { ...issued(row), email: row?.email };
    }

    case "issue_invitation_link": {
      const args = z
        .strictObject({
          ...credential,
          ...recipient,
          p_invitation_selector: text,
        })
        .parse(body);

      assert.isDefined(db.issueInvitationLink);

      return issued(
        await db.issueInvitationLink({
          invitationSelector: args.p_invitation_selector,
          surface: args.p_surface,
          recipientUserId: args.p_recipient_user_id,
          recipientEmail: args.p_recipient_email,
          selector: args.p_selector,
          verifierDigest: args.p_verifier_digest,
          sealedCredential: args.p_sealed_credential,
          lifetimeSeconds: args.p_lifetime_seconds,
        }),
      );
    }

    case "issue_address_change": {
      const args = z
        .strictObject({
          ...user,
          p_membership_id: text,
          p_surface: surface,
          p_current_email: text,
          p_new_email: text,
          p_current_selector: text,
          p_current_verifier_digest: bytea,
          p_current_sealed: bytea,
          p_new_selector: text,
          p_new_verifier_digest: bytea,
          p_new_sealed: bytea,
          p_lifetime_seconds: z.int(),
          p_deliver_new: z.boolean(),
          p_expected_epoch: z.int(),
        })
        .parse(body);

      assert.isDefined(db.issueAddressChange);

      const row = await db.issueAddressChange({
        membershipId: args.p_membership_id,
        surface: args.p_surface,
        userId: args.p_user_id,
        currentEmail: args.p_current_email,
        newEmail: args.p_new_email,
        current: {
          selector: args.p_current_selector,
          verifierDigest: args.p_current_verifier_digest,
          sealed: args.p_current_sealed,
        },
        fresh: {
          selector: args.p_new_selector,
          verifierDigest: args.p_new_verifier_digest,
          sealed: args.p_new_sealed,
        },
        lifetimeSeconds: args.p_lifetime_seconds,
        deliverNew: args.p_deliver_new,
        expectedEpoch: args.p_expected_epoch,
      });

      return { ...issued(row), deliver_new: row?.deliverNew };
    }

    case "end_unsent_protected_link": {
      const args = z.strictObject(link).parse(body);
      assert.isDefined(db.endUnsentProtectedLink);

      return {
        ended: await db.endUnsentProtectedLink(
          args.p_selector,
          args.p_verifier_digest,
        ),
      };
    }

    case "login_link_epoch": {
      const args = z.strictObject(user).parse(body);
      assert.isDefined(db.readLoginLinkEpoch);

      return await db.readLoginLinkEpoch(args.p_user_id);
    }

    case "advance_login_link_epoch": {
      const args = z.strictObject(user).parse(body);
      assert.isDefined(db.advanceLoginLinkEpoch);
      await db.advanceLoginLinkEpoch(args.p_user_id);

      return null;
    }

    case "protected_link_origin": {
      const args = z.strictObject(selector).parse(body);
      assert.isDefined(db.readProtectedLinkOrigin);
      const row = await db.readProtectedLinkOrigin(args.p_selector);

      return row === null
        ? []
        : [{ tenant_id: row.tenantId, host: row.host, surface: row.surface }];
    }

    case "redeem_sign_in": {
      const args = z
        .strictObject({
          p_expected_tenant_id: text,
          p_selector: text,
          p_verifier_digest: bytea,
          p_code_digest: z.null(),
          p_landing_digest: bytea.nullable(),
        })
        .parse(body);

      assert.isDefined(db.redeemSignIn);

      return await db.redeemSignIn({
        tenantId: args.p_expected_tenant_id,
        selector: args.p_selector,
        proof: { kind: "link", digest: args.p_verifier_digest },
        landingDigest: args.p_landing_digest,
      });
    }

    case "press_protected_link": {
      const args = z
        .strictObject({
          ...link,
          p_surface: surface,
          p_name_generation: z.int(),
          p_existing_landing_digest: bytea.nullable(),
          p_new_landing_digest: bytea,
          p_landing_sealed: bytea.nullable(),
        })
        .parse(body);

      assert.isDefined(db.pressProtectedLink);

      const row = await db.pressProtectedLink({
        selector: args.p_selector,
        surface: args.p_surface,
        verifierDigest: args.p_verifier_digest,
        nameGeneration: args.p_name_generation,
        existingLandingDigest: args.p_existing_landing_digest,
        newLandingDigest: args.p_new_landing_digest,
        landingSealed: args.p_landing_sealed,
      });

      if (row.status === "refused" || row.status === "replayed") {
        return row;
      }

      return {
        status: row.status,
        kind: row.kind,
        surface: row.surface,
        recipient_user_id:
          "recipientUserId" in row ? row.recipientUserId : null,
        ...(row.status === "sealable"
          ? { sealed_credential: row.sealed.toString("base64") }
          : { landing_seconds: row.landingSeconds }),
      };
    }

    case "read_protected_landing": {
      const args = landingSchema.parse(body);
      assert.isDefined(db.readProtectedLanding);

      return await db.readProtectedLanding(landingKey(args));
    }

    case "open_protected_landing": {
      const args = z.strictObject(opening).parse(body);
      assert.isDefined(db.openProtectedLanding);
      const row = await db.openProtectedLanding(landingKey(args), args.p_kind);

      if (row.status === "busy" || row.status === "retry") {
        throw new Error(
          "Only open_login_confirmation returns a signup status.",
        );
      }

      if (row.status === "refused") {
        return row;
      }

      return {
        status: row.status,
        recipient_user_id: row.recipientUserId,
        sealed_credential:
          "sealed" in row ? row.sealed.toString("base64") : undefined,
        awaits_confirmation:
          "awaitsConfirmation" in row && row.awaitsConfirmation,
      };
    }

    case "confirm_protected_landing": {
      const args = z.strictObject(confirmation).parse(body);
      assert.isDefined(db.confirmProtectedLanding);

      const ok = await db.confirmProtectedLanding(
        landingKey(args),
        args.p_kind,
        args.p_recipient_user_id,
      );

      return { status: ok ? "opened" : "refused" };
    }

    case "consume_protected_landing": {
      const args = z.strictObject(confirmation).parse(body);
      assert.isDefined(db.consumeProtectedLanding);

      const ok = await db.consumeProtectedLanding(
        landingKey(args),
        args.p_kind,
        args.p_recipient_user_id,
      );

      return { status: ok ? "landed" : "refused" };
    }

    case "stash_protected_landing_session": {
      const args = z
        .strictObject({ ...confirmation, p_sealed_session: bytea })
        .parse(body);

      assert.isDefined(db.stashProtectedLandingSession);

      const ok = await db.stashProtectedLandingSession(
        landingKey(args),
        args.p_kind,
        args.p_recipient_user_id,
        args.p_sealed_session,
      );

      return { status: ok ? "stashed" : "refused" };
    }

    case "record_address_change": {
      const args = z.strictObject(address).parse(body);
      assert.isDefined(db.recordAddressChange);

      const row = await db.recordAddressChange(
        landingKey(args),
        args.p_kind,
        args.p_recipient_user_id,
      );

      return row.status === "ready"
        ? {
            status: row.status,
            request_id: row.requestId,
            new_email: row.newEmail,
            old_email: row.oldEmail,
          }
        : row;
    }

    case "finish_address_change": {
      const args = z
        .strictObject({
          ...address,
          p_request_id: text,
          p_applied: z.boolean(),
        })
        .parse(body);

      assert.isDefined(db.finishAddressChange);

      return {
        status: await db.finishAddressChange(
          landingKey(args),
          args.p_kind,
          args.p_recipient_user_id,
          args.p_request_id,
          args.p_applied,
        ),
      };
    }

    default: {
      throw new Error("Unexpected protected link RPC");
    }
  }
}

export function stubIdentityRequests(
  db: Handlers,
  fallback: typeof fetch = offline,
  admin: "sender" | "clear" = "sender",
) {
  const prefix = `https://${admin}.example.test/rest/v1/rpc/`;
  const key = `fixture-${admin}-key`;
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      let operation = "identity request";

      try {
        const url = input instanceof Request ? input.url : String(input);

        if (
          !url.startsWith(prefix) ||
          url === `${prefix}mail_read_tenant_sender` ||
          url === `${prefix}clear_sign_in_account` ||
          url === `${prefix}reserve_sign_in_attempt` ||
          url === `${prefix}settle_sign_in_attempt`
        ) {
          return await fallback(input, init);
        }

        const request = new Request(input, init);
        assert.equal(request.method, "POST");
        assert.equal(request.headers.get("apikey"), key);
        assert.equal(request.headers.get("authorization"), `Bearer ${key}`);
        operation = url.slice(prefix.length);
        const result = await answer(operation, await request.json(), db);
        assert.isDefined(result);

        return result === null
          ? new Response(null, { status: 204 })
          : Response.json(result);
      } catch (error) {
        if (error instanceof ExpectedOutageError) {
          if (operation === "identity request") {
            throw error;
          }

          return Response.json(
            { message: "fixture unavailable" },
            { status: 500 },
          );
        }

        unexpected.push(operation);
        throw error;
      }
    },
  );
}
