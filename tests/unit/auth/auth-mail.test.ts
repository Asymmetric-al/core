import { encryptResendApiKey } from "../../../packages/api/src/email/crypto";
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
  readAuthSender,
  recoveryMail,
  registrationMail,
  signInMail,
} from "../../../packages/api/src/auth/auth-mail";
import {
  readNamedSender,
  readOrganizationName,
} from "../../../packages/api/src/auth/organization-name";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-service-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://mail.example.test");
});

const settings = vi.fn();
const tenant = vi.fn<() => { name: string }[] | null>();
const unexpected: string[] = [];

const READY = {
  id: "sender",
  tenant_id: "t",
  is_connected: true,
  domain_authenticated: true,
  default_from_email: "care@a.example.test",
  default_from_name: "Give Hope",
  reply_to_email: null,
};

beforeEach(() => {
  vi.stubEnv("RESEND_ENCRYPTION_KEY", "fixture-key");
  settings.mockReset();
  tenant.mockReset();
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);

      if (
        request.url ===
          "https://mail.example.test/rest/v1/tenants?select=name&id=eq.t" &&
        request.headers.get("apikey") === "test-service-key" &&
        request.method === "GET"
      ) {
        const rows = tenant();

        return rows
          ? Response.json(rows)
          : Response.json({ message: "down" }, { status: 503 });
      }

      if (
        request.url !==
          "https://mail.example.test/rest/v1/rpc/mail_read_tenant_sender" ||
        request.headers.get("apikey") !== "test-service-key" ||
        request.method !== "POST" ||
        (await request.text()) !== JSON.stringify({ p_tenant_id: "t" })
      ) {
        unexpected.push(request.url);
        throw new Error("Unexpected sender lookup");
      }

      return Response.json(await settings());
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  assert.deepEqual(unexpected.splice(0), []);
});

describe("AL-2671 N4 2a: auth mail goes only from the organization's own ready sender (ADR-0029, ruling Q6)", () => {
  it("is ready only when the sender is connected, its domain authenticated, its key stored and its address set", async () => {
    const ready = {
      ...READY,
      resend_api_key_encrypted: encryptResendApiKey("plain:sealed-key"),
    };

    settings.mockResolvedValue(ready);
    await expect(readAuthSender("t")).resolves.toEqual({
      apiKey: "plain:sealed-key",
      fromEmail: "care@a.example.test",
      fromName: "Give Hope",
      id: "sender",
      replyTo: null,
    });

    for (const missing of [
      { is_connected: false },
      { domain_authenticated: false },
      { resend_api_key_encrypted: null },
      { default_from_email: null },
    ]) {
      settings.mockResolvedValue({ ...ready, ...missing });
      await expect(
        readAuthSender("t"),
        JSON.stringify(missing),
      ).resolves.toBeNull();
    }

    settings.mockResolvedValue(null);
    await expect(readAuthSender("t")).resolves.toBeNull();
  });

  it("writes the recovery mail in Core's own words, escaping the organization's name and carrying the link once in each part", () => {
    const url = "https://a.example.test/admin/auth/link/S#v1.V";
    const mail = recoveryMail("Give <Hope> & Co", url);
    expect(mail.subject).toBe("Reset your password for Give <Hope> & Co");
    expect(mail.text).toContain(url);
    expect(mail.html).toContain("Give &lt;Hope&gt; &amp; Co");
    expect(mail.html).toContain(`href="${url}"`);
    expect(mail.html).not.toContain("<Hope>");
  });

  it("names the organization and both purposes in the registration mail, and says neither that a record exists nor that none does (AL-2671 FR-114)", () => {
    const url = "https://a.example.test/auth/link/S#v1.V";
    const mail = registrationMail("Give <Hope> & Co", url);
    expect(mail.subject).toBe(
      "Finish creating your account with Give <Hope> & Co",
    );
    expect(mail.text).toContain(
      "Someone asked to create an account with Give <Hope> & Co for this address. Finishing it also adds any giving history Give <Hope> & Co can match to you by this address.",
    );
    expect(mail.text).toContain(
      "without it no account is finished and no giving history is added.",
    );
    expect(mail.text.split(url)).toHaveLength(2);
    expect(mail.html.split(`href="${url}"`)).toHaveLength(2);
    expect(mail.html).toContain(
      "any giving history Give &lt;Hope&gt; &amp; Co can match to you by this address",
    );
    expect(mail.html).not.toContain("<Hope>");
  });

  it("offers a link and a code in the sign-in mail, says what either does, and keeps the code out of the subject (AL-2671 FR-59)", () => {
    const url = "https://a.example.test/auth/link/S#v1.V";
    const mail = signInMail("Give <Hope> & Co", url, "01234567");
    expect(mail.subject).toBe("Sign in to Give <Hope> & Co");
    expect(mail.text.split(url)).toHaveLength(2);
    expect(mail.html.split(`href="${url}"`)).toHaveLength(2);
    expect(mail.text).toContain("0123 4567");
    expect(mail.html).toContain("0123 4567");
    expect(mail.text).toContain(
      "If you don’t have an account with Give <Hope> & Co yet, this creates one and adds any giving history Give <Hope> & Co can match to you by this address.",
    );
    expect(mail.text).toContain("within 30 minutes");
    expect(mail.html).not.toContain("<Hope>");
  });

  it("reads the organization's name from its sender, else its own name, and says when neither can be read", async () => {
    settings.mockResolvedValue({ ...READY, resend_api_key_encrypted: null });
    await expect(readOrganizationName("t")).resolves.toBe("Give Hope");
    expect(tenant).not.toHaveBeenCalled();
    tenant.mockReturnValue([{ name: " Hope Trust " }]);

    for (const row of [
      null,
      { ...READY, resend_api_key_encrypted: null, default_from_name: " " },
    ]) {
      settings.mockResolvedValue(row);
      await expect(readOrganizationName("t")).resolves.toBe("Hope Trust");
    }

    for (const answer of [[], [{ name: " " }], null]) {
      tenant.mockReturnValue(answer);
      await expect(readOrganizationName("t")).resolves.toBeNull();
    }

    tenant.mockReturnValue([{ name: "Hope Trust" }]);
    settings.mockRejectedValue(new Error("down"));
    await expect(readOrganizationName("t")).resolves.toBeNull();
  });

  it("gives a mail that needs the name a sender with it, and one without a name when it cannot be read", async () => {
    const ready = {
      ...READY,
      resend_api_key_encrypted: encryptResendApiKey("plain:sealed-key"),
    };

    settings.mockResolvedValue(ready);
    await expect(readNamedSender("t")).resolves.toMatchObject({
      id: "sender",
      organization: "Give Hope",
    });
    expect(tenant).not.toHaveBeenCalled();

    settings.mockResolvedValue({ ...ready, default_from_name: null });
    tenant.mockReturnValue([{ name: " Hope Trust " }]);
    await expect(readNamedSender("t")).resolves.toMatchObject({
      organization: "Hope Trust",
    });

    tenant.mockReturnValue([]);
    await expect(readNamedSender("t")).resolves.toMatchObject({
      organization: null,
    });

    tenant.mockReturnValue(null);
    await expect(readNamedSender("t")).resolves.toMatchObject({
      id: "sender",
      organization: null,
    });
    await expect(readAuthSender("t")).resolves.toMatchObject({
      id: "sender",
      fromName: null,
    });

    settings.mockResolvedValue(null);
    await expect(readNamedSender("t")).resolves.toBeNull();
  });
});
