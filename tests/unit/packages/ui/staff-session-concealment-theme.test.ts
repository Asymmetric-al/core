import { readFileSync } from "node:fs";

import { assert, describe, expect, it } from "vitest";
import postcss from "../../../../apps/admin/node_modules/postcss";

const sheet = postcss.parse(
  readFileSync(
    new URL("../../../../packages/ui/styles/globals.css", import.meta.url),
    "utf-8",
  ),
);

const CONCEALED = "[data-staff-session-concealed]";
const COVER = ".staff-session-status-portal";

function hidesWholly(rule: postcss.Rule): boolean {
  return rule.nodes.some(
    (node) =>
      node.type === "decl" &&
      node.prop === "display" &&
      node.value === "none" &&
      node.important,
  );
}

describe("the shared theme's rules for a covered staff page (AL-2671, ADR 0021)", () => {
  const rules: postcss.Rule[] = [];
  const selectors: string[] = [];

  sheet.walkRules((rule) => {
    selectors.push(...rule.selectors);

    if (rule.selector.includes(CONCEALED) && rule.selector.includes(" > ")) {
      rules.push(rule);
    }
  });

  it("hide everything beside the cover, on screen and in print alike", () => {
    const [rule, ...others] = rules;

    assert.isDefined(rule);
    expect(others).toEqual([]);
    expect(rule.selector.replaceAll(/\s+/g, " ")).toBe(
      `body:has(${CONCEALED}) > :not(${COVER})`,
    );
    expect(hidesWholly(rule)).toBe(true);
    expect(rule.parent?.type, "inside no media query").toBe("root");
  });

  it("leave no way to mark an element or a page as shown after the session ended", () => {
    expect(
      selectors.filter(
        (selector) =>
          selector.includes("data-staff-session-status") ||
          selector.includes("data-staff-session-ended"),
      ),
    ).toEqual([]);
  });
});
