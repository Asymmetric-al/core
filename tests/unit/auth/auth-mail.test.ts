import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ settings: vi.fn(), send: vi.fn() }));

vi.mock("../../../packages/api/src/email/settings-store", () => ({
  readTenantEmailSettings: h.settings,
}));
vi.mock("../../../packages/api/src/email/crypto", () => ({
  decryptResendApiKey: (value: string) => `plain:${value}`,
}));
vi.mock("@asym/email/resend", () => ({ sendEmail: h.send }));

import {
  readAuthSender,
  recoveryMail,
  sendAuthMail,
} from "../../../packages/api/src/auth/auth-mail";

const READY = {
  is_connected: true,
  domain_authenticated: true,
  resend_api_key_encrypted: "sealed-key",
  default_from_email: "care@a.example.test",
  default_from_name: "Give Hope",
  reply_to_email: null,
};

beforeEach(() => {
  h.settings.mockReset();
  h.send.mockReset();
});

describe("AL-2671 N4 2a: auth mail goes only from the organization's own ready sender (ADR-0029, ruling Q6)", () => {
  it("is ready only when the sender is connected, its domain authenticated, its key stored and its address set", async () => {
    h.settings.mockResolvedValue(READY);
    expect(await readAuthSender("t")).toEqual({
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
      h.settings.mockResolvedValue({ ...READY, ...missing });
      expect(await readAuthSender("t"), JSON.stringify(missing)).toBeNull();
    }
    h.settings.mockResolvedValue(null);
    expect(await readAuthSender("t")).toBeNull();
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

  it("sends directly through the organization's key, to the one address, and answers whether it was accepted", async () => {
    h.send.mockResolvedValue({ success: true });
    const sender = {
      apiKey: "k",
      fromEmail: "care@a.example.test",
      fromName: "Give Hope",
      replyTo: null,
    };
    expect(
      await sendAuthMail(
        sender,
        "known@example.test",
        { subject: "s", text: "t", html: "h" },
        "auth-link:selector",
      ),
    ).toBe(true);
    expect(h.send).toHaveBeenCalledWith("k", {
      from: { email: "care@a.example.test", name: "Give Hope" },
      to: { email: "known@example.test" },
      replyTo: undefined,
      subject: "s",
      text: "t",
      html: "h",
      idempotencyKey: "auth-link:selector",
    });
    h.send.mockResolvedValue({ success: false });
    expect(
      await sendAuthMail(
        sender,
        "known@example.test",
        { subject: "s", text: "t", html: "h" },
        "auth-link:selector",
      ),
    ).toBe(false);
  });
});
