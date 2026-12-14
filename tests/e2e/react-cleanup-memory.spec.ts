import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { z } from "zod";

import { compileTailwindCss } from "./helpers/compile-tailwind-css";

type MemoryEntry = {
  id: string;
  title: string;
  content: string;
  category: string;
  ownerProfileId: string;
  tenantId: string;
  scopeType: string;
  source: string;
  version: number;
  isDeleted: boolean;
  createdAt: string;
  updatedAt: string;
};

type MemoryView = {
  requestId: string;
  entries: MemoryEntry[];
  history: unknown[];
  settings: unknown[];
};

type MemoryRequest = {
  method: string;
  bodyText: string;
};

declare global {
  interface Window {
    __MEMORY_VIEW__?: MemoryView;
    __MEMORY_REQUESTS__?: MemoryRequest[];
    __MEMORY_RESOLVE__?: (response: Response) => void;
  }
}

const memoryMutationBodySchema = z.object({
  title: z.string(),
  content: z.string(),
  category: z.string(),
});

const root = process.cwd();

const bundleState = {
  temporaryDirectory: "",
  javascript: "",
  css: "",
};

test.beforeAll(async () => {
  bundleState.temporaryDirectory = await mkdtemp(
    path.join(os.tmpdir(), "core-react-cleanup-memory-"),
  );

  const bundle = path.join(
    bundleState.temporaryDirectory,
    "react-cleanup-memory.js",
  );

  execFileSync(
    "bun",
    [
      "--no-env-file",
      "tests/e2e/fixtures/build-react-cleanup.ts",
      bundleState.temporaryDirectory,
      path.join(root, "tests/e2e/fixtures/react-cleanup-memory.tsx"),
    ],
    { cwd: root, stdio: "pipe", timeout: 30_000 },
  );

  bundleState.javascript = await readFile(bundle, "utf-8");
  const stylesheet = path.join(root, "packages/ui/styles/globals.css");
  bundleState.css = await compileTailwindCss(stylesheet, {
    base: root,
    optimize: false,
  });
});

function parseLastPostBody(bodyText: string | null) {
  if (bodyText === null) {
    throw new Error("Expected a POST memory request.");
  }

  return memoryMutationBodySchema.parse(JSON.parse(bodyText));
}

test.afterAll(async () => {
  if (bundleState.temporaryDirectory) {
    await rm(bundleState.temporaryDirectory, { recursive: true, force: true });
  }
});

for (const width of [320, 1280]) {
  for (const theme of ["light", "dark"] as const) {
    for (const motion of ["reduce", "no-preference"] as const) {
      test(`memory feedback and pending delete focus at ${width}px in ${theme}, ${motion}`, async ({
        page,
      }, testInfo) => {
        const errors: string[] = [];
        const requests: string[] = [];

        page.on("pageerror", (e) => errors.push(e.message));
        await page.route("**/*", (route) => {
          requests.push(route.request().url());

          return route.abort();
        });
        await page.setViewportSize({ width, height: 900 });
        await page.emulateMedia({ colorScheme: theme, reducedMotion: motion });
        await page.setContent(
          `<!doctype html><html lang="en" class="${theme === "dark" ? "dark" : ""}"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Private memory</title></head><body><div id="root"></div></body></html>`,
        );
        await page.addStyleTag({ content: bundleState.css });
        await page.evaluate(() => {
          const timestamp = "2026-10-06T00:00:00.000Z";

          const view: MemoryView = {
            requestId: "synthetic",
            entries: [
              {
                id: "entry-1",
                title: "Shared conventions",
                content: "Use shared tokens.",
                category: "preference",
                ownerProfileId: "synthetic-profile",
                tenantId: "synthetic-tenant",
                scopeType: "admin_private",
                source: "manual",
                version: 1,
                isDeleted: false,
                createdAt: timestamp,
                updatedAt: timestamp,
              },
            ],
            history: [],
            settings: [],
          };

          function requestUrlOf(input: RequestInfo | URL): string {
            if (input instanceof Request) {
              return input.url;
            }

            if (input instanceof URL) {
              return input.href;
            }

            return input;
          }

          window.__MEMORY_VIEW__ = view;
          window.__MEMORY_REQUESTS__ = [];
          globalThis.fetch = async (input, init) => {
            if (requestUrlOf(input) !== "/api/admin/eve/admin-memory") {
              throw new Error("Unexpected fixture request");
            }

            if (!init?.method) {
              return Response.json(window.__MEMORY_VIEW__);
            }

            const bodyText = await new Response(init.body).text();
            window.__MEMORY_REQUESTS__?.push({
              method: init.method,
              bodyText,
            });

            return await new Promise<Response>((resolve) => {
              window.__MEMORY_RESOLVE__ = resolve;
            });
          };
        });
        await page.addScriptTag({ content: bundleState.javascript });
        // Row actions carry the entry title, so each row's buttons are told
        // apart by name.
        await expect(
          page.getByRole("button", {
            name: "Edit: Shared conventions",
            exact: true,
          }),
        ).toBeVisible();
        await page
          .getByLabel("Title", { exact: true })
          .fill("Project convention");
        await page
          .getByLabel("Advisory context", { exact: true })
          .fill("Use the shared design system.");

        const add = page.getByRole("button", {
          name: "Add private memory",
          exact: true,
        });

        await add.focus();
        await page.keyboard.press("Enter");
        await expect(
          page.getByText("Saving private memory change…", { exact: true }),
        ).toBeVisible();
        await expect(add).toBeFocused();
        await page.keyboard.press("Enter");
        await expect
          .poll(() =>
            page.evaluate(() => window.__MEMORY_REQUESTS__?.length ?? 0),
          )
          .toBe(1);
        await page.evaluate(() => {
          window.__MEMORY_RESOLVE__?.(
            Response.json({ error: "Synthetic save failure" }, { status: 409 }),
          );
        });
        await expect(
          page.getByRole("alert").filter({ hasText: "Synthetic save failure" }),
        ).toBeVisible();
        await expect(page.getByLabel("Title", { exact: true })).toHaveValue(
          "Project convention",
        );
        await page.keyboard.press("Enter");
        await expect(
          page.getByText("Saving private memory change…", { exact: true }),
        ).toBeVisible();

        const lastPostBodyText = await page.evaluate(() => {
          const logged = window.__MEMORY_REQUESTS__ ?? [];

          for (let index = logged.length - 1; index >= 0; index -= 1) {
            if (logged[index]?.method === "POST") {
              return logged[index]?.bodyText ?? null;
            }
          }

          return null;
        });

        const submitted = parseLastPostBody(lastPostBodyText);

        await page.evaluate((payload) => {
          const view = window.__MEMORY_VIEW__;

          if (!view) {
            throw new Error("Expected memory view state.");
          }

          const firstEntry = view.entries[0];

          if (!firstEntry) {
            throw new Error("Expected initial memory entry.");
          }

          const entry: MemoryEntry = {
            ...firstEntry,
            id: "entry-2",
            title: payload.title,
            content: payload.content,
            category: payload.category,
          };

          const stored: MemoryView = {
            ...view,
            entries: [entry, ...view.entries],
          };

          window.__MEMORY_VIEW__ = stored;
          window.__MEMORY_RESOLVE__?.(
            Response.json({ ...stored, mutation: { stored: true, entry } }),
          );
        }, submitted);
        await expect(
          page.getByText("Private memory change saved.", { exact: true }),
        ).toBeVisible();
        await expect(page.getByLabel("Title", { exact: true })).toHaveValue("");

        const remove = page.getByRole("button", {
          name: "Delete: Shared conventions",
          exact: true,
        });

        await remove.focus();
        await page.keyboard.press("Enter");

        const confirm = page.getByRole("button", {
          name: "Confirm delete",
          exact: true,
        });

        await expect(confirm).toBeVisible();
        await confirm.focus();
        await page.keyboard.press("Enter");
        await expect(page.getByRole("alertdialog")).toHaveCount(0);
        // Closing the dialog returns focus to its trigger, which stays
        // focusable but disabled while the delete is pending.
        await expect(remove).toBeFocused();
        await expect(remove).toBeDisabled();
        await page.keyboard.press("Enter");
        await expect(page.getByRole("alertdialog")).toHaveCount(0);
        await expect
          .poll(() =>
            page.evaluate(
              () =>
                (window.__MEMORY_REQUESTS__ ?? []).filter(
                  (entry) => entry.method === "DELETE",
                ).length,
            ),
          )
          .toBe(1);
        const axe = await new AxeBuilder({ page }).analyze();
        expect(axe.violations).toEqual([]);
        await page.screenshot({
          path: testInfo.outputPath(`memory-${width}-${theme}-${motion}.png`),
          fullPage: true,
        });
        await page.evaluate(() => {
          window.__MEMORY_RESOLVE__?.(
            Response.json(
              { error: "Synthetic delete failure" },
              { status: 409 },
            ),
          );
        });
        await expect(
          page
            .getByRole("alert")
            .filter({ hasText: "Synthetic delete failure" }),
        ).toBeVisible();
        await expect(remove).toBeFocused();
        await expect(remove).toBeEnabled();
        expect(errors).toEqual([]);
        expect(requests).toEqual([]);
      });
    }
  }
}
