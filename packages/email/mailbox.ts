import { domainToASCII, domainToUnicode } from "node:url";

export const MAILBOX_POLICY = "mailbox/1";

const LONGEST_INPUT = 320;
const LONGEST_MAILBOX = 254;
const LONGEST_LOCAL = 64;
const LONGEST_DOMAIN = 253;

const LOCAL = /^[\w!#$%&'*+/=?^`{|}~-]+(?:\.[\w!#$%&'*+/=?^`{|}~-]+)*$/;
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const ENCODED = "xn--";
const NUMBER = /^\d+$/;

function isSameLabel(label: string, typed: string): boolean {
  if (!LABEL.test(label)) {
    return false;
  }

  if (!label.startsWith(ENCODED)) {
    return typed === label;
  }

  const shown = domainToUnicode(label);

  return shown !== label && (typed === label || typed === shown);
}

export function normalizeDomain(value: string): string | null {
  if (value.length > LONGEST_INPUT) {
    return null;
  }

  const ascii = domainToASCII(value);
  const labels = ascii.split(".");
  const typed = value.normalize("NFC").split(".");
  const top = labels.at(-1) ?? "";

  if (
    ascii.length > LONGEST_DOMAIN ||
    labels.length < 2 ||
    labels.length !== typed.length ||
    NUMBER.test(top)
  ) {
    return null;
  }

  return labels.every((label, index) =>
    isSameLabel(label, (typed[index] ?? "").toLowerCase()),
  )
    ? ascii
    : null;
}

export function normalizeMailbox(value: string): string | null {
  if (value.length > LONGEST_INPUT) {
    return null;
  }

  const at = value.lastIndexOf("@");
  const local = value.slice(0, Math.max(at, 0));

  if (local.length > LONGEST_LOCAL || !LOCAL.test(local)) {
    return null;
  }

  const domain = normalizeDomain(value.slice(at + 1));

  if (domain === null) {
    return null;
  }

  const mailbox = `${local}@${domain}`;

  return mailbox.length > LONGEST_MAILBOX ? null : mailbox;
}
