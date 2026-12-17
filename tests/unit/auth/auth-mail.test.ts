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
} from "../../../packages/api/src/auth/auth-mail";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-service-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://mail.example.test");
});

const settings = vi.fn();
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
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);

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
    expect(mail.subject).toBe("Reset your password");
    expect(mail.text).toContain(url);
    expect(mail.html).toContain("Give &lt;Hope&gt; &amp; Co");
    expect(mail.html).toContain(`href="${url}"`);
    expect(mail.html).not.toContain("<Hope>");
  });
});
