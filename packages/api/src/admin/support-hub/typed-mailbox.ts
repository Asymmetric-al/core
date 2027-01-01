import { normalizeMailbox } from "@asym/email/mailbox";
import { z } from "zod";

const LONGEST_ADDRESS = 254;
const LONGEST_PERSON = 64;

function problemOf(typed: string): string {
  if (/[<>"]/.test(typed)) {
    return "Enter only the address, without a name or brackets.";
  }

  const [person = "", domain = "", ...others] = typed.split("@");

  if (others.length > 0 || /[\s,;]/.test(typed)) {
    return "Enter one email address, without spaces or commas.";
  }

  if (person === "" || domain === "") {
    return "Enter a full email address, such as care@example.org.";
  }

  if (person.length > LONGEST_PERSON || typed.length > LONGEST_ADDRESS) {
    return "This address is too long.";
  }

  if (/^\.|\.\.|\.$/.test(person)) {
    return "Check the part before the @. It can’t start or end with a dot, or have two dots together.";
  }

  if (normalizeMailbox(`care@${domain}`) === null) {
    return "Check the part after the @. It should look like example.org.";
  }

  return "Support Hub can’t use this address yet. The part before the @ can only have the letters a to z, numbers and signs such as a dot or a plus.";
}

export const typedMailboxSchema = z.string().transform((value, context) => {
  const typed = value.trim();

  if (typed === "") {
    return null;
  }

  const mailbox = normalizeMailbox(typed);

  if (mailbox === null) {
    context.addIssue({ code: "custom", message: problemOf(typed) });

    return z.NEVER;
  }

  return mailbox;
});
