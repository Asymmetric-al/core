import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";
import { z } from "zod";

const root = path.resolve(import.meta.dirname, "../../../../..");

const read = (file: string) => readFileSync(path.join(root, file), "utf-8");

const { entries } = z
  .object({
    entries: z.array(z.object({ path_ref: z.string(), reason: z.string() })),
  })
  .parse(JSON.parse(read("docs/security/service-role-client-allowlist.json")));

const commands = [
  ...read("packages/api/src/email/frozen-mail.ts").matchAll(
    /"(mail_frozen_[a-z_]+)"/gu,
  ),
].map(([, name]) => name);

const reasonsOf = (ref: string) =>
  entries
    .filter(
      ({ path_ref, reason }) =>
        path_ref === ref && reason.includes("mail_frozen_"),
    )
    .map(({ reason }) => reason);

describe("the access record of mail whose text a person wrote", () => {
  it.each([
    ["P-email-sender-secrets", "mail_frozen_due"],
    ["P3-mail-schedule", null],
  ])("names every command that %s reaches", (ref, elsewhere) => {
    const [reason, ...others] = reasonsOf(ref);

    expect(others).toEqual([]);
    expect(commands).toContain("mail_frozen_settle_after");

    for (const command of commands.filter((name) => name !== elsewhere)) {
      expect(reason).toMatch(new RegExp(`public\\.${command}\\b`, "u"));
    }
  });

  it("says that the schedule may make the first call", () => {
    expect(reasonsOf("P3-mail-schedule")[0]).toContain(
      "a reply that a person already sent and that was never handed to the provider, or whose call got no answer",
    );
  });
});
