import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";

import { createSignInVisit } from "./sign-in-visit";
import type { Browser } from "./sign-in-visit";
import { HOST_A, PASSWORD, TENANT_A } from "./sign-in-world";
import type { RpcBody } from "./sign-in-world";
import { ADDRESS_CHANGE_CREDENTIAL } from "../../../packages/api/src/auth/email-change-request";
import {
  newLinkSecrets,
  sealWithVerifier,
  verifierDigest,
} from "../../../packages/api/src/auth/link-seal";
import type { Json } from "../../../packages/database/types";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-sender-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://core.example.test");
});

const EMAIL = "donor@example.test";
const SURFACE = "donor_account";
const ASSIGNMENT = "2a2b2c2d-2e2f-4a3b-8c4d-5e6f7a8b9c0d";

const LINKS = [
  {
    kind: "account_claim",
    credential: "t".repeat(43),
    step: "claim",
    status: 303,
    used: "redeem_account_claim",
  },
  {
    kind: "monthly_gift_proof",
    credential: "t".repeat(43),
    step: "prove",
    status: 303,
    used: "redeem_recurring_proof",
  },
  {
    kind: "address_change_new",
    credential: ADDRESS_CHANGE_CREDENTIAL,
    step: "confirm",
    status: 200,
    used: "record_address_change",
  },
] as const;

let visit: ReturnType<typeof createSignInVisit>;
let browser: Browser;

const base64OfHex = (value: unknown) =>
  Buffer.from(z.string().parse(value).slice(2), "hex").toString("base64");

function mailLink(
  { kind, credential }: (typeof LINKS)[number],
  recipient: string,
) {
  const { selector, verifier } = newLinkSecrets();
  const { answers } = visit.world;
  const link = { kind, surface: SURFACE };
  const known = `\\x${verifierDigest(selector, verifier).toString("hex")}`;
  let landing: { digest: unknown; sealed: string } | null = null;

  const sealed = sealWithVerifier(credential, verifier, {
    tenantId: TENANT_A,
    nameGeneration: 0,
    surface: SURFACE,
    kind,
    selector,
  });

  answers.set("protected_link_origin", () => [
    { tenant_id: TENANT_A, host: HOST_A, surface: SURFACE },
  ]);
  answers.set("press_protected_link", (body) => {
    if (body.p_selector !== selector || body.p_verifier_digest !== known) {
      return { status: "refused" };
    }

    if (body.p_landing_sealed === null) {
      return {
        ...link,
        status: "sealable",
        sealed_credential: sealed.toString("base64"),
        recipient_user_id: recipient,
      };
    }

    landing = {
      digest: body.p_new_landing_digest,
      sealed: base64OfHex(body.p_landing_sealed),
    };

    return { ...link, status: "redeemed", landing_seconds: 600 };
  });

  const ofLanding = (answer: () => Json) => (body: RpcBody) =>
    landing !== null && body.p_landing_digest === landing.digest
      ? answer()
      : { status: "refused" };

  answers.set(
    "read_protected_landing",
    ofLanding(() => ({ ...link, status: "live", state: "redeemed" })),
  );
  answers.set(
    "open_protected_landing",
    ofLanding(() => ({
      status: "sealed",
      recipient_user_id: recipient,
      sealed_credential: landing?.sealed,
      awaits_confirmation: false,
    })),
  );
  answers.set(
    "confirm_protected_landing",
    ofLanding(() => ({ status: "opened" })),
  );
  answers.set(
    "consume_protected_landing",
    ofLanding(() => ({ status: "landed" })),
  );
  answers.set("current_user_assignments", () => [
    {
      id: ASSIGNMENT,
      user_id: recipient,
      tenant_id: TENANT_A,
      role: "donor",
      staff_role: null,
      is_tenant_admin: false,
      updated_at: "2026-12-26T00:00:00Z",
    },
  ]);
  answers.set("redeem_recurring_proof", () => ({ status: "proven" }));
  answers.set(
    "record_address_change",
    ofLanding(() => ({ status: "waiting" })),
  );

  return { selector, verifier };
}

beforeEach(() => {
  visit = createSignInVisit();
  visit.install();
  browser = new Map();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
  await visit.settle();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a mailed link that needs its account, opened while signed out (AL-2671)", () => {
  it.each(LINKS)(
    "$kind: leads to the plain sign-in page, and the mail's link then finishes",
    async (link) => {
      const { id } = visit.world.addLogin(EMAIL);
      visit.world.members.add(`${TENANT_A}|${EMAIL}`);
      const mail = mailLink(link, id);

      const signedOut = await visit.pressLink(mail, { browser });
      expect(signedOut.status).toBe(401);
      const page = await signedOut.text();
      expect(page).toMatch(/open the link (?:in|from) your e-?mail again/);
      const [, way] = /<a href="([^"]+)">Sign in<\/a>/.exec(page) ?? [];
      assert.isDefined(way);
      expect(way).toBe("/login");
      expect(browser.has("asym_landing")).toBe(false);
      expect(browser.has("doorway-landing")).toBe(false);

      const signedIn = await visit.enterPassword(EMAIL, PASSWORD, { browser });
      expect(signedIn.status).toBe(200);

      const opened = await visit.pressLink(mail, { browser });
      expect(opened.status).toBe(200);
      await expect(opened.text()).resolves.toContain(
        `name="step" value="${link.step}"`,
      );
      expect(visit.world.calls).not.toContain(link.used);

      const done = await visit.submitStep(
        mail.selector,
        { step: link.step },
        { browser },
      );

      expect(done.status).toBe(link.status);
      expect(visit.world.calls).toContain(link.used);
    },
  );
});
