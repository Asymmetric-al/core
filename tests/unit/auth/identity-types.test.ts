import { readdirSync, readFileSync } from "node:fs";

import { assert, describe, expect, expectTypeOf, it } from "vitest";

import type { ClaimPageState } from "../../../packages/api/src/auth/account-claim-request";
import type { ProviderToken } from "../../../packages/api/src/auth/auth-links";
import { landingToken } from "../../../packages/api/src/auth/landing-token";
import type { LandingToken } from "../../../packages/api/src/auth/landing-token";
import { doorwayProducer } from "../../../packages/api/src/auth/doorway-producers";
import type {
  LandedPerson,
  PasswordLanding,
} from "../../../packages/api/src/auth/doorway-password";
import type {
  issuanceLeaseKey,
  issuanceLimitKeys,
  mailboxKey,
  passwordLimitKey,
  signInMailKeys,
} from "../../../packages/api/src/auth/issuance-keys";
import type { LinkRequest } from "../../../packages/api/src/auth/link-request";
import type { checkCurrentPassword } from "../../../packages/api/src/auth/password";
import type { SignedInPerson } from "../../../packages/api/src/auth/signed-in-person";
import type {
  authMailConsent,
  AuthMailPurpose,
  AuthMailRequest,
} from "../../../packages/api/src/identity/auth-mail-store";
import { LINK_KINDS } from "../../../packages/api/src/identity/protected-links";
import type {
  LinkKind,
  LoginAnchor,
  reserveDonorLogin,
  SignInProof,
} from "../../../packages/api/src/identity/protected-links";
import { providerAddressOf } from "../../../packages/auth/login-mailbox";
import type {
  MailAddress,
  ProviderAddress,
} from "../../../packages/auth/login-mailbox";

const MIGRATIONS = new URL("../../../supabase/migrations/", import.meta.url);

function kindsTheDatabaseMails(): string[] {
  const bodies = readdirSync(MIGRATIONS)
    .filter((name) => /^\d+_.*\.sql$/.test(name))
    .toSorted()
    .flatMap((name) => [
      ...readFileSync(new URL(name, MIGRATIONS), "utf-8").matchAll(
        /^CREATE (?:OR REPLACE )?FUNCTION public\.mail_link_source_id\([\s\S]*?^\$\$;/gm,
      ),
    ]);

  const body = bodies.at(-1)?.[0];
  assert.isDefined(body);

  const invitation = /p_kind='(\w+)'/.exec(body)?.[1];
  const listed = /p_kind IN \(([^)]+)\)/.exec(body)?.[1];
  assert.isDefined(invitation);
  assert.isDefined(listed);

  return [
    invitation,
    ...[...listed.matchAll(/'(\w+)'/g)].map(([, kind]) => String(kind)),
  ];
}

describe("the address the auth server knows a login by", () => {
  it("is refused wherever a person's mailbox is counted, held, asked for consent or mailed", () => {
    expectTypeOf<string>().toExtend<MailAddress>();
    expectTypeOf<ProviderAddress>().not.toExtend<MailAddress>();

    expectTypeOf<ProviderAddress>().not.toExtend<
      Parameters<typeof issuanceLimitKeys>[1]
    >();
    expectTypeOf<ProviderAddress>().not.toExtend<
      Parameters<typeof issuanceLeaseKey>[2]
    >();
    expectTypeOf<ProviderAddress>().not.toExtend<
      Parameters<typeof mailboxKey>[1]
    >();
    expectTypeOf<ProviderAddress>().not.toExtend<
      Parameters<typeof passwordLimitKey>[1]
    >();
    expectTypeOf<ProviderAddress>().not.toExtend<
      Parameters<typeof signInMailKeys>[1]
    >();
    expectTypeOf<ProviderAddress>().not.toExtend<
      Parameters<typeof authMailConsent>[0]["email"]
    >();
    expectTypeOf<ProviderAddress>().not.toExtend<
      Parameters<typeof reserveDonorLogin>[1]
    >();
    expectTypeOf<ProviderAddress>().not.toExtend<
      AuthMailRequest["recipient"]["email"]
    >();
    expectTypeOf<ProviderAddress>().not.toExtend<LinkRequest["email"]>();
    expectTypeOf<ProviderAddress>().not.toExtend<SignedInPerson["email"]>();
    expectTypeOf<ProviderAddress>().not.toExtend<LandedPerson["mailbox"]>();
    expectTypeOf<ProviderAddress>().not.toExtend<
      Parameters<typeof checkCurrentPassword>[1]["mailbox"]
    >();
  });

  it("is the only address a password check hands to the auth server", () => {
    type Checked = Parameters<typeof checkCurrentPassword>[1]["loginAddress"];

    expectTypeOf<Checked>().toEqualTypeOf<ProviderAddress>();
    expectTypeOf<LandedPerson["loginAddress"]>().toEqualTypeOf<Checked>();
    expectTypeOf<ProviderToken["email"]>().toEqualTypeOf<Checked>();
    expectTypeOf<string>().not.toExtend<Checked>();
    expectTypeOf<MailAddress>().not.toExtend<Checked>();
  });

  it("keeps its text, and is absent when the login has none", () => {
    expect(providerAddressOf({ email: "staff@example.test" })).toBe(
      "staff@example.test",
    );
    expect(providerAddressOf({ email: "" })).toBeNull();
    expect(providerAddressOf({})).toBeNull();
  });
});

describe("one of two", () => {
  it("is one kind and one value for the proof of a sign-in", () => {
    expectTypeOf<SignInProof>().toEqualTypeOf<{
      readonly kind: "link" | "code";
      readonly digest: Buffer;
    }>();
  });

  it("is one named place for a login, never neither", () => {
    expectTypeOf<LoginAnchor["kind"]>().toEqualTypeOf<
      "site" | "sign_in_link"
    >();
    expectTypeOf<object>().not.toExtend<LoginAnchor>();
    expectTypeOf<{
      kind: "site";
      selector: string;
    }>().not.toExtend<LoginAnchor>();
  });

  it("keeps an unavailable claim page apart from every answer that sends the person elsewhere", () => {
    expectTypeOf<ClaimPageState>().toEqualTypeOf<
      "signed_out" | "no_site" | "linked" | "claim" | "unavailable"
    >();
  });
});

describe("the token a landing spends", () => {
  it("cannot be confused with an outage, whatever its text", () => {
    type Answer = Awaited<ReturnType<PasswordLanding["tokenOf"]>>;

    expectTypeOf<Answer>().toEqualTypeOf<LandingToken>();
    expectTypeOf<string>().not.toExtend<Answer>();

    const email = providerAddressOf({ email: "donor@example.test" });
    assert.isNotNull(email);

    expect(
      landingToken({
        userId: "person",
        email,
        tokenHash: "unavailable",
        verificationType: "signup",
      }),
    ).toEqual({ status: "ready", tokenHash: "unavailable" });
    expect(landingToken("unavailable")).toEqual({ status: "unavailable" });
    expect(landingToken(null)).toEqual({ status: "refused" });
  });
});

describe("what a mailed link can be for", () => {
  it("is the list the database finds a mail's link by", () => {
    expect([...LINK_KINDS].toSorted()).toEqual(
      kindsTheDatabaseMails().toSorted(),
    );
  });

  it("has a producer for each kind, and sign-in alone its own handler", () => {
    expect(
      LINK_KINDS.filter((kind) => doorwayProducer(kind)?.kind !== kind),
    ).toEqual(["sign_in"]);
  });

  it.each(["claim_probe", "toString", "__proto__", ""])(
    "opens nothing for a kind Core does not know: %j",
    (kind) => {
      expect(doorwayProducer(kind)).toBeUndefined();
    },
  );

  it("names the mail of each kind", () => {
    expectTypeOf<`auth_${LinkKind}`>().toExtend<AuthMailPurpose>();
    expectTypeOf<Exclude<AuthMailPurpose, `auth_${LinkKind}`>>().toEqualTypeOf<
      "auth_address_changed" | "auth_account_address" | "auth_account_closure"
    >();
  });
});
