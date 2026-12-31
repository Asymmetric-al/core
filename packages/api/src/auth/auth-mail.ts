import { decryptResendApiKey } from "../email/crypto";
import { readSystemTenantSender } from "../email/sender-secrets";

export interface AuthMail {
  subject: string;
  text: string;
  html: string;
}

export interface AuthSender {
  id: string;
  apiKey: string;
  fromEmail: string;
  fromName: string | null;
  replyTo: string | null;
}

export async function readAuthSender(
  tenantId: string,
): Promise<AuthSender | null> {
  const row = await readSystemTenantSender(tenantId);

  if (
    !row?.is_connected ||
    !row.domain_authenticated ||
    !row.resend_api_key_encrypted ||
    !row.default_from_email
  ) {
    return null;
  }

  return {
    id: row.id,
    apiKey: decryptResendApiKey(row.resend_api_key_encrypted),
    fromEmail: row.default_from_email,
    fromName: row.default_from_name,
    replyTo: row.reply_to_email,
  };
}

export const readSenderName = async (
  tenantId: string,
): Promise<string | null> =>
  (await readSystemTenantSender(tenantId))?.default_from_name ?? null;

const ESCAPES = new Map<string, string>([
  ["&", "&amp;"],
  ["<", "&lt;"],
  [">", "&gt;"],
  ['"', "&quot;"],
  ["'", "&#39;"],
]);

const escape = (value: string) =>
  value.replaceAll(/[&<>"']/g, (c) => ESCAPES.get(c) ?? c);

export function recoveryMail(
  organization: string | null,
  url: string,
): AuthMail {
  const name = organization ?? "your organization";

  const subject =
    organization === null
      ? "Reset your password"
      : `Reset your password for ${name}`;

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

export function accountClaimMail(name: string, url: string): AuthMail {
  const subject = `Add your giving history with ${name} to your account`;

  const text = [
    `Someone signed in to your account asked to add your giving history with ${name} to it.`,
    "",
    `To add it, open this link: ${url}`,
    "",
    "The link works once, in one browser, while you are signed in to this account, and expires in one hour. If you didn’t ask, ignore this email: nothing is added without it.",
  ].join("\n");

  const html = `<p>Someone signed in to your account asked to add your giving history with ${escape(name)} to it.</p><p><a href="${escape(url)}">Add your giving history</a></p><p>The link works once, in one browser, while you are signed in to this account, and expires in one hour. If you didn’t ask, ignore this email: nothing is added without it.</p>`;

  return { subject, text, html };
}

export function monthlyGiftProofMail(name: string, url: string): AuthMail {
  const subject = `Confirm your monthly gift to ${name}`;

  const text = [
    `Someone signed in to your account asked to confirm a monthly gift to ${name} that was given with this email address.`,
    "",
    `To confirm it, open this link: ${url}`,
    "",
    "The link works once, in one browser, while you are signed in to this account, and expires in 30 minutes. If you didn’t ask, ignore this email: nothing changes without it, and the gift can still be stopped from your account.",
  ].join("\n");

  const html = `<p>Someone signed in to your account asked to confirm a monthly gift to ${escape(name)} that was given with this email address.</p><p><a href="${escape(url)}">Confirm your monthly gift</a></p><p>The link works once, in one browser, while you are signed in to this account, and expires in 30 minutes. If you didn’t ask, ignore this email: nothing changes without it, and the gift can still be stopped from your account.</p>`;

  return { subject, text, html };
}

export function accountAddressMail(name: string, url: string): AuthMail {
  const subject = `The address of your donor account with ${name}`;

  const ending =
    "Keep it for next time. If you didn’t ask, ignore this email: nothing about your account has changed.";

  const text = [
    `Someone asked for the address of your donor account with ${name}.`,
    "",
    `You can sign in here: ${url}`,
    "",
    ending,
  ].join("\n");

  const html = `<p>Someone asked for the address of your donor account with ${escape(name)}.</p><p>You can sign in here: <a href="${escape(url)}">${escape(url)}</a></p><p>${escape(ending)}</p>`;

  return { subject, text, html };
}

export function registrationMail(name: string, url: string): AuthMail {
  const subject = `Finish creating your account with ${name}`;

  const text = [
    `Someone asked to create an account with ${name} for this address. Finishing it also adds any giving history ${name} can match to you by this address.`,
    "",
    `To choose your password and finish, open this link: ${url}`,
    "",
    "The link works once, in one browser, and expires in 30 minutes. If you didn’t ask, ignore this email: without it no account is finished and no giving history is added.",
  ].join("\n");

  const html = `<p>Someone asked to create an account with ${escape(name)} for this address. Finishing it also adds any giving history ${escape(name)} can match to you by this address.</p><p><a href="${escape(url)}">Choose your password</a></p><p>The link works once, in one browser, and expires in 30 minutes. If you didn’t ask, ignore this email: without it no account is finished and no giving history is added.</p>`;

  return { subject, text, html };
}

export function signInMail(name: string, url: string, code: string): AuthMail {
  const subject = `Sign in to ${name}`;
  const shown = `${code.slice(0, 4)} ${code.slice(4)}`;

  const ending = `The link and the code belong together: use one of them, once, within 30 minutes. If you don’t have an account with ${name} yet, this creates one and adds any giving history ${name} can match to you by this address. Don’t pass the code on. If you didn’t ask, ignore this email: without it nobody is signed in and nothing is created.`;

  const text = [
    `Someone asked to sign in to ${name} with this address.`,
    "",
    `To sign in, open this link: ${url}`,
    "",
    `Or enter this code on the page where you asked: ${shown}`,
    "",
    ending,
  ].join("\n");

  const html = `<p>Someone asked to sign in to ${escape(name)} with this address.</p><p><a href="${escape(url)}">Sign in to ${escape(name)}</a></p><p>Or enter this code on the page where you asked: <strong>${shown}</strong></p><p>${escape(ending)}</p>`;

  return { subject, text, html };
}

export function invitationMail(
  organization: string | null,
  url: string,
  role: "staff" | "missionary",
): AuthMail {
  const name = organization ?? "your organization";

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

export function addressChangeCurrentMail(name: string, url: string): AuthMail {
  const subject = `Confirm the change of your sign-in e-mail for ${name}`;

  const ending =
    "The link works once, in one browser, and expires in an hour. Your sign-in e-mail changes only when this link and the one sent to the new address are both confirmed. If you didn’t ask, ignore this email and change your password.";

  const text = [
    `Someone asked to change the sign-in e-mail of your account with ${name} to another address.`,
    "",
    `To confirm, open this link: ${url}`,
    "",
    ending,
  ].join("\n");

  const html = `<p>Someone asked to change the sign-in e-mail of your account with ${escape(name)} to another address.</p><p><a href="${escape(url)}">Confirm the change</a></p><p>${escape(ending)}</p>`;

  return { subject, text, html };
}

export function addressChangeNewMail(name: string, url: string): AuthMail {
  const subject = `Confirm your new sign-in e-mail for ${name}`;

  const ending =
    "The link works once, in one browser, and expires in an hour. The change happens only when this link and the one sent to the current address are both confirmed. If you didn’t ask, ignore this email.";

  const text = [
    `Someone asked to use this address to sign in to an account with ${name}.`,
    "",
    `To confirm, open this link: ${url}`,
    "",
    ending,
  ].join("\n");

  const html = `<p>Someone asked to use this address to sign in to an account with ${escape(name)}.</p><p><a href="${escape(url)}">Confirm this address</a></p><p>${escape(ending)}</p>`;

  return { subject, text, html };
}

export function addressChangedMail(organization: string | null): AuthMail {
  const name = organization?.trim() || "your organization";
  const subject = `Your sign-in e-mail for ${name} was changed`;
  const sentence = `The sign-in e-mail of your account with ${name} was changed to another address. If you didn’t make this change, contact ${name} right away.`;

  return { subject, text: sentence, html: `<p>${escape(sentence)}</p>` };
}
