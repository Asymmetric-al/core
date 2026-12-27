import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "../../../..");

const SERVICE = "packages/api/src/starting-guide/service.ts";

const COMMANDS = [
  "read_workspace_guide",
  "save_workspace_guide_draft",
  "publish_workspace_guide",
  "disable_workspace_guide",
  "read_offered_starting_guide",
  "starting_guide_invitation_hidden",
  "set_starting_guide_invitation_hidden",
];

const read = (file: string) => readFileSync(path.resolve(ROOT, file), "utf-8");

const naming = (pattern: string) =>
  execFileSync(
    "git",
    ["grep", "--untracked", "-lE", pattern, "--", "apps", "packages"],
    { cwd: ROOT, encoding: "utf-8" },
  )
    .trim()
    .split("\n")
    .toSorted();

describe("AL-2147: one way in to the starting guide", () => {
  it("names the guide's tables and commands in the service alone, besides the generated types", () => {
    expect(
      naming(
        [
          "workspace_guides",
          "workspace_guide_[a-z]+s\\b",
          "hidden_guide_invitations",
          ...COMMANDS,
        ].join("|"),
      ),
    ).toStrictEqual([
      "packages/api/src/starting-guide/service.ts",
      "packages/database/types/supabase.generated.ts",
    ]);
  });

  it("reaches the database only through the seven commands", () => {
    const service = read(SERVICE);
    expect(service).not.toContain(".from(");
    expect(
      Array.from(
        service.matchAll(/\.rpc\(\s*"(?<name>[a-z_]+)"/gu),
        (match) => match.groups?.name,
      ),
    ).toStrictEqual(COMMANDS);
  });

  it("keeps every app route a re-export", () => {
    for (const [file, line] of [
      [
        "apps/admin/app/api/admin/starting-guide/route.ts",
        'export { GET, POST, PUT } from "@asym/api/admin/starting-guide";',
      ],
      [
        "apps/missionary/app/api/missionary/starting-guide/route.ts",
        'export { GET } from "@asym/api/missionary-portal/starting-guide";',
      ],
      [
        "apps/missionary/app/api/missionary/starting-guide/entry/route.ts",
        'export { GET_ENTRY as GET } from "@asym/api/missionary-portal/starting-guide";',
      ],
      [
        "apps/missionary/app/api/missionary/starting-guide/invitation/route.ts",
        'export {\n  GET_INVITATION as GET,\n  PUT_INVITATION as PUT,\n} from "@asym/api/missionary-portal/starting-guide";',
      ],
    ] as const) {
      expect(read(file).trim()).toBe(line);
    }
  });
});
