import { readFileSync } from "node:fs";
import path from "node:path";

import { assert, describe, expect, it } from "vitest";

import { Pages } from "../../../../apps/admin/src/cms/collections/pages";

function field(name: string) {
  const found = Pages.fields.find(
    (entry) => "name" in entry && entry.name === name,
  );

  assert.isDefined(found, `${Pages.slug}.${name}`);

  return found;
}

/** CSS with each whitespace run as one space, so wrapped selectors match. */
const payloadStyles = readFileSync(
  path.join(process.cwd(), "apps/admin/src/styles/payloadStyles.css"),
  "utf-8",
).replaceAll(/\s+/g, " ");

describe("A giving or project page's source ID in the Studio editor (D-18: WP6 part 2b keeps both IDs on the one pages collection)", () => {
  it.each([
    ["missionaryId", "missionary"],
    ["fundId", "project"],
  ] as const)(
    "%s sits with the secondary fields, read-only, shown only for a %s page",
    (name, family) => {
      const source = field(name);

      const condition = source.admin?.condition;
      assert.isDefined(condition);

      const context = {
        blockData: {},
        operation: "update",
        path: [name],
        user: null,
      } satisfies Parameters<typeof condition>[2];

      expect(source.admin?.position).toBe("sidebar");
      expect(source.admin).toHaveProperty("readOnly", true);
      expect(condition({ family }, {}, context)).toBe(true);
      expect(condition({ family: "standard" }, {}, context)).toBe(false);
    },
  );

  it("stacks Payload's sidebar fields under the main fields in the Studio editor", () => {
    expect(payloadStyles).toContain(
      ".payload-native-edit .document-fields { display: block;",
    );
    expect(payloadStyles).toMatch(
      /\.payload-native-edit \.document-fields__sidebar-wrap \{[^}]*position: static;[^}]*width: 100%;/,
    );
  });
});
