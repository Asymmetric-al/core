import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  admitLinkRecipient,
  beginLoginConfirmation,
  openLoginConfirmation,
  confirmProtectedLanding,
  consumeProtectedLanding,
  extendLinkIssuanceLease,
  finishAddressChange,
  issueAddressChange,
  recordAddressChange,
  issueInvitationLink,
  openProtectedLanding,
  pressProtectedLink,
  ProtectedLinksUnavailableError,
  readDonorAccountAddresses,
  readLoginLinkEpoch,
  readOrganizationAccount,
  readOrganizationAccountSite,
  readProtectedLanding,
  readProtectedLinkOrigin,
  readSoleRecoveryAssignment,
  redeemProtectedLink,
  releaseLinkIssuanceLease,
  reserveLoginFinish,
  resetUnconfirmedLogin,
  sealProtectedLanding,
  stashProtectedLandingSession,
  takeLinkIssuanceLease,
} from "../../../packages/api/src/identity/protected-links";

vi.hoisted(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://links.example.test");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "links-fixture");
});

interface RpcFixture {
  calls: [string, unknown][];
  answer: object | string | number | boolean | null;
  error: { message: string } | null;
}

const admin: RpcFixture = { calls: [], answer: null, error: null };
const unexpected: string[] = [];

const procedures = new Set([
  "redeem_protected_link",
  "seal_protected_landing",
  "read_protected_landing",
  "open_protected_landing",
  "begin_login_confirmation",
  "open_login_confirmation",
  "confirm_protected_landing",
  "consume_protected_landing",
  "sole_recovery_membership",
  "organization_account_membership",
  "organization_account_site",
  "donor_account_addresses",
  "protected_link_origin",
  "take_link_issuance_lease",
  "release_link_issuance_lease",
  "reserve_login_finish",
  "reset_unconfirmed_login",
  "press_protected_link",
  "stash_protected_landing_session",
  "admit_membership_link_recipient",
  "admit_site_link_recipient",
  "admit_invitation_link_recipient",
  "extend_link_issuance_lease",
  "issue_invitation_link",
  "issue_address_change",
  "login_link_epoch",
  "record_address_change",
  "finish_address_change",
]);

async function transport(input: RequestInfo | URL, init?: RequestInit) {
  const request = new Request(input, init);
  const url = new URL(request.url);
  const name = url.pathname.slice("/rest/v1/rpc/".length);

  if (
    request.method !== "POST" ||
    !procedures.has(name) ||
    request.url !== `https://links.example.test/rest/v1/rpc/${name}` ||
    request.headers.get("apikey") !== "links-fixture" ||
    request.headers.get("authorization") !== "Bearer links-fixture"
  ) {
    unexpected.push(`${request.method} ${request.url}`);
    throw new Error("Unexpected protected link request");
  }

  const args: unknown = await request.json();
  admin.calls.push([name, args]);

  return admin.error
    ? Response.json(admin.error, { status: 400 })
    : Response.json(admin.answer);
}

afterEach(() => {
  vi.unstubAllGlobals();
  assert.deepEqual(unexpected.splice(0), []);
});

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
  vi.stubGlobal("fetch", transport);
  admin.calls = [];
  admin.answer = null;
  admin.error = null;
});

describe("AL-2671 N4 2a fix round: every protected-link call names the selector and surface, and a redemption carries the browser's landing apart from the fresh one", () => {
  it("asks another form to wait without giving it a login or a credential", async () => {
    admin.answer = {
      status: "busy",
      surface: KEY.surface,
      kind: "invitation",
    };
    await expect(openLoginConfirmation(KEY)).resolves.toEqual(admin.answer);
    await expect(
      openLoginConfirmation({ ...KEY, surface: "missionary" }),
    ).rejects.toBeInstanceOf(ProtectedLinksUnavailableError);
  });

  it("opens a freshly bound invitation without looking for a previous confirmation", async () => {
    const sealed = Buffer.from("invitation");
    admin.answer = {
      status: "sealed",
      recipient_user_id: "user-1",
      sealed_credential: sealed.toString("base64"),
      awaits_confirmation: false,
    };
    await expect(
      openProtectedLanding(KEY, "invitation", "fresh"),
    ).resolves.toEqual({
      status: "sealed",
      recipientUserId: "user-1",
      sealed,
      awaitsConfirmation: false,
    });
    expect(admin.calls).toEqual([
      ["open_protected_landing", { ...LANDING_ARGS, p_kind: "invitation" }],
    ]);
  });

  it("keeps the exact landing and live reservation on a new login retry", async () => {
    admin.answer = true;
    await expect(
      beginLoginConfirmation(KEY, "user-1", "lease-1"),
    ).resolves.toBe(true);
    const sealed = Buffer.from("sealed");
    admin.answer = {
      status: "retry",
      surface: KEY.surface,
      kind: "invitation",
      recipient_user_id: "user-1",
      sealed_credential: sealed.toString("base64"),
    };
    await expect(openLoginConfirmation(KEY)).resolves.toEqual({
      status: "retry",
      surface: KEY.surface,
      kind: "invitation",
      recipientUserId: "user-1",
      sealed,
    });
    expect(admin.calls).toEqual([
      [
        "begin_login_confirmation",
        {
          ...LANDING_ARGS,
          p_recipient_user_id: "user-1",
          p_lease_token: "lease-1",
        },
      ],
      ["open_login_confirmation", LANDING_ARGS],
    ]);
    await expect(
      openLoginConfirmation({ ...KEY, surface: "missionary" }),
    ).rejects.toThrow(ProtectedLinksUnavailableError);
    await expect(
      openProtectedLanding(
        { ...KEY, resumingConfirmation: true },
        "registration",
      ),
    ).resolves.toEqual({ status: "refused" });
  });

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
    await expect(openProtectedLanding(KEY, "recovery")).resolves.toEqual({
      status: "open",
      recipientUserId: "user-1",
    });
    admin.answer = { status: "sealed", recipient_user_id: "user-1" };
    await expect(openProtectedLanding(KEY, "recovery")).rejects.toBeInstanceOf(
      ProtectedLinksUnavailableError,
    );
    admin.answer = { status: "opened" };
    await expect(
      confirmProtectedLanding(KEY, "recovery", "user-1"),
    ).resolves.toBe(true);
    admin.answer = { status: "refused" };
    await expect(
      confirmProtectedLanding(KEY, "recovery", "user-1"),
    ).resolves.toBe(false);
  });

  it("reads the account an address has at one organization and that organization's Site, or none", async () => {
    const tenant = "00000000-0000-4000-8000-00000000000b";
    const found = "b0b0b0b0-0000-4000-8000-0000000000b1";

    for (const [answer, expected] of [
      [found, found],
      [null, null],
      ["not an id", null],
    ] as const) {
      admin.answer = answer;
      await expect(
        readOrganizationAccount(tenant, "ada@example.test"),
      ).resolves.toBe(expected);
      await expect(readOrganizationAccountSite(tenant)).resolves.toBe(expected);
    }

    expect(admin.calls.slice(0, 2)).toEqual([
      [
        "organization_account_membership",
        { p_tenant_id: tenant, p_email: "ada@example.test" },
      ],
      ["organization_account_site", { p_tenant_id: tenant }],
    ]);
    admin.error = { message: "down" };
    await expect(
      readOrganizationAccount(tenant, "ada@example.test"),
    ).rejects.toBeInstanceOf(ProtectedLinksUnavailableError);
  });

  it("reads the donor accounts of an address with the login's own address, or none, and fails closed on any other answer", async () => {
    const row = {
      tenant_id: "00000000-0000-4000-8000-00000000000b",
      membership_id: "b0b0b0b0-0000-4000-8000-0000000000b1",
      user_id: "6b2a1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d",
      email: "ada@example.test",
      host: "hope.account.example.test",
    };

    admin.answer = [row];
    await expect(
      readDonorAccountAddresses("Ada@example.test"),
    ).resolves.toEqual([
      {
        tenantId: row.tenant_id,
        membershipId: row.membership_id,
        userId: row.user_id,
        email: row.email,
        host: row.host,
      },
    ]);
    expect(admin.calls).toEqual([
      ["donor_account_addresses", { p_email: "Ada@example.test" }],
    ]);

    admin.answer = [];
    await expect(readDonorAccountAddresses("x@example.test")).resolves.toEqual(
      [],
    );

    for (const answer of [null, "x", [{ ...row, host: "" }]]) {
      admin.answer = answer;
      await expect(
        readDonorAccountAddresses("ada@example.test"),
      ).rejects.toBeInstanceOf(ProtectedLinksUnavailableError);
    }
  });

  it("reads the sole recovery assignment of an address, or none, and fails closed on any other answer", async () => {
    const membership = "b0b0b0b0-0000-4000-8000-0000000000b1";
    const tenant = "00000000-0000-4000-8000-00000000000b";
    admin.answer = [{ membership_id: membership, tenant_id: tenant }];
    await expect(
      readSoleRecoveryAssignment("ada@example.test"),
    ).resolves.toEqual({
      membershipId: membership,
      tenantId: tenant,
    });
    expect(admin.calls[0]).toEqual([
      "sole_recovery_membership",
      { p_email: "ada@example.test" },
    ]);
    admin.answer = [];
    await expect(
      readSoleRecoveryAssignment("ada@example.test"),
    ).resolves.toBeNull();

    for (const answer of [
      null,
      [{ membership_id: "x", tenant_id: tenant }],
      [
        { membership_id: membership, tenant_id: tenant },
        { membership_id: membership, tenant_id: tenant },
      ],
    ]) {
      admin.answer = answer;
      await expect(
        readSoleRecoveryAssignment("ada@example.test"),
      ).rejects.toBeInstanceOf(ProtectedLinksUnavailableError);
    }
  });

  it("reads a stored link's organization, Core host and surface for the doorway, or none", async () => {
    const tenant = "00000000-0000-4000-8000-00000000000a";
    admin.answer = [
      { tenant_id: tenant, host: "app.asymmetric.al", surface: "staff" },
    ];
    await expect(readProtectedLinkOrigin(SELECTOR)).resolves.toEqual({
      tenantId: tenant,
      host: "app.asymmetric.al",
      surface: "staff",
    });
    expect(admin.calls[0]).toEqual([
      "protected_link_origin",
      { p_selector: SELECTOR },
    ]);
    admin.answer = [];
    await expect(readProtectedLinkOrigin(SELECTOR)).resolves.toBeNull();
    admin.answer = [{ tenant_id: tenant, host: "x", surface: "website" }];
    await expect(readProtectedLinkOrigin(SELECTOR)).rejects.toBeInstanceOf(
      ProtectedLinksUnavailableError,
    );
  });

  it("takes a login's issuance lease and releases it with its own token (F6)", async () => {
    const token = "6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
    admin.answer = token;
    await expect(takeLinkIssuanceLease("ada@example.test")).resolves.toBe(
      token,
    );
    admin.answer = null;
    await expect(takeLinkIssuanceLease("ada@example.test")).resolves.toBeNull();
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

  it("reserves a login for the request that finishes it, and reads what a reset found (FR-114)", async () => {
    const lease = {
      account: "login-password:ada",
      token: "6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
    };

    for (const passwordChosen of [true, false, null]) {
      admin.answer = { ...lease, passwordChosen };
      await expect(reserveLoginFinish("ada")).resolves.toEqual(admin.answer);
    }

    for (const invalid of [lease, { ...lease, passwordChosen: "no" }]) {
      admin.answer = invalid;
      await expect(reserveLoginFinish("ada")).rejects.toBeInstanceOf(
        ProtectedLinksUnavailableError,
      );
    }

    admin.answer = null;
    await expect(reserveLoginFinish("ada")).resolves.toBeNull();
    admin.answer = { ...lease, passwordChosen: false, token: "not-a-token" };
    await expect(reserveLoginFinish("ada")).rejects.toBeInstanceOf(
      ProtectedLinksUnavailableError,
    );

    for (const found of [
      { state: "waiting", email: "ada@example.test" },
      { state: "confirmed" },
      { state: "unknown" },
    ]) {
      admin.answer = found;
      await expect(resetUnconfirmedLogin("ada")).resolves.toEqual(found);
    }

    for (const other of [null, { state: "waiting", email: null }, {}]) {
      admin.answer = other;
      await expect(resetUnconfirmedLogin("ada")).rejects.toBeInstanceOf(
        ProtectedLinksUnavailableError,
      );
    }

    expect(admin.calls.at(-1)).toEqual([
      "reset_unconfirmed_login",
      { p_user_id: "ada" },
    ]);
  });
});

describe("AL-2671 N4 2b: a press peeks or seals in one call, a verified session can be stashed, and each kind has its recipient check (issue 2877 items 21, 22)", () => {
  const PRESS = {
    selector: SELECTOR,
    surface: "staff" as const,
    verifierDigest: Buffer.alloc(32, 1),
    nameGeneration: 7,
    existingLandingDigest: null,
    newLandingDigest: FRESH,
  };

  it("presses with the landing seal, or without it to read the sealed credential, and reads each answer", async () => {
    admin.answer = {
      status: "sealable",
      kind: "recovery",
      surface: "staff",
      sealed_credential: Buffer.from("v1").toString("base64"),
    };
    const peek = await pressProtectedLink({ ...PRESS, landingSealed: null });
    expect(peek).toMatchObject({
      status: "sealable",
      kind: "recovery",
      surface: "staff",
    });
    expect(
      peek.status === "sealable" && peek.sealed.equals(Buffer.from("v1")),
    ).toBe(true);
    admin.answer = {
      status: "redeemed",
      kind: "recovery",
      surface: "staff",
      landing_seconds: 300,
    };
    await expect(
      pressProtectedLink({ ...PRESS, landingSealed: Buffer.from("v2") }),
    ).resolves.toEqual({
      status: "redeemed",
      kind: "recovery",
      surface: "staff",
      landingSeconds: 300,
    });
    expect(admin.calls).toEqual([
      [
        "press_protected_link",
        {
          p_selector: SELECTOR,
          p_surface: "staff",
          p_verifier_digest: hex(Buffer.alloc(32, 1)),
          p_name_generation: 7,
          p_existing_landing_digest: null,
          p_new_landing_digest: hex(FRESH),
          p_landing_sealed: null,
        },
      ],
      [
        "press_protected_link",
        {
          p_selector: SELECTOR,
          p_surface: "staff",
          p_verifier_digest: hex(Buffer.alloc(32, 1)),
          p_name_generation: 7,
          p_existing_landing_digest: null,
          p_new_landing_digest: hex(FRESH),
          p_landing_sealed: hex(Buffer.from("v2")),
        },
      ],
    ]);
    admin.answer = { status: "redeemed", kind: "recovery", surface: "staff" };
    await expect(
      pressProtectedLink({ ...PRESS, landingSealed: Buffer.from("v2") }),
    ).rejects.toBeInstanceOf(ProtectedLinksUnavailableError);
    admin.answer = { status: "sealable", kind: "recovery", surface: "staff" };
    await expect(
      pressProtectedLink({ ...PRESS, landingSealed: null }),
    ).rejects.toBeInstanceOf(ProtectedLinksUnavailableError);

    for (const status of ["replayed", "refused"]) {
      admin.answer = { status };
      await expect(
        pressProtectedLink({ ...PRESS, landingSealed: null }),
      ).resolves.toEqual({ status });
    }
  });

  it("stashes a sealed session on the landing and reads it back as a session opening", async () => {
    admin.answer = { status: "stashed" };
    await expect(
      stashProtectedLandingSession(
        KEY,
        "recovery",
        "user-1",
        Buffer.from("session"),
      ),
    ).resolves.toBe(true);
    expect(admin.calls[0]).toEqual([
      "stash_protected_landing_session",
      {
        ...LANDING_ARGS,
        p_kind: "recovery",
        p_recipient_user_id: "user-1",
        p_sealed_session: hex(Buffer.from("session")),
      },
    ]);
    admin.answer = { status: "refused" };
    await expect(
      stashProtectedLandingSession(
        KEY,
        "recovery",
        "user-1",
        Buffer.from("session"),
      ),
    ).resolves.toBe(false);
    admin.answer = {
      status: "session",
      recipient_user_id: "user-1",
      sealed_credential: Buffer.from("session").toString("base64"),
    };
    const opening = await openProtectedLanding(KEY, "recovery");
    expect(opening).toMatchObject({
      status: "session",
      recipientUserId: "user-1",
    });
    expect(
      opening.status === "session" &&
        opening.sealed.equals(Buffer.from("session")),
    ).toBe(true);
  });

  it("asks whether a link of a kind may go to an address, anchored to a stored row of its organization (N5 part 2)", async () => {
    admin.answer = true;
    await expect(
      admitLinkRecipient(
        { site: "site-1" },
        "donor_account",
        "registration",
        "a@example.test",
      ),
    ).resolves.toBe(true);
    await expect(
      admitLinkRecipient(
        { membership: "m-1" },
        "staff",
        "recovery",
        "a@example.test",
      ),
    ).resolves.toBe(true);
    await expect(
      admitLinkRecipient(
        { invitation: "i-1" },
        "missionary",
        "invitation",
        "a@example.test",
      ),
    ).resolves.toBe(true);
    expect(admin.calls).toEqual([
      [
        "admit_site_link_recipient",
        {
          p_site_id: "site-1",
          p_surface: "donor_account",
          p_kind: "registration",
          p_email: "a@example.test",
        },
      ],
      [
        "admit_membership_link_recipient",
        {
          p_membership_id: "m-1",
          p_surface: "staff",
          p_kind: "recovery",
          p_email: "a@example.test",
        },
      ],
      [
        "admit_invitation_link_recipient",
        {
          p_invitation_selector: "i-1",
          p_surface: "missionary",
          p_email: "a@example.test",
        },
      ],
    ]);
    admin.answer = null;
    await expect(
      admitLinkRecipient(
        { membership: "m-1" },
        "staff",
        "recovery",
        "a@example.test",
      ),
    ).resolves.toBe(false);
  });

  it("extends a held lease by naming the account, its holder and the seconds, and reads anything but true as lost (issue 2877 item 23)", async () => {
    admin.answer = true;
    await expect(
      extendLinkIssuanceLease("a@example.test", "lease-token", 300),
    ).resolves.toBe(true);
    expect(admin.calls[0]).toEqual([
      "extend_link_issuance_lease",
      { p_account: "a@example.test", p_token: "lease-token", p_seconds: 300 },
    ]);

    for (const answer of [false, null, "true", 1]) {
      admin.answer = answer;
      await expect(
        extendLinkIssuanceLease("a@example.test", "lease-token", 300),
      ).resolves.toBe(false);
    }

    admin.error = { message: "down" };
    await expect(
      extendLinkIssuanceLease("a@example.test", "lease-token", 300),
    ).rejects.toBeInstanceOf(ProtectedLinksUnavailableError);
  });
});

describe("AL-2671 N4 2b (invariant 12): the invitation's calls", () => {
  it("issues an invitation for the login its address has by naming no recipient, and names the invitation it is for (N4 2c item 42)", async () => {
    admin.answer = {
      issued: true,
      host: "a.example.test",
      expires_at: "2026-12-01T00:00:00Z",
    };

    const invitation = {
      nameGeneration: 7,
      surface: "staff" as const,
      invitationSelector: "i".repeat(43),
      recipientUserId: null,
      recipientEmail: "a@example.test",
      selector: SELECTOR,
      verifierDigest: FRESH,
      sealedCredential: Buffer.from("sealed"),
      lifetimeSeconds: 86_400,
    };

    await expect(issueInvitationLink(invitation)).resolves.toEqual({
      host: "a.example.test",
      expiresAt: "2026-12-01T00:00:00Z",
    });
    const call = admin.calls[0];
    assert.isDefined(call);
    expect(call[0]).toBe("issue_invitation_link");
    const call1 = admin.calls[0];
    assert.isDefined(call1);
    expect(call1[1]).toMatchObject({
      p_invitation_selector: "i".repeat(43),
      p_recipient_user_id: null,
      p_lifetime_seconds: 86_400,
    });
  });

  it("opens a sealed landing with whether its login still awaits confirmation, false when unsaid", async () => {
    admin.answer = {
      status: "sealed",
      recipient_user_id: "user-1",
      awaits_confirmation: true,
      sealed_credential: Buffer.from("sealed").toString("base64"),
    };
    await expect(
      openProtectedLanding(KEY, "invitation"),
    ).resolves.toMatchObject({
      status: "sealed",
      awaitsConfirmation: true,
    });
    admin.answer = {
      status: "sealed",
      recipient_user_id: "user-1",
      sealed_credential: Buffer.from("sealed").toString("base64"),
    };
    await expect(
      openProtectedLanding(KEY, "invitation"),
    ).resolves.toMatchObject({
      status: "sealed",
      awaitsConfirmation: false,
    });
  });
});

describe("AL-2671 N4 2c (ruling D3): the change of address's calls", () => {
  const side = (fill: number) => ({
    selector: String.fromCodePoint(97 + fill).repeat(43),
    verifierDigest: Buffer.alloc(32, fill),
    sealed: Buffer.from(`sealed-${fill}`),
  });

  const change = (deliverNew: boolean) =>
    issueAddressChange({
      membershipId: "m-1",
      surface: "staff",
      userId: "user-1",
      currentEmail: "old@example.test",
      newEmail: "new@example.test",
      current: side(1),
      fresh: side(2),
      lifetimeSeconds: 3600,
      deliverNew,
      expectedEpoch: 4,
    });

  it("issues one request of two links by the name's generation, the login and both addresses, saying whether the new address is to be mailed and reading whether it may be (R3)", async () => {
    admin.answer = {
      issued: true,
      host: "a.example.test",
      expires_at: "2026-12-01T00:00:00Z",
      deliver_new: true,
    };
    await expect(change(true)).resolves.toEqual({
      host: "a.example.test",
      expiresAt: "2026-12-01T00:00:00Z",
      deliverNew: true,
    });
    expect(admin.calls[0]).toEqual([
      "issue_address_change",
      {
        p_membership_id: "m-1",
        p_surface: "staff",
        p_user_id: "user-1",
        p_current_email: "old@example.test",
        p_new_email: "new@example.test",
        p_current_selector: side(1).selector,
        p_current_verifier_digest: hex(side(1).verifierDigest),
        p_current_sealed: hex(side(1).sealed),
        p_new_selector: side(2).selector,
        p_new_verifier_digest: hex(side(2).verifierDigest),
        p_new_sealed: hex(side(2).sealed),
        p_lifetime_seconds: 3600,
        p_deliver_new: true,
        p_expected_epoch: 4,
      },
    ]);
    admin.answer = {
      issued: true,
      host: "a.example.test",
      expires_at: "2026-12-01T00:00:00Z",
      deliver_new: false,
    };
    await expect(change(false)).resolves.toMatchObject({ deliverNew: false });
    const call2 = admin.calls[1];
    assert.isDefined(call2);
    expect(call2[1]).toMatchObject({ p_deliver_new: false });
    admin.answer = {
      issued: true,
      host: "a.example.test",
      expires_at: "2026-12-01T00:00:00Z",
    };
    await expect(change(true)).rejects.toBeInstanceOf(
      ProtectedLinksUnavailableError,
    );
    admin.answer = { issued: false };
    await expect(change(true)).resolves.toBeNull();
  });

  it("reads a login's link epoch by its login, and takes nothing but a whole number for it (T5)", async () => {
    admin.answer = 3;
    await expect(readLoginLinkEpoch("user-1")).resolves.toBe(3);
    expect(admin.calls[0]).toEqual([
      "login_link_epoch",
      { p_user_id: "user-1" },
    ]);

    for (const answer of [null, "3", -1, 1.5, { epoch: 3 }]) {
      admin.answer = answer;
      await expect(
        readLoginLinkEpoch("user-1"),
        JSON.stringify(answer),
      ).rejects.toBeInstanceOf(ProtectedLinksUnavailableError);
    }
  });

  it("records a side by its landing and reads each answer; a ready answer carries its request, the request's new address and the address its current link went to (R4)", async () => {
    admin.answer = {
      status: "ready",
      request_id: "request-1",
      new_email: "new@example.test",
      old_email: "old@example.test",
    };
    await expect(
      recordAddressChange(KEY, "address_change_new", "user-1"),
    ).resolves.toEqual({
      status: "ready",
      requestId: "request-1",
      newEmail: "new@example.test",
      oldEmail: "old@example.test",
    });
    expect(admin.calls[0]).toEqual([
      "record_address_change",
      {
        ...LANDING_ARGS,
        p_kind: "address_change_new",
        p_recipient_user_id: "user-1",
      },
    ]);

    for (const status of ["waiting", "declined", "refused"]) {
      admin.answer = { status };
      await expect(
        recordAddressChange(KEY, "address_change_current", "user-1"),
      ).resolves.toEqual({ status });
    }

    for (const partial of [
      { request_id: "request-1", old_email: "old@example.test" },
      { request_id: "request-1", new_email: "new@example.test" },
    ]) {
      admin.answer = { status: "ready", ...partial };
      await expect(
        recordAddressChange(KEY, "address_change_new", "user-1"),
      ).rejects.toBeInstanceOf(ProtectedLinksUnavailableError);
    }

    admin.answer = { status: "something" };
    await expect(
      recordAddressChange(KEY, "address_change_new", "user-1"),
    ).resolves.toEqual({ status: "refused" });
  });

  it("finishes a recorded request as applied or declined", async () => {
    for (const status of ["applied", "declined", "refused"]) {
      admin.answer = { status };
      await expect(
        finishAddressChange(
          KEY,
          "address_change_new",
          "user-1",
          "request-1",
          status === "applied",
        ),
      ).resolves.toBe(status);
    }

    expect(admin.calls[0]).toEqual([
      "finish_address_change",
      {
        ...LANDING_ARGS,
        p_kind: "address_change_new",
        p_recipient_user_id: "user-1",
        p_request_id: "request-1",
        p_applied: true,
      },
    ]);
  });

  it("reads a landed landing of a recorded change as live, so pressing Confirm again can finish it", async () => {
    admin.answer = {
      status: "live",
      state: "landed",
      kind: "address_change_new",
      surface: "staff",
    };
    await expect(readProtectedLanding(KEY)).resolves.toEqual({
      status: "live",
      state: "landed",
      kind: "address_change_new",
      surface: "staff",
    });
  });

  it("answers the login a sealable link was issued for", async () => {
    admin.answer = {
      status: "sealable",
      kind: "address_change_new",
      surface: "staff",
      recipient_user_id: "user-1",
      sealed_credential: Buffer.from("sealed").toString("base64"),
    };
    await expect(
      pressProtectedLink({
        selector: SELECTOR,
        surface: "staff",
        verifierDigest: FRESH,
        nameGeneration: 7,
        existingLandingDigest: null,
        newLandingDigest: LANDING,
        landingSealed: null,
      }),
    ).resolves.toMatchObject({ status: "sealable", recipientUserId: "user-1" });
  });

  it("answers the login a resumed link was issued for, so the doorway admits again (R6)", async () => {
    admin.answer = {
      status: "resumed",
      kind: "address_change_new",
      surface: "staff",
      recipient_user_id: "user-1",
      landing_seconds: 300,
    };
    await expect(
      pressProtectedLink({
        selector: SELECTOR,
        surface: "staff",
        verifierDigest: FRESH,
        nameGeneration: 7,
        existingLandingDigest: LANDING,
        newLandingDigest: FRESH,
        landingSealed: null,
      }),
    ).resolves.toEqual({
      status: "resumed",
      kind: "address_change_new",
      surface: "staff",
      landingSeconds: 300,
      recipientUserId: "user-1",
    });
  });
});
