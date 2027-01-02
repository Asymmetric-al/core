import type { AuthMail } from "../../auth/auth-mail";

const ENDING =
  "The code works once, in the browser where you asked, for 10 minutes. Don’t pass it on. If you didn’t ask, ignore this email and change your password: your account stays open without the code.";

export function closureCodeMail(code: string): AuthMail {
  const shown = `${code.slice(0, 4)} ${code.slice(4)}`;

  const asked =
    "Someone signed in to your account asked to close it, everywhere this sign-in is used.";

  const enter = "To go on, enter this code on the page where you asked:";

  return {
    subject: "Your code to close your account",
    text: [asked, "", `${enter} ${shown}`, "", ENDING].join("\n"),
    html: `<p>${asked}</p><p>${enter} <strong>${shown}</strong></p><p>${ENDING}</p>`,
  };
}
