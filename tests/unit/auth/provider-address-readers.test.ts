import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../..", import.meta.url));

const ASKS_PROVIDER =
  /\/auth\/v1\b|\b(?:generateProviderToken|confirmedLoginAddress)\(|\.(?:getUser|getClaims|getSession|getUserById|listUsers|createUser|updateUserById|updateUser|signInWithPassword|verifyOtp|generateLink)\(|import[^;]*\b(?:User|Session)\b[^;]*from "@supabase/;

const TAKES_ADDRESS = new RegExp(
  [
    String.raw`\b(?:user|person|claims)\??\.email\b`,
    String.raw`\{[^{}]*\bemail\b[^{}]*\}\s*=\s*[^;]*\b(?:user|person|claims)\b`,
    String.raw`\b(?:user|person|claims):\s*\{[^{}]*\bemail\b(?!\??:\s*string)[^{}]*\}[^;=]*=[^=>]`,
    String.raw`\{[^{}]*\bemail\b[^{}]*\}:\s*User\b`,
  ].join("|"),
  "u",
);

const ONLY_ASKS_WHETHER_THERE_IS_ONE = new Map([
  [
    "packages/api/src/auth/account-claim-request.ts",
    "return data.user?.email?.trim() ? data.user : null;",
  ],
]);

const NAMES_ADDRESS = /\bemail\b|\bloginMailbox\b/;
const OWNER = "packages/auth/login-mailbox.ts";

const THROUGH_MAILBOX = [
  "apps/donor/app/(public)/(solid)/checkout/page.tsx",
  "packages/api/src/auth/account-claim-request.ts",
  "packages/api/src/auth/doorway-password.ts",
  "packages/api/src/auth/email-change-request.ts",
  "packages/api/src/auth/password.ts",
  "packages/api/src/auth/session.ts",
  "packages/api/src/auth/signed-in-person.ts",
  "packages/api/src/donate/guest/intake-route.ts",
  "packages/auth/auth-screen.ts",
  "packages/auth/context.ts",
];

const WITHOUT_MAILBOX = {
  "apps/admin/src/cms/auth/supabase-strategy.ts": "staff alone",
  "packages/api/src/auth/auth-links.ts": "the calls to the auth server",
  "packages/api/src/auth/demo-account.ts":
    "the configured demo address, refused on an organization's address",
  "packages/api/src/auth/doorway-invitation.ts": "the invited address",
  "packages/api/src/auth/doorway-session.ts":
    "the server checks the same login when it resumes confirmation",
  "packages/api/src/auth/invitation-link.ts": "the invited address",
  "packages/api/src/auth/link-request.ts": "the address the visitor typed",
  "packages/api/src/auth/sign-in.ts": "the address the visitor typed",
  "packages/api/src/eve/session-ownership/identity.ts":
    "keeps the address empty",
  "packages/api/src/operator/core-handoff.ts": "platform operators alone",
  "packages/api/src/operator/mfa.ts": "platform operators alone",
  "packages/database/scripts/seed-demo-users.ts": "a local demo database",
};

const sources = execFileSync(
  "git",
  [
    "ls-files",
    "-co",
    "--exclude-standard",
    "packages/*.ts",
    "packages/*.tsx",
    "apps/*.ts",
    "apps/*.tsx",
  ],
  { cwd: root, encoding: "utf-8", maxBuffer: 64 * 1024 * 1024 },
)
  .split("\n")
  .filter(
    (path) => path !== "" && !/\.(?:test|spec)\.|\/tests\/|\/e2e\//.test(path),
  );

const textOf = (path: string) => readFileSync(`${root}/${path}`, "utf-8");

const readers = sources
  .map((path) => ({ path, text: textOf(path) }))
  .filter(
    ({ path, text }) =>
      path !== OWNER && ASKS_PROVIDER.test(text) && NAMES_ADDRESS.test(text),
  );

describe("who reads the address of a login at the auth server", () => {
  it("is this list, so that a donor's generated address is never taken for their own", () => {
    expect(readers.map(({ path }) => path).toSorted()).toEqual(
      [...THROUGH_MAILBOX, ...Object.keys(WITHOUT_MAILBOX)].toSorted(),
    );
  });

  it.each(THROUGH_MAILBOX)("asks for the mailbox in %s", (path) => {
    const presence = ONLY_ASKS_WHETHER_THERE_IS_ONE.get(path);
    const text = textOf(path);
    expect(text).toMatch(/\bloginMailbox\(/);

    const read = presence === undefined ? text : text.replace(presence, "");
    expect(read.length === text.length).toBe(presence === undefined);
    expect(read).not.toMatch(TAKES_ADDRESS);
  });

  it.each([
    "const address = user.email;",
    "const address = data.user?.email?.trim();",
    "const { email } = user;",
    "const { id, email: address } = data.user;",
    "const { email } = (await client.auth.getUser()).data.user;",
    "const { data: { user: { email } } } = await client.auth.getUser();",
    "const addressOf = ({ email }: User) => email;",
  ])("knows %j as a reading of the provider's address", (line) => {
    expect(line).toMatch(TAKES_ADDRESS);
  });

  it.each([
    "const email = await loginMailbox(session, user);",
    "const { email } = login;",
    "return { user: { id: user.id, email: mailbox } };",
    "function land(user: { id: string; email?: string }) { const id = user.id; }",
  ])("leaves %j alone", (line) => {
    expect(line).not.toMatch(TAKES_ADDRESS);
  });
});
