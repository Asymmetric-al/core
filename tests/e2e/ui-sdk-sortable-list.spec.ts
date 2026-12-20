import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { ConsoleMessage, Page } from "@playwright/test";
import { z } from "zod";

import { compileTailwindCss } from "./helpers/compile-tailwind-css";

// Browser proof for Core's UI SDK sortable list
// (packages/ui/components/primitives/sortable-list.tsx) and agent bridge
// (agent-bridge.tsx): server HTML hydrates, the handle reorders with the
// keyboard and a real pointer drag, screen readers hear each step, touch
// targets fit, and the bridge moves a row through WebMCP. Chromium has no
// `document.modelContext`, so WebMCP runs against a stand-in that records the
// tools: that proves Core's wiring, not a browser agent.

const root = process.cwd();
const fixture = "tests/e2e/fixtures/ui-sdk-sortable-list.tsx";

const bundleState = {
  temporaryDirectory: "",
  javascript: "",
  css: "",
  serverHtml: "",
};

type JsonPrimitive = string | number | boolean | null;

type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

type Tool = { name: string; execute: (input: unknown) => Promise<JsonValue> };

declare global {
  interface Window {
    __sortableTools?: Map<string, Tool>;
  }
}

function requireValue<T>(value: T | undefined | null, label: string): T {
  if (value === undefined || value === null) {
    throw new Error(`Expected ${label}.`);
  }

  return value;
}

const consoleType = (message: ConsoleMessage) => message.type();

const listedEntriesSchema = z.array(
  z.object({
    label: z.string().optional(),
    items: z
      .array(z.object({ value: z.string(), label: z.string() }))
      .optional(),
  }),
);

const actRefusalSchema = z.object({
  ok: z.boolean(),
  error: z.object({ message: z.string() }).optional(),
});

test.beforeAll(async () => {
  bundleState.temporaryDirectory = await mkdtemp(
    path.join(os.tmpdir(), "core-sortable-"),
  );
  const bundle = path.join(bundleState.temporaryDirectory, "fixture.js");
  execFileSync(
    "bun",
    [
      "--no-env-file",
      "build",
      fixture,
      "--target=browser",
      "--format=iife",
      "--define",
      'process.env.NODE_ENV="development"',
      "--outfile",
      bundle,
    ],
    { cwd: root, stdio: "pipe", timeout: 120_000 },
  );
  bundleState.javascript = await readFile(bundle, "utf-8");
  bundleState.serverHtml = execFileSync(
    "bun",
    [
      "--no-env-file",
      "-e",
      `import React from "react";
       import { renderToString } from "react-dom/server";
       import { App } from "./${fixture}";
       console.log(renderToString(React.createElement(App)));`,
    ],
    { cwd: root, encoding: "utf-8", timeout: 60_000 },
  ).trim();
  const stylesheet = path.join(root, "packages/ui/styles/globals.css");
  bundleState.css = await compileTailwindCss(stylesheet, {
    base: root,
    optimize: false,
  });
});

test.afterAll(async () => {
  if (bundleState.temporaryDirectory) {
    await rm(bundleState.temporaryDirectory, { recursive: true, force: true });
  }
});

/** Records what UI SDK registers, before any page script runs. */
const webMcpStandIn = () => {
  const tools = new Map<string, Tool>();
  window.__sortableTools = tools;
  Object.defineProperty(document, "modelContext", {
    configurable: true,
    value: {
      registerTool(tool: Tool, options?: { signal?: AbortSignal }) {
        tools.set(tool.name, tool);
        options?.signal?.addEventListener("abort", () => {
          tools.delete(tool.name);
        });

        return Promise.resolve();
      },
    },
  });
};

async function mount(page: Page, { webMcp = false } = {}) {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (consoleType(message) === "error") {
      errors.push(message.text());
    }
  });
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.setContent(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>UI SDK sortable list</title></head><body><div id="root">${bundleState.serverHtml}</div></body></html>`,
  );
  await page.addStyleTag({ content: bundleState.css });

  if (webMcp) {
    await page.evaluate(webMcpStandIn);
  }

  await page.addScriptTag({ content: bundleState.javascript });
  await expect(page.locator("html")).toHaveAttribute("data-hydrated", "true");

  return errors;
}

const list = (page: Page) => page.getByRole("list", { name: "Macro actions" });

const handle = (page: Page, name: string) =>
  page.getByRole("button", { name: `Move ${name}`, exact: true });

const saved = (page: Page) => page.getByRole("status", { name: "Saved order" });

const rowText = (page: Page) =>
  list(page)
    .getByRole("listitem")
    .evaluateAll((rows) =>
      rows.map((row) => row.querySelector("[data-step]")?.textContent),
    );

const announced = (page: Page) =>
  page.evaluate(
    () => document.querySelector('[aria-live="assertive"]')?.textContent ?? "",
  );

for (const width of [375, 1280]) {
  test(`reorders from the handle with the keyboard and announces each step at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const errors = await mount(page);

    await expect(list(page)).toHaveAttribute(
      "aria-roledescription",
      "sortable list",
    );
    expect(await rowText(page)).toEqual([
      "Assign to agent",
      "Add label",
      "Add private note",
      "Change status",
    ]);
    // Each handle describes how to use it.
    await expect(handle(page, "Add private note")).toHaveAccessibleDescription(
      /Press Space or Enter to pick up this row/,
    );

    await page.getByRole("button", { name: "Before list" }).focus();
    await page.keyboard.press("Tab");
    await expect(handle(page, "Assign to agent")).toBeFocused();

    await handle(page, "Add private note").focus();
    await page.keyboard.press("Space");
    await expect(handle(page, "Add private note")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect
      .poll(() => announced(page))
      .toMatch(/Picked up .*Add private note/);
    await page.keyboard.press("ArrowUp");
    await expect.poll(() => announced(page)).toMatch(/position 2 of 4/);
    await page.keyboard.press("Home");
    await expect.poll(() => announced(page)).toMatch(/position 1 of 4/);
    // Nothing is saved while the row is still picked up.
    await expect(saved(page)).toHaveText("assign,label,note,status");
    await page.keyboard.press("Space");
    await expect(saved(page)).toHaveText("note,assign,label,status");
    await expect
      .poll(() => announced(page))
      .toMatch(/Dropped .*position 1 of 4/);
    // Focus stays on the moved row's handle.
    await expect(handle(page, "Add private note")).toBeFocused();
    await expect(handle(page, "Add private note")).toHaveAttribute(
      "aria-pressed",
      "false",
    );

    // Escape puts a picked-up row back and saves nothing.
    await page.keyboard.press("Space");
    await page.keyboard.press("End");
    await page.keyboard.press("Escape");
    await expect(saved(page)).toHaveText("note,assign,label,status");
    expect(await rowText(page)).toEqual([
      "Add private note",
      "Assign to agent",
      "Add label",
      "Change status",
    ]);

    expect(
      await page.evaluate(() => window.__changes?.map((c) => c.reason)),
    ).toEqual(["move-key"]);
    expect(await page.evaluate(() => window.__recoverableErrors ?? [])).toEqual(
      [],
    );

    const axe = await new AxeBuilder({ page })
      .include("main")
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();

    expect(axe.violations).toEqual([]);
    expect(errors).toEqual([]);
  });
}

test("reorders by dragging a row's handle with the pointer", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const errors = await mount(page);
  const fromRaw = await handle(page, "Assign to agent").boundingBox();
  const toRaw = await list(page).getByRole("listitem").nth(2).boundingBox();
  expect(fromRaw && toRaw).toBeTruthy();
  const from = requireValue(fromRaw, "drag source bounding box");
  const to = requireValue(toRaw, "drag target bounding box");

  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();

  for (let step = 1; step <= 12; step += 1) {
    await page.mouse.move(
      from.x + from.width / 2,
      from.y + ((to.y + to.height * 0.75 - from.y) * step) / 12,
    );
  }

  await page.mouse.up();
  await expect(saved(page)).toHaveText("label,note,assign,status");
  expect(
    await page.evaluate(() => window.__changes?.map((c) => c.reason)),
  ).toEqual(["drag"]);
  expect(errors).toEqual([]);
});

test("keeps each handle a 44px touch target on coarse pointers", async ({
  browser,
}) => {
  const context = await browser.newContext({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 375, height: 800 },
  });

  const page = await context.newPage();

  try {
    await mount(page);
    expect(
      await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
    ).toBe(true);

    const sizes = await list(page)
      .getByRole("button", { name: /^Move / })
      .evaluateAll((handles) =>
        handles.map((element) => {
          const box = element.getBoundingClientRect();

          return [box.width, box.height];
        }),
      );

    expect(sizes).toHaveLength(4);

    for (const [boxWidth, boxHeight] of sizes) {
      expect(boxWidth).toBeGreaterThanOrEqual(44);
      expect(boxHeight).toBeGreaterThanOrEqual(44);
    }
  } finally {
    await context.close();
  }
});

async function mountWithTools(page: Page) {
  const errors = await mount(page, { webMcp: true });
  await expect
    .poll(() =>
      page.evaluate(() => [...(window.__sortableTools?.keys() ?? [])].sort()),
    )
    .toEqual(["act", "query", "snapshot"]);

  const call = (name: string, input: unknown) =>
    page.evaluate(
      ([toolName, toolInput]) => {
        const tool = window.__sortableTools?.get(toolName);

        if (!tool) {
          throw new Error(`Missing registered tool: ${toolName}`);
        }

        return tool.execute(toolInput);
      },
      [name, input] as const,
    );

  return { errors, call };
}

test("lets an agent read and reorder the list through WebMCP (stand-in), within the allowlist", async ({
  page,
}) => {
  const { errors, call } = await mountWithTools(page);

  const snapshot = JSON.stringify(await call("snapshot", {}));
  expect(snapshot).toContain('"component":"sortable-list"');
  expect(snapshot).toContain('"label":"Macro actions"');
  expect(snapshot).toContain('"move"');
  // A Base UI or native control is not in the bridge: only UI SDK parts are.
  expect(snapshot).not.toContain("Before list");

  const moved = JSON.stringify(
    await call("act", {
      steps: [{ ref: "Macro actions", action: "move", args: ["status", 0] }],
    }),
  );

  expect(moved).toContain('"ok":true');
  await expect(saved(page)).toHaveText("status,assign,label,note");
  expect(await page.evaluate(() => window.__changes?.at(-1))).toEqual({
    order: ["status", "assign", "label", "note"],
    reason: "imperative",
    source: "agent",
  });

  // An action the allowlist does not name is refused and changes nothing.
  const refused = JSON.stringify(
    await call("act", {
      steps: [{ ref: "Macro actions", action: "setValue", args: [[]] }],
    }),
  );

  expect(refused).toContain('"ok":false');
  await expect(saved(page)).toHaveText("status,assign,label,note");
  expect(errors).toEqual([]);
});

test("names each row for an agent by its label, not by the text it shows run together", async ({
  page,
}) => {
  const { errors, call } = await mountWithTools(page);

  const labels = [
    { value: "assign", label: "Action 1: Assign to agent Support" },
    { value: "label", label: "Action 2: Add label Urgent" },
    { value: "note", label: "Action 3: Add private note Callback" },
    { value: "status", label: "Action 4: Change status Open" },
  ];

  const macroList = (entries: unknown) =>
    listedEntriesSchema
      .parse(entries)
      .find((entry) => entry.label === "Macro actions");

  // Each row shows its type, detail and Up button as separate text.
  await expect(list(page).getByRole("listitem").nth(1)).toContainText(
    "Add labelUrgentUp",
  );
  const snapshot = macroList(await call("snapshot", {}));
  expect(snapshot?.items).toEqual(labels);
  expect(macroList(await call("query", { text: "Urgent" }))?.items).toEqual([
    labels[1],
  ]);
  expect(
    macroList(await call("query", { within: "Macro actions" }))?.items,
  ).toEqual(labels);

  // A name read from the snapshot is one `move` takes.
  const fourthLabel = requireValue(
    snapshot?.items?.[3]?.label,
    "fourth macro action label in snapshot",
  );

  const moved = JSON.stringify(
    await call("act", {
      steps: [
        {
          ref: "Macro actions",
          action: "move",
          args: [fourthLabel, 0],
        },
      ],
    }),
  );

  expect(moved).toContain('"ok":true');
  await expect(saved(page)).toHaveText("status,assign,label,note");

  // The rows' text run together names no row, and the refusal lists the names.
  const refused = actRefusalSchema.parse(
    await call("act", {
      steps: [
        { ref: "Macro actions", action: "move", args: ["Add labelUrgent", 0] },
      ],
    }),
  );

  expect(refused.ok).toBe(false);
  expect(refused.error?.message).toBe(
    'No row "Add labelUrgent". Rows: "Action 1: Change status Open", "Action 2: Assign to agent Support", "Action 3: Add label Urgent", "Action 4: Add private note Callback".',
  );
  await expect(saved(page)).toHaveText("status,assign,label,note");
  expect(errors).toEqual([]);
});
