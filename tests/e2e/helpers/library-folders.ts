import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";

import { AxeBuilder } from "@axe-core/playwright";
import { test as base, expect } from "@playwright/test";
import { Client } from "pg";
import { z } from "zod";

import { adminBaseURL } from "../base-urls";
import {
  attachPayloadDbConsoleListener,
  waitForWebStudioShellOrSkip,
} from "../cms-skip-if-no-payload";
import {
  fixturePerson,
  NO_IDLE_CONNECTION,
  signInAs,
  switchOrganization,
  writeHeaders,
} from "./web-studio";

import type { Locator, Page } from "@playwright/test";

const LIST_PATH = "/web-studio/collections/pages";

const folderSchema = z.object({
  id: z.string(),
  name: z.string(),
  parentId: z.string().nullable(),
  revision: z.number(),
});

const libraryStateSchema = z.object({
  generation: z.guid(),
  siteId: z.string(),
  folders: z.array(folderSchema),
});

const previewSchema = z.object({
  generation: z.guid(),
  consequenceDigest: z.string(),
  folder: z.object({ revision: z.number() }),
});

const createdPageSchema = z.object({ id: z.string() });

export type LibraryFolder = z.infer<typeof folderSchema>;

type FolderCommandBody = Record<string, boolean | number | string | null>;

export type FolderLibrary = {
  tag: string;
  open: (query?: string) => Promise<void>;
  folderNamed: (name: string) => Promise<LibraryFolder>;
  addFolder: (name: string, parentId?: string | null) => Promise<LibraryFolder>;
  addPage: (
    title: string,
    options?: { family?: "article" | "standard"; folderId?: string },
  ) => Promise<string>;
  renameAsColleague: (folder: LibraryFolder, name: string) => Promise<void>;
  removeAsColleague: (folder: LibraryFolder) => Promise<void>;
};

function demoTenantId(): string {
  const [membership] = fixturePerson("demoAdmin").memberships;

  if (!membership) {
    throw new Error("Expected demoAdmin membership");
  }

  return membership.tenantId;
}

async function signInToPages(page: Page) {
  const sawPayloadDbFailure = attachPayloadDbConsoleListener(page);

  await signInAs(page, "admin", "demoAdmin", adminBaseURL);
  await switchOrganization(page, adminBaseURL, demoTenantId(), LIST_PATH);
  await waitForWebStudioShellOrSkip(page, sawPayloadDbFailure);
  await expect(
    page.getByRole("heading", { name: "Pages", exact: true }),
  ).toBeVisible();
}

async function removeRowsNamed(siteId: string, tag: string) {
  const connectionString = process.env.DATABASE_URL;

  if (!connectionString) {
    return;
  }

  const client = new Client({ connectionString });
  const ours = [siteId, `%${tag}`];

  await client.connect();

  try {
    for (const statement of [
      "delete from cms.library_placements where page_id in (select id from cms.pages where site_id = $1 and title like $2) or folder_id in (select id from cms.library_folders where site_id = $1 and name like $2)",
      "delete from cms._pages_v where parent_id in (select id from cms.pages where site_id = $1 and title like $2)",
      "delete from cms.pages where site_id = $1 and title like $2",
      "update cms.library_folders set parent_id = null where site_id = $1 and name like $2",
      "delete from cms.library_folders where site_id = $1 and name like $2",
    ]) {
      await client.query(statement, ours);
    }
  } finally {
    await client.end();
  }
}

export const test = base.extend<{ library: FolderLibrary }>({
  library: async ({ page }, provide) => {
    await signInToPages(page);

    const tag = randomUUID().slice(0, 8);
    const api = `${adminBaseURL}/web-studio/api/web-studio`;

    const headers = {
      ...(await writeHeaders(page, adminBaseURL)),
      "content-type": "application/json",
    };

    const state = async () => {
      const response = await page.request.get(`${api}/folders`, {
        headers: NO_IDLE_CONNECTION,
      });

      expect(response.status()).toBe(200);

      return libraryStateSchema.parse(await response.json());
    };

    const { siteId, folders } = await state();

    expect(folders, "the demo website starts without folders").toEqual([]);

    const columnChoice = await page.request.post(
      `${adminBaseURL}/web-studio/api/payload-preferences/web-studio.pages.folderColumn`,
      { headers, data: { value: { open: true } } },
    );

    expect(columnChoice.status()).toBe(200);

    const send = async (data: FolderCommandBody, status = 200) => {
      const response = await page.request.post(`${api}/folders`, {
        headers,
        data: {
          siteId,
          expectedGeneration:
            data.action === "create" || data.action === "rename"
              ? (await state()).generation
              : undefined,
          ...data,
        },
      });

      expect(response.status(), await response.text()).toBe(status);

      const answer: unknown = await response.json();

      return answer;
    };

    const folderNamed = async (name: string) =>
      folderSchema.parse(
        (await state()).folders.find((folder) => folder.name === name),
      );

    try {
      await provide({
        tag,
        folderNamed,
        open: async (query = "") => {
          await page.goto(`${adminBaseURL}${LIST_PATH}${query}`);
          await expect(
            page.getByRole("heading", { name: "Pages", exact: true }),
          ).toBeVisible();
        },
        addFolder: async (name, parentId = null) => {
          await send(
            { action: "create", requestKey: randomUUID(), name, parentId },
            201,
          );

          return await folderNamed(name);
        },
        addPage: async (title, { family = "standard", folderId } = {}) => {
          const response = await page.request.post(
            `${api}/create-from-template`,
            {
              headers,
              data: {
                starterKey: family,
                site: siteId,
                family,
                title,
                slug: title.toLowerCase().replaceAll(" ", "-"),
                folderId: folderId ?? null,
              },
            },
          );

          expect(response.status(), await response.text()).toBe(200);

          return createdPageSchema.parse(await response.json()).id;
        },
        renameAsColleague: async (folder, name) => {
          await send({
            action: "rename",
            requestKey: randomUUID(),
            folderId: folder.id,
            name,
            expectedRevision: folder.revision,
          });
        },
        removeAsColleague: async ({ id: folderId }) => {
          const seen = previewSchema.parse(
            await send({ action: "previewRemove", folderId }),
          );

          await send({
            action: "remove",
            requestKey: randomUUID(),
            folderId,
            expectedGeneration: seen.generation,
            expectedRevision: seen.folder.revision,
            expectedConsequenceDigest: seen.consequenceDigest,
          });
        },
      });
    } finally {
      await removeRowsNamed(siteId, tag);
    }
  },
});

export async function saveShot(page: Page, filename: string) {
  const directory = process.env.FOLDER_E2E_SHOTS_DIR;

  if (!directory) {
    return;
  }

  await mkdir(directory, { recursive: true });
  await page.screenshot({
    path: path.join(directory, filename),
    animations: "disabled",
    caret: "initial",
  });
}

export async function expectNoAxeViolations(page: Page, place: string) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();

  const summary = violations.map(
    ({ help, id, impact, nodes }) =>
      `${id} (${impact ?? "unknown"}): ${help} -> ${nodes.map(({ target }) => target.join(" ")).join("; ")}`,
  );

  expect(summary, `axe violations on ${place}`).toEqual([]);
}

export async function expectPageFits(page: Page, place: string) {
  const beyond = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );

  expect(beyond, `sideways scroll on ${place}`).toBeLessThanOrEqual(0);
}

export async function expectReachable(target: Locator, place: string) {
  await target.scrollIntoViewIfNeeded();
  await expect(target, place).toBeInViewport({ ratio: 0.98 });
}

export const resultLine = (page: Page) =>
  page.locator("[data-folder-status-region]");

export const folderColumn = (page: Page) =>
  page.getByRole("complementary", { name: "Folders", exact: true });

export const columnButton = (page: Page) =>
  page.getByRole("button", { name: "Folders", exact: true });

export const phoneButton = (page: Page) =>
  page.getByRole("button", { name: /^Folder: /u });

export const phoneSheet = (page: Page) =>
  page.getByRole("dialog", { name: "Folders", exact: true });

export async function chooseFromMenu(page: Page, menu: Locator, entry: string) {
  await menu.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("menuitem", { name: entry, exact: true }).press("Enter");
}
