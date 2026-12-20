import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

function sources(): string[] {
  return execFileSync(
    "git",
    [
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
      "-z",
      "--",
      "apps",
      "packages",
    ],
    { encoding: "utf-8", maxBuffer: 8_000_000 },
  )
    .split("\0")
    .filter(
      (p) =>
        /\.[cm]?[jt]sx?$/.test(p) &&
        !/(?:^|\/)(?:tests|__tests__)\/|\.(?:test|spec)\./.test(p),
    );
}

const namesActivityHeader = (text: string) =>
  /STAFF_ACTIVITY_HEADER|x-asym-activity/i.test(text);

test.each([
  'headers: { "x-asym-activity": "1" }',
  'headers: { "X-Asym-Activity": "1" }',
  'headers.set("X-ASYM-ACTIVITY", "1")',
  'headers: { [STAFF_ACTIVITY_HEADER]: "1" }',
])("the inventory finds a sender written %s", (text) => {
  expect(namesActivityHeader(text)).toBe(true);
});

test("only the shared reporter sends the staff activity signal", () => {
  const naming = sources().filter((p) =>
    namesActivityHeader(readFileSync(p, "utf-8")),
  );

  expect(naming.sort()).toEqual([
    "packages/auth/staff-session.ts",
    "packages/database/session-activity.ts",
    "packages/ui/components/staff-idle-limit.tsx",
  ]);
});
