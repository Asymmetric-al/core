import { describe, expect, it } from "vitest";

import {
  CAPABILITY_BUNDLES,
  ROLE_DEFAULT_BUNDLES,
} from "../../../../packages/auth/capabilities/bundles";

const held = (subject: string) => {
  const bundles = Object.entries(ROLE_DEFAULT_BUNDLES).find(
    ([key]) => key === subject,
  );

  if (!bundles) {
    throw new Error(`Missing grant subject ${subject}`);
  }

  return new Set<string>(
    bundles[1].flatMap(
      (bundle): readonly string[] => CAPABILITY_BUNDLES[bundle],
    ),
  );
};

const SUBJECTS = Object.keys(ROLE_DEFAULT_BUNDLES);
const MEMBER = SUBJECTS.filter((subject) => subject.startsWith("member:"));
const STAFF = SUBJECTS.filter((subject) => !subject.startsWith("member:"));

describe("member and staff capabilities never meet, so a member row never passes a staff check (AL-2678 WP5 rest, D-16 ruling on Add Partner item 9)", () => {
  it("no capability is held by both a member subject and a staff subject or the tenant administrator", () => {
    const staff = new Set(STAFF.flatMap((subject) => [...held(subject)]));

    const shared = MEMBER.flatMap((subject) =>
      [...held(subject)].filter((capability) => staff.has(capability)),
    );

    expect(shared).toEqual([]);
  });

  it("partners.add, field_accounts.view_own (AL-1137) and expenses.submit_own (AL-1184) are held by member:missionary alone; member:donor holds nothing", () => {
    for (const own of [
      "partners.add",
      "field_accounts.view_own",
      "expenses.submit_own",
    ]) {
      expect(SUBJECTS.filter((subject) => held(subject).has(own))).toEqual([
        "member:missionary",
      ]);
    }

    expect([...held("member:missionary")]).toEqual([
      "partners.add",
      "field_accounts.view_own",
      "expenses.submit_own",
    ]);
    expect([...held("member:donor")]).toEqual([]);
  });
});
