import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

test.each([
  ["care", "Member Care"],
  ["care/directory", "Care directory"],
  ["care/directory/[id]", "Care profile"],
  ["care/intakes/[id]", "Conversation from Support"],
  ["care/settings", "Care rules"],
  ["mobilize", "Mobilize"],
  ["mobilize/locations", "Locations"],
])(
  "gives %s its own title without changing its server wrapper",
  (route, title) => {
    const source = readFileSync(
      new URL(
        `../../../../../../apps/admin/app/(app)/${route}/page.tsx`,
        import.meta.url,
      ),
      "utf-8",
    );

    expect(source).toContain(`title: "${title}"`);
    expect(source).toContain("export const metadata: Metadata");
    expect(source).toContain("return <PageClient />");
    expect(source).not.toContain('"use client"');
  },
);
