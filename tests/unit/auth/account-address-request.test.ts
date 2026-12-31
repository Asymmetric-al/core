import { randomUUID } from "node:crypto";

import {
  ExpectedOutageError,
  stubIdentityRequests,
} from "./identity-transport";
import { createAuthRequests } from "./next-auth-request";
import { z } from "zod";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  ACCOUNT_ADDRESS_ANSWERS,
  accountAddressRoute,
} from "../../../packages/api/src/auth/account-address-request";
import {
  addressMailLeaseKey,
  issuanceLeaseKey,
  issuanceLimitKeys,
} from "../../../packages/api/src/auth/issuance-keys";
import { encryptResendApiKey } from "../../../packages/api/src/email/crypto";

import type { AuthMail } from "../../../packages/api/src/auth/auth-mail";
import type { LinkMail } from "../../../packages/api/src/auth/link-request";
import type {
  extendLinkIssuanceLease,
  readDonorAccountAddresses,
  releaseLinkIssuanceLease,
  takeLinkIssuance,
} from "../../../packages/api/src/identity/protected-links";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-sender-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://sender.example.test");
});

const { inRequest, scheduled, settle } = createAuthRequests();
const beside = createAuthRequests();

const ZONE = "donor.asymmetric.al";
const TENANT_A = "00000000-0000-4000-8000-00000000000a";
const TENANT_B = "00000000-0000-4000-8000-00000000000b";
const TENANT_C = "00000000-0000-4000-8000-00000000000c";
const USER = "6b2a1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d";
const LEASE = "6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const VISITOR = "198.51.100.23";
const EMAIL = "person@example.test";

const place = (tenantId: string, label: string) => ({
  tenantId,
  membershipId: `b0b0b0b0-0000-4000-8000-${tenantId.slice(-12)}`,
  userId: USER,
  email: EMAIL,
  host: `${label}.${ZONE}`,
});

const AT_A = place(TENANT_A, "hope");
const AT_B = place(TENANT_B, "harbor");
const AT_C = place(TENANT_C, "haven");

const NAMES = new Map([
  [TENANT_A, "Hope Mission"],
  [TENANT_B, "Harbor Light"],
  [TENANT_C, "Safe Haven"],
]);

const leaseAt = (tenantId: string) =>
  issuanceLeaseKey("donor_account", tenantId, EMAIL);

function leaseStore() {
  const held = new Map<string, string>();

  h.lease.mockImplementation(async (key) => {
    if (held.has(key)) {
      return null;
    }

    const token = randomUUID();
    held.set(key, token);

    return token;
  });
  h.extend.mockImplementation(async (key, token) => held.get(key) === token);
  h.release.mockImplementation(async (key, token) => {
    if (held.get(key) === token) {
      held.delete(key);
    }
  });

  return held;
}

const h = {
  places: vi.fn<typeof readDonorAccountAddresses>(),
  take: vi.fn<typeof takeLinkIssuance>(),
  lease: vi.fn<(key: string) => Promise<string | null>>(),
  extend: vi.fn<typeof extendLinkIssuanceLease>(),
  release: vi.fn<typeof releaseLinkIssuanceLease>(),
  sender: vi.fn<(tenantId: string) => string | null>(),
  tenantName: vi.fn<(tenantId: string) => string | null>(),
  consent: vi.fn<LinkMail["authMailConsent"]>(),
  deliver: vi.fn<LinkMail["deliverAuthMail"]>(),
};

const route = accountAddressRoute({
  authMailConsent: h.consent,
  deliverAuthMail: h.deliver,
});

const unexpected: string[] = [];

function ask(
  options: { headers?: Record<string, string>; body?: unknown } = {},
  within = inRequest,
) {
  return within(
    new Request(`https://${ZONE}/api/auth/account-address`, {
      method: "POST",
      headers: {
        host: ZONE,
        "content-type": "application/json",
        "x-asym-role-class": "donor",
        "x-forwarded-for": VISITOR,
        ...options.headers,
      },
      body: JSON.stringify(options.body ?? { email: EMAIL }),
    }),
    route,
  );
}

const answerOf = async (response: Response) => ({
  status: response.status,
  headers: [...response.headers],
  body: await response.text(),
});

const mailed = () => h.deliver.mock.calls.map(([request]) => request.tenantId);

const textOf = (mail: AuthMail) =>
  [mail.subject, mail.text, mail.html].join("\n");

beforeEach(() => {
  vi.stubEnv("RESEND_ENCRYPTION_KEY", "fixture-encryption-key");
  vi.stubEnv("SUPABASE_SECRET_KEY", "fixture-provider-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://issuer.example.test");
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
  vi.stubEnv("DONOR_ACCOUNT_ZONE", ZONE);
  vi.spyOn(console, "error").mockImplementation(() => {});

  for (const fn of Object.values(h)) {
    fn.mockReset();
  }

  h.places.mockResolvedValue([AT_A, AT_B]);
  h.take.mockResolvedValue(true);
  h.lease.mockResolvedValue(LEASE);
  h.extend.mockResolvedValue(true);
  h.release.mockResolvedValue();
  h.sender.mockImplementation((tenant) => NAMES.get(tenant) ?? null);
  h.tenantName.mockReturnValue(" ");
  h.consent.mockResolvedValue({ allowed: true });
  h.deliver.mockResolvedValue({ status: "sent" });

  stubIdentityRequests(
    {
      readDonorAccountAddresses: h.places,
      takeLinkIssuance: h.take,
      takeLinkIssuanceLease: h.lease,
      extendLinkIssuanceLease: h.extend,
      releaseLinkIssuanceLease: h.release,
    },
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const url = new URL(request.url);

      if (
        url.href.startsWith("https://sender.example.test/rest/v1/tenants?") &&
        url.searchParams.get("select") === "name"
      ) {
        const id = url.searchParams.get("id")?.replace(/^eq\./, "") ?? "";

        const name = h.tenantName(id);

        return name === null
          ? Response.json({ code: "57014", message: "down" }, { status: 500 })
          : Response.json([{ name }]);
      }

      if (
        request.url !==
        "https://sender.example.test/rest/v1/rpc/mail_read_tenant_sender"
      ) {
        unexpected.push(request.url);
        throw new Error("Unexpected request");
      }

      const { p_tenant_id: tenantId } = z
        .strictObject({ p_tenant_id: z.string() })
        .parse(await request.json());

      const name = h.sender(tenantId);

      return Response.json(
        name !== null && {
          id: "sender",
          tenant_id: tenantId,
          is_connected: true,
          domain_authenticated: true,
          default_from_email: "care@example.test",
          default_from_name: name,
          reply_to_email: null,
          resend_api_key_encrypted: encryptResendApiKey("re_fixture"),
        },
      );
    },
  );
});

afterEach(async () => {
  try {
    await settle();
    await beside.settle();
  } finally {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    assert.deepEqual(unexpected.splice(0), []);
  }
});

describe("asking for the address of a donor account", () => {
  it("mails one message per organization, each with that organization's own address and nothing about the other", async () => {
    const response = await ask();
    expect(response.status).toBe(200);
    expect(h.take).not.toHaveBeenCalled();
    expect(h.places).not.toHaveBeenCalled();

    await settle();
    expect(h.places.mock.calls).toEqual([[EMAIL]]);
    expect(mailed()).toEqual([TENANT_A, TENANT_B]);

    for (const [index, own, other] of [
      [0, AT_A, AT_B],
      [1, AT_B, AT_A],
    ] as const) {
      const call = h.deliver.mock.calls[index];
      assert.isDefined(call);
      const [request, mail, anchor] = call;
      expect(request).toMatchObject({
        tenantId: own.tenantId,
        purpose: "auth_account_address",
        recipient: { kind: "login", id: USER, email: EMAIL },
      });
      expect(anchor).toEqual({ membershipId: own.membershipId });
      const words = textOf(mail);
      expect(words).toContain(`https://${own.host}/login`);
      expect(words).toContain(NAMES.get(own.tenantId));
      expect(words).not.toContain(other.host);
      expect(words).not.toContain(NAMES.get(other.tenantId));
      expect(words).not.toContain(EMAIL);
    }
  });

  it("answers a known, an unknown, a limited and a failing address alike, and before it looks", async () => {
    const answers = [];

    for (const arrange of [
      () => {},
      () => h.places.mockResolvedValueOnce([]),
      () => h.take.mockResolvedValueOnce(false),
      () => h.places.mockRejectedValueOnce(new ExpectedOutageError("down")),
      () => h.take.mockRejectedValueOnce(new ExpectedOutageError("down")),
    ]) {
      await settle();
      h.places.mockClear();
      h.take.mockClear();
      arrange();
      answers.push(await answerOf(await ask()));
      expect(h.take).not.toHaveBeenCalled();
      expect(h.places).not.toHaveBeenCalled();
      expect(scheduled()).toHaveLength(1);
    }

    const [known] = answers;
    assert.isDefined(known);
    expect(JSON.parse(known.body)).toEqual(ACCOUNT_ADDRESS_ANSWERS.sent);

    for (const answer of answers) {
      expect(answer).toEqual(known);
    }
  });

  it("counts a request once on the shared address, whatever the number of organizations, and looks nothing up over the limit", async () => {
    await ask();
    await settle();
    expect(h.take.mock.calls).toEqual([
      issuanceLimitKeys(null, EMAIL, VISITOR),
    ]);

    h.places.mockClear();
    h.deliver.mockClear();
    h.take.mockResolvedValue(false);
    await ask();
    await settle();
    expect(h.places).not.toHaveBeenCalled();
    expect(h.deliver).not.toHaveBeenCalled();
  });

  it("counts another spelling of the same mailbox as the fourth request, and looks nothing up for it", async () => {
    const counts = new Map<string, number>();

    h.take.mockImplementation(async (account) => {
      const count = (counts.get(account) ?? 0) + 1;
      counts.set(account, count);

      return count <= 3;
    });

    for (const email of [EMAIL, EMAIL, EMAIL, "\uFF30ERSON@example.test"]) {
      await ask({ body: { email } });
      await settle();
    }

    expect([...counts.values()]).toEqual([4]);
    expect(h.places).toHaveBeenCalledTimes(3);
    expect(h.deliver).toHaveBeenCalledTimes(6);
  });

  it("sends to the login's own address, not to the text that was typed", async () => {
    const typed = "person\uFF20example.test";
    await ask({ body: { email: typed } });
    await settle();
    expect(h.places.mock.calls).toEqual([[typed]]);
    expect(
      h.deliver.mock.calls.map(([request]) => request.recipient.email),
    ).toEqual([EMAIL, EMAIL]);
  });

  it.each([
    ["has no sender", () => h.sender.mockReturnValueOnce(null)],
    [
      "may not write to the address",
      () => h.consent.mockResolvedValueOnce({ allowed: false }),
    ],
    [
      "is mailing the same address already",
      () =>
        h.lease.mockImplementation(async (key) =>
          key === leaseAt(TENANT_A) ? null : LEASE,
        ),
    ],
    [
      "lost its lease",
      () =>
        h.extend.mockImplementation(async (key) => key !== leaseAt(TENANT_A)),
    ],
    [
      "cannot be read",
      () => h.consent.mockRejectedValueOnce(new ExpectedOutageError("down")),
    ],
  ])(
    "still mails the second organization when the first %s",
    async (_label, arrange) => {
      arrange();
      await ask();
      await settle();
      expect(mailed()).toEqual([TENANT_B]);
    },
  );

  it("goes on after a mail that failed, and says so without an address", async () => {
    h.deliver.mockResolvedValueOnce({ status: "failed" });
    await ask();
    await settle();
    expect(mailed()).toEqual([TENANT_A, TENANT_B]);
    expect(vi.mocked(console.error).mock.calls).toEqual([
      ["[auth] account_address_send_failed"],
    ]);
  });

  it("sends nothing for an organization without any name, and says so without an address", async () => {
    h.sender.mockReturnValueOnce("  ");
    await ask();
    await settle();
    expect(mailed()).toEqual([TENANT_B]);
    expect(h.tenantName.mock.calls).toEqual([[TENANT_A]]);
    expect(vi.mocked(console.error).mock.calls).toEqual([
      ["[auth] account_address_no_name"],
    ]);
  });

  it("skips an organization whose name cannot be read, says so, and mails the next", async () => {
    h.sender.mockReturnValue("");
    h.tenantName.mockImplementation((tenant) =>
      tenant === TENANT_A ? null : "Harbor Light",
    );
    await ask();
    await settle();
    expect(mailed()).toEqual([TENANT_B]);
    expect(vi.mocked(console.error).mock.calls).toEqual([
      ["[auth] organization_name_not_read"],
      ["[auth] account_address_no_name"],
    ]);
  });

  it("names the organization itself when its sender has no name of its own", async () => {
    h.sender.mockReturnValue("");
    h.tenantName.mockImplementation((tenant) => NAMES.get(tenant) ?? "");
    await ask();
    await settle();
    expect(
      h.deliver.mock.calls.map(([request, mail]) =>
        textOf(mail).includes(NAMES.get(request.tenantId) ?? "no name"),
      ),
    ).toEqual([true, true]);
  });

  it("holds one lease for the whole request, from before it looks until after the last mail, and one per organization", async () => {
    const steps: string[] = [];
    const whole = addressMailLeaseKey(EMAIL);

    const names = new Map([
      [whole, "all"],
      [leaseAt(TENANT_A), "A"],
      [leaseAt(TENANT_B), "B"],
    ]);

    const step = (word: string, key: string) => {
      steps.push(`${word} ${names.get(key)}`);
    };

    h.lease.mockImplementation(async (key) => {
      step("take", key);

      return LEASE;
    });
    h.extend.mockImplementation(async (key) => {
      step("renew", key);

      return true;
    });
    h.release.mockImplementation(async (key) => step("free", key));
    h.places.mockImplementation(async () => {
      steps.push("look");

      return [AT_A, AT_B];
    });
    h.deliver.mockImplementation(async () => {
      steps.push("mail");

      return { status: "sent" };
    });
    await ask();
    await settle();
    expect(names.size).toBe(3);
    expect(steps).toEqual([
      "take all",
      "look",
      ...["A", "B"].flatMap((at) => [
        "renew all",
        `take ${at}`,
        `renew ${at}`,
        "renew all",
        "mail",
        `free ${at}`,
      ]),
      "free all",
    ]);
  });

  it("frees the lease of the whole request when the lookup fails, so that asking again works", async () => {
    const held = leaseStore();
    h.places.mockRejectedValueOnce(new ExpectedOutageError("down"));
    await ask();
    await settle();
    expect(mailed()).toEqual([]);
    expect(held.size).toBe(0);

    await ask();
    await settle();
    expect(mailed()).toEqual([TENANT_A, TENANT_B]);
  });

  it("stops once another request holds the lease of the whole request, and says so once", async () => {
    const held = leaseStore();
    h.places.mockResolvedValue([AT_A, AT_B, AT_C]);
    h.deliver.mockImplementationOnce(async () => {
      held.set(addressMailLeaseKey(EMAIL), "another request");

      return { status: "sent" };
    });
    await ask();
    await settle();
    expect(mailed()).toEqual([TENANT_A]);
    expect(held.get(addressMailLeaseKey(EMAIL))).toBe("another request");
    expect(vi.mocked(console.error).mock.calls).toEqual([
      ["[auth] account_address_lease_lost"],
    ]);
  });

  it("says so too when its lease is lost right before the last mail", async () => {
    h.places.mockResolvedValue([AT_A]);
    h.extend
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    await ask();
    await settle();
    expect(h.extend.mock.calls.at(-1)?.[0]).toBe(addressMailLeaseKey(EMAIL));
    expect(mailed()).toEqual([]);
    expect(vi.mocked(console.error).mock.calls).toEqual([
      ["[auth] account_address_lease_lost"],
    ]);
  });

  it("sends nothing more after its lease ran out and another request took over", async () => {
    const held = leaseStore();
    const whole = addressMailLeaseKey(EMAIL);
    const consent = Promise.withResolvers<{ allowed: true }>();
    const delivery = Promise.withResolvers<{ status: "sent" }>();
    h.consent.mockReturnValueOnce(consent.promise);
    await ask();
    const first = settle();
    await vi.waitFor(() => {
      expect(h.consent).toHaveBeenCalledOnce();
    });
    held.delete(whole);

    h.deliver
      .mockResolvedValueOnce({ status: "sent" })
      .mockReturnValueOnce(delivery.promise);
    await ask({}, beside.inRequest);
    const second = beside.settle();
    await vi.waitFor(() => {
      expect(h.deliver).toHaveBeenCalledTimes(2);
    });
    const successor = held.get(whole);
    assert.isDefined(successor);

    consent.resolve({ allowed: true });
    await first;
    const afterFirst = held.get(whole);
    delivery.resolve({ status: "sent" });
    await second;
    expect(mailed()).toEqual([TENANT_A, TENANT_B]);
    expect(afterFirst).toBe(successor);
    expect(held.size).toBe(0);
    expect(vi.mocked(console.error).mock.calls).toEqual([
      ["[auth] account_address_lease_lost"],
    ]);
  });

  it.each([
    ["the same spelling", EMAIL],
    ["another spelling of the same mailbox", "\uFF30ERSON@example.test "],
  ])(
    "sends one mail per organization for two requests at the same time with %s, and again for a later one",
    async (_label, typed) => {
      const held = leaseStore();

      const places = Array.from({ length: 10 }, (_, index) =>
        place(`00000000-0000-4000-8000-0000000001${10 + index}`, `at-${index}`),
      );

      const tenants = places.map(({ tenantId }) => tenantId);
      h.places.mockResolvedValue(places);
      h.sender.mockReturnValue("Hope Mission");
      let goOn = () => {};

      const paused = new Promise<void>((resolve) => {
        goOn = resolve;
      });

      h.deliver.mockImplementationOnce(async () => {
        await paused;

        return { status: "sent" };
      });
      await ask();
      const first = settle();
      await vi.waitFor(() => {
        expect(h.deliver).toHaveBeenCalledOnce();
      });
      await ask({ body: { email: typed } }, beside.inRequest);
      await beside.settle();
      goOn();
      await first;
      expect(mailed()).toEqual(tenants);
      expect(held.size).toBe(0);

      h.deliver.mockClear();
      await ask();
      await settle();
      expect(mailed()).toEqual(tenants);
    },
  );

  it("is on the shared donor address alone, once organizations have their own", async () => {
    const elsewhere: Record<string, string>[] = [
      { "x-asym-account-tenant": TENANT_A },
      { "x-asym-account-tenant": "not-an-id" },
      { "x-asym-role-class": "staff" },
      { "x-asym-role-class": "missionary" },
    ];

    for (const headers of elsewhere) {
      const response = await ask({ headers });
      expect(response.status, JSON.stringify(headers)).toBe(404);
    }

    vi.stubEnv("DONOR_ACCOUNT_ZONE", "");
    expect((await ask()).status).toBe(404);
    expect(scheduled()).toHaveLength(0);
  });

  it("asks for an address, and for a visitor it can count", async () => {
    for (const body of [{}, { email: " " }, { email: 7 }, "x"]) {
      const response = await ask({ body });
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({
        code: "ACCOUNT_ADDRESS_INVALID",
      });
    }

    const uncounted = await ask({ headers: { "x-forwarded-for": "" } });
    expect(uncounted.status).toBe(503);
    await expect(uncounted.json()).resolves.toMatchObject({
      code: "ACCOUNT_ADDRESS_UNAVAILABLE",
    });
    expect(scheduled()).toHaveLength(0);
  });
});
