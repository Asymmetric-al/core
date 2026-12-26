import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";
import postcss from "../../../../apps/admin/node_modules/postcss";

const sheet = postcss.parse(
  readFileSync(
    new URL("../../../../packages/ui/styles/globals.css", import.meta.url),
    "utf-8",
  ),
);

const selectors = new Set<string>();
const touchTargets: string[][] = [];
const keyframes = new Map<string, Map<string, string>>();
const customProperties = new Map<string, string>();

sheet.walkRules((rule) => {
  for (const selector of rule.selectors) {
    selectors.add(selector);
  }
});

sheet.walkAtRules("media", (media) => {
  if (media.params !== "(pointer: coarse)") {
    return;
  }

  media.walkRules((rule) => {
    if (
      rule.nodes.some(
        (node) =>
          node.type === "decl" &&
          node.prop === "min-height" &&
          node.value === "var(--touch-target-min)",
      )
    ) {
      touchTargets.push(rule.selectors);
    }
  });
});

sheet.walkAtRules("keyframes", (rule) => {
  const heights = new Map<string, string>();

  rule.walkRules((frame) => {
    frame.walkDecls("height", (declaration) => {
      heights.set(frame.selector, declaration.value);
    });
  });

  keyframes.set(rule.params, heights);
});

sheet.walkDecls(/^--/, (declaration) => {
  customProperties.set(declaration.prop, declaration.value);
});

const KEPT_SELECTORS = [
  ".container-narrow",
  ".card-padding",
  ".py-responsive-section",
  ".touch-target-lg",
  ".safe-area-bottom",
  ".truncate-2",
  ".text-balance",
  ".page-header",
  ".react-email-builder-wrapper",
];

describe("packages/ui globals.css utilities, motion, and touch targets", () => {
  it.each(KEPT_SELECTORS)("keeps the documented or live %s", (selector) => {
    expect(selectors.has(selector)).toBe(true);
  });

  it.each([
    ["collapsible-down", "0", "var(--collapsible-panel-height)"],
    ["collapsible-up", "var(--collapsible-panel-height)", "0"],
  ])("animates %s with the Base UI panel height", (name, from, to) => {
    expect(keyframes.get(name)?.get("from")).toBe(from);
    expect(keyframes.get(name)?.get("to")).toBe(to);
    expect(customProperties.get(`--animate-${name}`)?.split(/\s+/)[0]).toBe(
      name,
    );
  });

  it("keeps the inline-link opt-out in the coarse-pointer minimum", () => {
    const controls = touchTargets.find((list) =>
      list.includes('[role="button"]'),
    );

    expect(controls).toContain("a:not(.inline-link)");
    expect(controls).not.toContain("a");
  });

  it("keeps the sidebar menu button class in the coarse-pointer minimum", () => {
    const navigation = touchTargets.find((list) => list.includes("nav a"));

    expect(navigation).toContain(".sidebar-menu-button");
  });
});
