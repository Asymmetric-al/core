// @vitest-environment jsdom
import { createRequire } from "node:module";
import path from "node:path";

import tailwindPostcss from "@tailwindcss/postcss";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  SidebarGroupAction,
  SidebarMenuAction,
  SidebarProvider,
} from "../../../../packages/ui/components/shadcn/sidebar";

const repoRoot = path.resolve(import.meta.dirname, "../../../..");
const MINIMUM_TARGET = 24;

const node = z.object({
  type: z.string(),
  prop: z.string().optional(),
  value: z.string().optional(),
  selector: z.string().optional(),
  name: z.string().optional(),
  params: z.string().optional(),
  nodes: z.array(z.unknown()).optional(),
});

function pixels(value: string) {
  const scale = /^calc\(var\(--spacing\) \* ([\d.]+)\)$/.exec(value)?.[1];

  return scale === undefined ? Number.NaN : Number(scale) * 4;
}

function utilitySizes(parent: unknown): number[] {
  const { type, prop, value, selector, nodes } = node.parse(parent);

  if (type === "decl") {
    return prop === "width" || prop === "height" ? [pixels(value ?? "")] : [];
  }

  return /::after| > /.test(selector ?? "")
    ? []
    : (nodes ?? []).flatMap(utilitySizes);
}

function targetSizes(root: unknown): number[] {
  return (node.parse(root).nodes ?? [])
    .filter((item) => {
      const { name, params } = node.parse(item);

      return name === "layer" && params === "utilities";
    })
    .flatMap(utilitySizes);
}

async function compiledSizes(classes: string) {
  const load = createRequire(
    createRequire(path.join(repoRoot, "package.json")).resolve(
      "@tailwindcss/postcss",
    ),
  );

  const postcss = z
    .function({ input: [z.array(z.unknown())], output: z.unknown() })
    .parse(load("postcss"));

  const processor = postcss([
    tailwindPostcss({ base: repoRoot, optimize: false }),
  ]);

  const { process: compile } = z
    .object({
      process: z.function({
        input: [z.string(), z.strictObject({ from: z.string() })],
      }),
    })
    .parse(processor);

  const result: unknown = await compile.call(
    processor,
    `@import "tailwindcss" source(none);\n@source inline(${JSON.stringify(classes)});`,
    { from: path.join(repoRoot, "packages/ui/styles/sidebar-target.css") },
  );

  return targetSizes(z.object({ root: z.unknown() }).parse(result).root);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("FR-75 (e): sidebar icon actions are at least 24 by 24 pixels (WCAG 2.5.8)", () => {
  it.each([
    ["menu action", SidebarMenuAction],
    ["group action", SidebarGroupAction],
  ] as const)(
    "no viewport or pointer sizes the %s below the minimum target",
    async (_, Action) => {
      vi.stubGlobal("matchMedia", (media: string) =>
        Object.assign(new EventTarget(), { media, matches: false }),
      );
      render(
        <SidebarProvider>
          <Action>Show pages</Action>
        </SidebarProvider>,
      );

      const sizes = await compiledSizes(
        screen.getByRole("button", { name: "Show pages" }).className,
      );

      expect(sizes.length).toBeGreaterThan(0);
      expect(Math.min(...sizes)).toBeGreaterThanOrEqual(MINIMUM_TARGET);
    },
  );
});
