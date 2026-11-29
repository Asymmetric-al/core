import { beforeEach, describe, expect, it, vi } from "vitest";

const admin = vi.hoisted(() => ({
  calls: [] as Array<[string, Record<string, unknown>]>,
  answer: null as unknown,
  error: null as unknown,
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: () => ({
    client: {
      rpc: async (name: string, args: Record<string, unknown>) => {
        admin.calls.push([name, args]);
        return { data: admin.answer, error: admin.error };
      },
    },
  }),
}));

import {
  admitRecoveryRecipient,
  confirmProtectedLanding,
  consumeProtectedLanding,
  openProtectedLanding,
  ProtectedLinksUnavailableError,
  readProtectedLanding,
  redeemProtectedLink,
  releaseLinkIssuanceLease,
  sealProtectedLanding,
  takeLinkIssuanceLease,
} from "../../../packages/api/src/identity/protected-links";

const SELECTOR = "s".repeat(43);
const LANDING = Buffer.alloc(32, 7);
const FRESH = Buffer.alloc(32, 9);
const hex = (bytes: Buffer) => `\\x${bytes.toString("hex")}`;
const KEY = {
  selector: SELECTOR,
  surface: "staff" as const,
  landingDigest: LANDING,
  nameGeneration: 7,
};
const LANDING_ARGS = {
  p_selector: SELECTOR,
  p_surface: "staff",
  p_landing_digest: hex(LANDING),
  p_name_generation: 7,
};

beforeEach(() => {
  admin.calls = [];
  admin.answer = null;
  admin.error = null;
});

describe("AL-2671 N4 2a fix round: every protected-link call names the selector and surface, and a redemption carries the browser's landing apart from the fresh one", () => {
  it("redeems with the landing the browser held kept apart from the one the server minted (F2, F3)", async () => {
    admin.answer = { status: "replayed" };
    await redeemProtectedLink({
      selector: SELECTOR,
      surface: "staff",
      verifierDigest: Buffer.alloc(32, 1),
      nameGeneration: 7,
      existingLandingDigest: LANDING,
      newLandingDigest: FRESH,
    });
    await redeemProtectedLink({
      selector: SELECTOR,
      surface: "missionary",
      verifierDigest: Buffer.alloc(32, 1),
      nameGeneration: 7,
      existingLandingDigest: null,
      newLandingDigest: FRESH,
    });
    expect(admin.calls).toEqual([
      [
        "redeem_protected_link",
        {
          p_selector: SELECTOR,
          p_surface: "staff",
          p_verifier_digest: hex(Buffer.alloc(32, 1)),
          p_name_generation: 7,
          p_existing_landing_digest: hex(LANDING),
          p_new_landing_digest: hex(FRESH),
        },
      ],
      [
        "redeem_protected_link",
        {
          p_selector: SELECTOR,
          p_surface: "missionary",
          p_verifier_digest: hex(Buffer.alloc(32, 1)),
          p_name_generation: 7,
          p_existing_landing_digest: null,
          p_new_landing_digest: hex(FRESH),
        },
      ],
    ]);
  });

  it("names the selector, surface, landing and generation on every landing call (F2, F3)", async () => {
    admin.answer = { status: "refused" };
    await sealProtectedLanding(KEY, Buffer.from("sealed"));
    await readProtectedLanding(KEY);
    await openProtectedLanding(KEY, "recovery");
    await confirmProtectedLanding(KEY, "recovery", "user-1");
    await consumeProtectedLanding(KEY, "recovery", "user-1");
    expect(admin.calls).toEqual([
      [
        "seal_protected_landing",
        { ...LANDING_ARGS, p_sealed_credential: hex(Buffer.from("sealed")) },
      ],
      ["read_protected_landing", LANDING_ARGS],
      ["open_protected_landing", { ...LANDING_ARGS, p_kind: "recovery" }],
      [
        "confirm_protected_landing",
        { ...LANDING_ARGS, p_kind: "recovery", p_recipient_user_id: "user-1" },
      ],
      [
        "consume_protected_landing",
        { ...LANDING_ARGS, p_kind: "recovery", p_recipient_user_id: "user-1" },
      ],
    ]);
  });

  it("reads an opening that keeps its seal, an open landing, and a confirmation (F4)", async () => {
    admin.answer = {
      status: "sealed",
      recipient_user_id: "user-1",
      sealed_credential: Buffer.from("sealed").toString("base64"),
    };
    const sealed = await openProtectedLanding(KEY, "recovery");
    expect(sealed).toMatchObject({
      status: "sealed",
      recipientUserId: "user-1",
    });
    expect(
      sealed.status === "sealed" && sealed.sealed.equals(Buffer.from("sealed")),
    ).toBe(true);
    admin.answer = { status: "open", recipient_user_id: "user-1" };
    expect(await openProtectedLanding(KEY, "recovery")).toEqual({
      status: "open",
      recipientUserId: "user-1",
    });
    admin.answer = { status: "sealed", recipient_user_id: "user-1" };
    await expect(openProtectedLanding(KEY, "recovery")).rejects.toBeInstanceOf(
      ProtectedLinksUnavailableError,
    );
    admin.answer = { status: "opened" };
    expect(await confirmProtectedLanding(KEY, "recovery", "user-1")).toBe(true);
    admin.answer = { status: "refused" };
    expect(await confirmProtectedLanding(KEY, "recovery", "user-1")).toBe(
      false,
    );
  });

  it("asks whether a recovery recipient is admitted, and answers only true as admitted (F1)", async () => {
    admin.answer = true;
    expect(await admitRecoveryRecipient(7, "ada@example.test")).toBe(true);
    admin.answer = false;
    expect(await admitRecoveryRecipient(7, "ada@example.test")).toBe(false);
    admin.answer = "true";
    expect(await admitRecoveryRecipient(7, "ada@example.test")).toBe(false);
    expect(admin.calls[0]).toEqual([
      "admit_recovery_recipient",
      { p_name_generation: 7, p_email: "ada@example.test" },
    ]);
    admin.error = { message: "down" };
    await expect(
      admitRecoveryRecipient(7, "ada@example.test"),
    ).rejects.toBeInstanceOf(ProtectedLinksUnavailableError);
  });

  it("takes a login's issuance lease and releases it with its own token (F6)", async () => {
    const token = "6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
    admin.answer = token;
    expect(await takeLinkIssuanceLease("ada@example.test")).toBe(token);
    admin.answer = null;
    expect(await takeLinkIssuanceLease("ada@example.test")).toBeNull();
    admin.answer = "not-a-token";
    await expect(
      takeLinkIssuanceLease("ada@example.test"),
    ).rejects.toBeInstanceOf(ProtectedLinksUnavailableError);
    admin.answer = null;
    await releaseLinkIssuanceLease("ada@example.test", token);
    expect(admin.calls.at(-1)).toEqual([
      "release_link_issuance_lease",
      { p_account: "ada@example.test", p_token: token },
    ]);
  });
});
