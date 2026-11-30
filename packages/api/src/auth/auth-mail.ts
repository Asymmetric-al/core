import { sendEmail } from "@asym/email/resend";

import { decryptResendApiKey } from "../email/crypto";
import { readTenantEmailSettings } from "../email/settings-store";

export interface AuthMail {
  subject: string;
  text: string;
  html: string;
}

export interface AuthSender {
  apiKey: string;
  fromEmail: string;
  fromName: string | null;
  replyTo: string | null;
}

export async function readAuthSender(
  tenantId: string,
): Promise<AuthSender | null> {
  const row = await readTenantEmailSettings(tenantId);
  if (
    !row?.is_connected ||
    !row.domain_authenticated ||
    !row.resend_api_key_encrypted ||
    !row.default_from_email
  )
    return null;
  return {
    apiKey: decryptResendApiKey(row.resend_api_key_encrypted),
    fromEmail: row.default_from_email,
    fromName: row.default_from_name,
    replyTo: row.reply_to_email,
  };
}

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
const escape = (value: string) => value.replace(/[&<>"']/g, (c) => ESCAPES[c]!);

export function recoveryMail(
  organization: string | null,
  url: string,
): AuthMail {
  const name = organization?.trim() || "your organization";
  const subject = "Reset your password";
  const text = [
    `Someone asked to reset the password for your account with ${name}.`,
    "",
    `To choose a new password, open this link: ${url}`,
    "",
    "The link works once, in one browser, and expires in 30 minutes. If you didn’t ask, ignore this email: your password stays the same.",
  ].join("\n");
  const html = `<p>Someone asked to reset the password for your account with ${escape(name)}.</p><p><a href="${escape(url)}">Choose a new password</a></p><p>The link works once, in one browser, and expires in 30 minutes. If you didn’t ask, ignore this email: your password stays the same.</p>`;
  return { subject, text, html };
}

export function registrationMail(
  organization: string | null,
  url: string,
): AuthMail {
  const name = organization?.trim() || "your organization";
  const subject = "Finish creating your account";
  const text = [
    `Someone asked to create an account with ${name} for this address.`,
    "",
    `To choose your password and finish, open this link: ${url}`,
    "",
    "The link works once, in one browser, and expires in 30 minutes. If you didn’t ask, ignore this email: no account is finished without it.",
  ].join("\n");
  const html = `<p>Someone asked to create an account with ${escape(name)} for this address.</p><p><a href="${escape(url)}">Choose your password</a></p><p>The link works once, in one browser, and expires in 30 minutes. If you didn’t ask, ignore this email: no account is finished without it.</p>`;
  return { subject, text, html };
}

export function invitationMail(
  organization: string | null,
  url: string,
  role: "staff" | "missionary",
): AuthMail {
  const name = organization?.trim() || "your organization";
  const place =
    role === "staff" ? "Mission Control" : "the missionary workspace";
  const subject = `You’re invited to join ${name}`;
  const text = [
    `${name} invited you to join them in ${place}.`,
    "",
    `To accept, open this link: ${url}`,
    "",
    "The link works once, in one browser, until the invitation expires. If you didn’t expect this, ignore this email.",
  ].join("\n");
  const html = `<p>${escape(name)} invited you to join them in ${escape(place)}.</p><p><a href="${escape(url)}">Accept the invitation</a></p><p>The link works once, in one browser, until the invitation expires. If you didn’t expect this, ignore this email.</p>`;
  return { subject, text, html };
}

export async function sendAuthMail(
  sender: AuthSender,
  to: string,
  mail: AuthMail,
  idempotencyKey: string,
): Promise<boolean> {
  const result = await sendEmail(sender.apiKey, {
    from: { email: sender.fromEmail, name: sender.fromName ?? undefined },
    to: { email: to },
    replyTo: sender.replyTo ? { email: sender.replyTo } : undefined,
    subject: mail.subject,
    text: mail.text,
    html: mail.html,
    idempotencyKey,
  });
  return result.success;
}
