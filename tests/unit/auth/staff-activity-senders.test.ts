import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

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
    { encoding: "utf8", maxBuffer: 8_000_000 },
  )
    .split("\0")
    .filter(
      (p) =>
        /\.[cm]?[jt]sx?$/.test(p) &&
        !/(?:^|\/)(?:tests|__tests__)\/|\.(?:test|spec)\./.test(p),
    );
}

it("only the shared reporter sends the staff activity signal", () => {
  const naming = sources().filter((p) =>
    /STAFF_ACTIVITY_HEADER|x-asym-activity/.test(readFileSync(p, "utf8")),
  );
  expect(naming.sort()).toEqual([
    "packages/auth/staff-session.ts",
    "packages/database/session-activity.ts",
    "packages/ui/components/staff-idle-limit.tsx",
  ]);
});

it.each([
  ["apps/admin/app/(app)/layout.tsx", "Mission Control"],
  ["apps/admin/app/(payload)/layout.tsx", "Mission Control"],
  ["apps/missionary/app/layout.tsx", "Missionary Dashboard"],
  [
    "apps/donor/app/(dashboard)/donor-dashboard/layout.tsx",
    "{siteConfig.name}",
  ],
])(
  "%s mounts the reporter from the deadlines Proxy forwarded, naming %s",
  (file, name) => {
    expect(readFileSync(file, "utf8")).toContain(
      "<StaffIdleLimitFromRequest appName=" +
        (name.startsWith("{") ? name : '"' + name + '"') +
        " />",
    );
  },
);

it("the reporter renders only from the deadlines Proxy forwarded", () => {
  expect(
    readFileSync(
      "packages/ui/components/staff-idle-limit-from-request.tsx",
      "utf8",
    ),
  ).toContain("readStaffDeadlines(await headers())");
});
