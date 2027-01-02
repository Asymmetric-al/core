import { randomUUID } from "node:crypto";
import { isLoopbackDatabaseUrl } from "../../packages/env/src/database-url.mjs";
import { requireDisposableDatabase } from "../../scripts/lib/environment-marker.mjs";
import {
  beginAsService,
  beginAsUser,
  fulfilQuery,
  preparePage,
  publishPage,
  requestIntent,
  seedChildren,
  sha256,
  withFixture,
} from "../unit/acceptance/issue-2680/publish-race-fixture";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Page, TestInfo } from "@playwright/test";
import { Client } from "pg";
import { z } from "zod";

import { observeAnnouncements } from "./helpers/web-studio-announcements";
import { adminBaseURL } from "./base-urls";
import {
  attachPayloadDbConsoleListener,
  waitForWebStudioShellOrSkip,
} from "./cms-skip-if-no-payload";
import {
  deleteDocument,
  fixturePerson,
  NO_IDLE_CONNECTION,
  signInAs,
  signsInThroughStub,
  siteOf,
  switchOrganization,
  writeHeaders,
} from "./helpers/web-studio";

const createdDocSchema = z.object({
  doc: z.object({
    id: z.union([z.string(), z.number()]).transform(String),
    updatedAt: z.string(),
  }),
});

const publishBodySchema = z.object({
  branchDigest: z.string().regex(/^[0-9a-f]{64}$/),
  requestKey: z.guid(),
});

function requireDemoAdminTenantId(): string {
  const membership = fixturePerson("demoAdmin").memberships[0];

  if (!membership) {
    throw new Error("Expected demoAdmin membership");
  }

  return membership.tenantId;
}

async function deletePagesDirectly(ids: readonly string[]) {
  const connectionString =
    process.env.PAYLOAD_DATABASE_URI || process.env.DATABASE_URL;

  if (!connectionString || ids.length === 0) {
    return;
  }

  const client = new Client({ connectionString });
  await client.connect();

  try {
    let remaining = [...ids];

    for (let pass = 0; pass < ids.length && remaining.length > 0; pass += 1) {
      const leafRes = await client.query<{ id: string }>(
        `select p.id::text as id
           from cms.pages p
          where p.id = any($1::uuid[])
            and not exists (
              select 1 from cms.pages c where c.parent_page_id = p.id
            )`,
        [remaining],
      );

      const leafIds = leafRes.rows.map((row) => row.id);

      if (leafIds.length === 0) {
        break;
      }

      await client.query(
        "delete from cms.page_orders where page_id = any($1::uuid[])",
        [leafIds],
      );
      await client.query(
        "delete from cms._pages_v where parent_id = any($1::uuid[])",
        [leafIds],
      );
      await client.query("delete from cms.pages where id = any($1::uuid[])", [
        leafIds,
      ]);

      const removed = new Set(leafIds);
      remaining = remaining.filter((id) => !removed.has(id));
    }
  } finally {
    await client.end();
  }
}

async function cleanupPages(page: Page, ids: readonly string[]) {
  if (ids.length === 0) {
    return;
  }

  if (!signsInThroughStub) {
    await deletePagesDirectly(ids);

    return;
  }

  let remaining = [...ids].reverse();

  for (let pass = 0; pass < ids.length && remaining.length > 0; pass += 1) {
    const failed: string[] = [];

    for (const id of remaining) {
      try {
        await deleteDocument(page, adminBaseURL, "pages", id);
      } catch {
        failed.push(id);
      }
    }

    remaining = failed;
  }
}

async function saveShot(page: Page, info: TestInfo, filename: string) {
  const targetDir = process.env.CMS_PAGE_TREE_SHOTS_DIR;

  const destination = targetDir
    ? path.join(targetDir, filename)
    : info.outputPath(filename);

  await page.screenshot({ path: destination, animations: "disabled" });
}

async function expectNoAxeViolations(page: Page, label: string) {
  await page.evaluate(async () => {
    await Promise.all(
      document
        .getAnimations()
        .map((animation) => animation.finished.catch(() => undefined)),
    );
  });

  const scan = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();

  expect(
    scan.violations.map(({ id, impact, help, nodes }) => ({
      id,
      impact,
      help,
      targets: nodes.map((node) => node.target),
    })),
    `axe violations on ${label}`,
  ).toEqual([]);
}

async function expectNoHorizontalOverflow(page: Page, label: string) {
  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));

  expect(
    overflow.scrollWidth,
    `horizontal overflow on ${label}`,
  ).toBeLessThanOrEqual(overflow.clientWidth + 2);
}

function requireBox(
  box: { x: number; y: number; width: number; height: number } | null,
  label: string,
) {
  if (!box) {
    throw new Error(`Expected bounding box for ${label}`);
  }

  return box;
}

function largeMoveDatabase() {
  const connection =
    process.env.PAYLOAD_DATABASE_URI ?? process.env.DATABASE_URL;

  if (!connection || !isLoopbackDatabaseUrl(connection)) {
    throw new Error(
      "The page tree journey requires a disposable local database.",
    );
  }

  requireDisposableDatabase({
    databaseUrl: connection,
    action: "exercise a large page move on",
  });

  return connection;
}

test.describe("@cms Page tree editor journey (P23-14-proof-05)", () => {
  test("creates nested pages, navigates and moves in Structure by keyboard, reviews a branch publish, shows preview breadcrumbs, and passes axe, 390px, and 200% zoom", async ({
    page,
  }, info) => {
    test.setTimeout(240_000);
    const sawPayloadDbFailure = attachPayloadDbConsoleListener(page);
    const createdIds: string[] = [];

    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await signInAs(page, "admin", "demoAdmin", adminBaseURL);
      await switchOrganization(
        page,
        adminBaseURL,
        requireDemoAdminTenantId(),
        "/web-studio/collections/pages",
      );
      await waitForWebStudioShellOrSkip(page, sawPayloadDbFailure);

      const stamp = Date.now();
      const parentTitle = `Tree Parent ${stamp}`;
      const parentSlug = `tree-about-${stamp}`;
      const renamedParentSlug = `tree-renamed-${stamp}`;
      const childTitle = `Tree Child ${stamp} ${"Worldwide".repeat(8)}`;
      const grandchildTitle = `Tree Grandchild ${stamp}`;
      const destinationTitle = `Tree Destination ${stamp}`;
      const destinationSlug = `tree-who-${stamp}`;
      const level1Title = `Tree Branch L1 ${stamp}`;
      const level2Title = `Tree Branch L2 ${stamp}`;
      const level3Title = `Tree Branch L3 ${stamp}`;
      const level1Slug = `tree-l1-${stamp}`;

      const siteId = await siteOf(page, adminBaseURL);

      const headers = {
        ...(await writeHeaders(page, adminBaseURL)),
        ...NO_IDLE_CONNECTION,
      };

      let publicationLive = false;
      let publishedRenamed = false;
      let parentId = "";
      let childId = "";
      let grandchildId = "";
      let destinationId = "";
      let level1Id = "";
      let level2Id = "";
      let level3Id = "";

      await page.route(
        "**/web-studio/api/web-studio/page-publication*",
        async (route) => {
          if (!publicationLive) {
            await route.fulfill({
              status: 200,
              json: {
                states: parentId ? { [parentId]: "editors_only" } : {},
                visibility: {},
                paths: {},
              },
            });

            return;
          }

          const liveParent = publishedRenamed
            ? `/${renamedParentSlug}`
            : `/${parentSlug}`;

          await route.fulfill({
            status: 200,
            json: {
              states: {
                [parentId]: "public",
                [childId]: "public",
                [grandchildId]: "public",
                [destinationId]: "public",
                [level1Id]: "public",
                [level2Id]: "public",
                [level3Id]: "public",
              },
              visibility: {
                [parentId]: "shown",
                [childId]: "shown",
                [grandchildId]: "shown",
                [destinationId]: "shown",
                [level1Id]: "shown",
                [level2Id]: "shown",
                [level3Id]: "shown",
              },
              paths: {
                [parentId]: liveParent,
                [childId]: `${liveParent}/team`,
                [grandchildId]: `${liveParent}/team/lead`,
                [destinationId]: `/${destinationSlug}`,
                [level1Id]: `/${level1Slug}`,
                [level2Id]: `/${level1Slug}/l2`,
                [level3Id]: `/${level1Slug}/l2/l3`,
              },
            },
          });
        },
      );

      await page.goto(
        `${adminBaseURL}/web-studio/pages/new-from-template?template=standard`,
      );

      const parentPickerTrigger = page.getByRole("button", {
        name: "Where should this page go? Top level",
      });

      await expect(parentPickerTrigger).toBeEnabled();
      await expect(parentPickerTrigger).toContainText("Top level");
      await page.getByRole("textbox", { name: /^Title/ }).fill(parentTitle);
      await page.getByRole("textbox", { name: /^URL slug/ }).fill(parentSlug);
      await expect(page.getByText(`Web address: /${parentSlug}`)).toBeVisible();
      await page.getByRole("button", { name: "Create draft" }).click();
      await expect(page).toHaveURL(/\/collections\/pages\/[a-f0-9-]+$/);

      parentId = z.guid().parse(new URL(page.url()).pathname.split("/").at(-1));

      createdIds.push(parentId);

      await page.goto(
        `${adminBaseURL}/web-studio/pages/new-from-template?template=standard`,
      );

      const childParentTrigger = page.getByRole("button", {
        name: "Where should this page go? Top level",
      });

      await expect(childParentTrigger).toBeEnabled();
      await childParentTrigger.focus();
      await page.keyboard.press("Enter");

      const searchParents = page.getByRole("textbox", {
        name: "Search parent pages",
      });

      await expect(searchParents).toBeFocused();
      await page.keyboard.type(parentTitle);
      await expect(
        page.getByRole("option", { name: new RegExp(parentTitle) }),
      ).toBeVisible();
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await expect(
        page.getByRole("button", {
          name: `Where should this page go? ${parentTitle} (/${parentSlug})`,
        }),
      ).toBeVisible();
      await page.getByRole("textbox", { name: /^Title/ }).fill(childTitle);
      await page.getByRole("textbox", { name: /^URL slug/ }).fill("team");
      await expect(
        page.getByText(
          `Publish “${parentTitle}” first before publishing this page.`,
        ),
      ).toBeVisible();
      await page.getByRole("button", { name: "Create draft" }).click();
      await expect(page).toHaveURL(/\/collections\/pages\/[a-f0-9-]+$/);

      childId = z.guid().parse(new URL(page.url()).pathname.split("/").at(-1));

      createdIds.push(childId);

      const grandchildRes = await page.request.post(
        `${adminBaseURL}/web-studio/api/pages?draft=true`,
        {
          headers,
          data: {
            site: siteId,
            family: "standard",
            title: grandchildTitle,
            slug: "lead",
            parentPage: childId,
          },
        },
      );

      expect(grandchildRes.status(), await grandchildRes.text()).toBe(201);

      grandchildId = createdDocSchema.parse(await grandchildRes.json()).doc.id;

      createdIds.push(grandchildId);

      const destinationRes = await page.request.post(
        `${adminBaseURL}/web-studio/api/pages?draft=true`,
        {
          headers,
          data: {
            site: siteId,
            family: "standard",
            title: destinationTitle,
            slug: destinationSlug,
          },
        },
      );

      expect(destinationRes.status(), await destinationRes.text()).toBe(201);

      destinationId = createdDocSchema.parse(await destinationRes.json()).doc
        .id;

      createdIds.push(destinationId);

      const level1Res = await page.request.post(
        `${adminBaseURL}/web-studio/api/pages?draft=true`,
        {
          headers,
          data: {
            site: siteId,
            family: "standard",
            title: level1Title,
            slug: level1Slug,
          },
        },
      );

      expect(level1Res.status(), await level1Res.text()).toBe(201);
      level1Id = createdDocSchema.parse(await level1Res.json()).doc.id;
      createdIds.push(level1Id);

      const level2Res = await page.request.post(
        `${adminBaseURL}/web-studio/api/pages?draft=true`,
        {
          headers,
          data: {
            site: siteId,
            family: "standard",
            title: level2Title,
            slug: "l2",
            parentPage: level1Id,
          },
        },
      );

      expect(level2Res.status(), await level2Res.text()).toBe(201);
      level2Id = createdDocSchema.parse(await level2Res.json()).doc.id;
      createdIds.push(level2Id);

      const level3Res = await page.request.post(
        `${adminBaseURL}/web-studio/api/pages?draft=true`,
        {
          headers,
          data: {
            site: siteId,
            family: "standard",
            title: level3Title,
            slug: "l3",
            parentPage: level2Id,
          },
        },
      );

      expect(level3Res.status(), await level3Res.text()).toBe(201);
      level3Id = createdDocSchema.parse(await level3Res.json()).doc.id;
      createdIds.push(level3Id);

      publicationLive = true;

      await page.goto(
        `${adminBaseURL}/web-studio/preview/pages/${grandchildId}`,
      );

      const breadcrumb = page.getByRole("navigation", { name: "Breadcrumb" });
      await expect(breadcrumb).toBeVisible();
      await expect(
        breadcrumb.getByRole("link", { name: parentTitle }),
      ).toBeVisible();
      await expect(
        breadcrumb.getByRole("link", { name: childTitle }),
      ).toBeVisible();
      await expect(breadcrumb.getByText(grandchildTitle)).toHaveAttribute(
        "aria-current",
        "page",
      );
      await expectNoAxeViolations(page, "draft preview breadcrumb desktop");
      await saveShot(page, info, "05-preview-breadcrumb-desktop.png");

      await page.setViewportSize({ width: 390, height: 844 });
      await expectNoHorizontalOverflow(page, "draft preview breadcrumb 390px");
      await saveShot(page, info, "08-preview-breadcrumb-390px.png");
      await page.setViewportSize({ width: 1440, height: 900 });

      const firstDigest = "a".repeat(64);
      const secondDigest = "b".repeat(64);
      let branchReadCount = 0;
      const sentPublishDigests: string[] = [];
      let orderEndpointCalls = 0;

      await page.route(
        "**/web-studio/api/web-studio/page-order",
        async (route) => {
          orderEndpointCalls += 1;
          await route.continue();
        },
      );

      await page.route("**/web-studio/api/web-studio/heads*", async (route) => {
        const url = new URL(route.request().url());
        const docId = url.searchParams.get("docId");

        const livePath = publishedRenamed
          ? `/${renamedParentSlug}`
          : `/${parentSlug}`;

        if (docId === parentId) {
          await route.fulfill({
            status: 200,
            json: {
              canPublish: true,
              confirmationScope: "11111111-1111-4111-8111-111111111111",
              orgDefaultReach: "listed",
              latestVersionId: "22222222-2222-4222-8222-222222222222",
              plannedPath: `/${renamedParentSlug}`,
              addressChanging: !publishedRenamed,
              oldLinksCanFollow: true,
              head: {
                id: "33333333-3333-4333-8333-333333333333",
                status: "live",
                path: livePath,
                releaseId: "44444444-4444-4444-8444-444444444444",
                headRevision: publishedRenamed ? 2 : 1,
                reach: "listed",
                sourceVersionId: "22222222-2222-4222-8222-222222222222",
                sourceUpdatedAt: "2026-12-29T00:00:00.000Z",
                withdrawalCause: null,
                publishedAt: "2026-12-29T00:00:00.000Z",
                updatedAt: "2026-12-29T00:00:00.000Z",
              },
              siteNavigations: [],
            },
          });

          return;
        }

        await route.fulfill({
          status: 200,
          json: {
            canPublish: true,
            confirmationScope: "11111111-1111-4111-8111-111111111111",
            orgDefaultReach: "listed",
            latestVersionId: "22222222-2222-4222-8222-222222222222",
            plannedPath: `/${parentSlug}/team`,
            head: {
              id: "55555555-5555-4555-8555-555555555555",
              status: "live",
              path: `/${parentSlug}/team`,
              releaseId: "66666666-6666-4666-8666-666666666666",
              headRevision: 1,
              reach: "listed",
              sourceVersionId: "22222222-2222-4222-8222-222222222222",
              sourceUpdatedAt: "2026-12-29T00:00:00.000Z",
              withdrawalCause: null,
              publishedAt: "2026-12-29T00:00:00.000Z",
              updatedAt: "2026-12-29T00:00:00.000Z",
            },
            siteNavigations: [],
          },
        });
      });

      const allBranchRows = [
        {
          pageId: childId,
          title: childTitle,
          oldPath: `/${parentSlug}/team`,
          newPath: `/${renamedParentSlug}/team`,
          blocker: null,
        },
        {
          pageId: grandchildId,
          title: grandchildTitle,
          oldPath: `/${parentSlug}/team/lead`,
          newPath: `/${renamedParentSlug}/team/lead`,
          blocker: null,
        },
        ...Array.from({ length: 103 }, (_, idx) => ({
          pageId: `00000000-0000-4000-8000-${String(idx + 1).padStart(12, "0")}`,
          title: `Team note ${idx + 1}`,
          oldPath: `/${parentSlug}/note-${idx + 1}`,
          newPath: `/${renamedParentSlug}/note-${idx + 1}`,
          blocker: null,
        })),
      ];

      await page.route(
        "**/web-studio/api/web-studio/page-branch*",
        async (route) => {
          branchReadCount += 1;
          const url = new URL(route.request().url());

          const search = (url.searchParams.get("search") ?? "")
            .trim()
            .toLowerCase();

          const limit = Number(url.searchParams.get("limit") ?? "100");
          const offset = Number(url.searchParams.get("offset") ?? "0");

          if (offset > 0) {
            await delay(120);
          }

          const filtered = search
            ? allBranchRows.filter(
                (row) =>
                  row.title.toLowerCase().includes(search) ||
                  row.oldPath.toLowerCase().includes(search) ||
                  row.newPath.toLowerCase().includes(search),
              )
            : allBranchRows;

          const activeDigest =
            sentPublishDigests.length > 0 ? secondDigest : firstDigest;

          await route.fulfill({
            status: 200,
            json: {
              path: `/${renamedParentSlug}`,
              rootBlocker: null,
              count: allBranchRows.length,
              matches: filtered.length,
              blockerCount: 0,
              tooLarge: false,
              digest: activeDigest,
              rows: filtered.slice(offset, offset + limit),
            },
          });
        },
      );

      await page.route(
        "**/web-studio/api/web-studio/publish",
        async (route) => {
          const parsed = publishBodySchema.parse(
            JSON.parse(route.request().postData() ?? "{}"),
          );

          sentPublishDigests.push(parsed.branchDigest);

          if (sentPublishDigests.length === 1) {
            await route.fulfill({
              status: 409,
              json: {
                code: "branch_changed",
                error:
                  "The website changed while you were looking. Check the list again.",
              },
            });

            return;
          }

          publishedRenamed = true;
          await route.fulfill({
            status: 200,
            json: {
              intentId: "88888888-8888-4888-8888-888888888888",
              pageReleaseId: "99999999-9999-4999-8999-999999999999",
              reach: "listed",
              path: `/${renamedParentSlug}`,
            },
          });
        },
      );

      await page.goto(
        `${adminBaseURL}/web-studio/collections/pages/${childId}`,
      );
      await expect(
        page.getByText(`/${parentSlug}/team`, { exact: true }),
      ).toBeVisible();

      const childInspector = page.getByRole("complementary", {
        name: "Inspector",
      });

      const editorParentTrigger = childInspector.getByRole("button", {
        name: `Parent page ${parentTitle} (/${parentSlug})`,
      });

      await expect(editorParentTrigger).toBeVisible();
      await expect(
        page.getByRole("textbox", { name: "Address part" }),
      ).toHaveCount(1);
      await expect(
        childInspector.getByRole("textbox", { name: "Address part" }),
      ).toBeVisible();

      await editorParentTrigger.click();
      await page
        .getByRole("textbox", { name: "Search parent pages" })
        .fill(destinationTitle);
      await page
        .getByRole("option", { name: new RegExp(destinationTitle) })
        .click();
      await expect(
        childInspector.getByRole("button", {
          name: `Parent page ${destinationTitle} (/${destinationSlug})`,
        }),
      ).toBeVisible();
      await expect(
        childInspector.getByText(
          `Live now: /${parentSlug}/team. After publishing: /${destinationSlug}/team.`,
        ),
      ).toBeVisible();

      await childInspector
        .getByRole("button", {
          name: `Parent page ${destinationTitle} (/${destinationSlug})`,
        })
        .click();
      await page
        .getByRole("textbox", { name: "Search parent pages" })
        .fill(parentTitle);
      await page.getByRole("option", { name: new RegExp(parentTitle) }).click();
      await expect(
        childInspector.getByText(`Web address: /${parentSlug}/team`),
      ).toBeVisible();

      await page
        .getByRole("button", { name: /more options.*document/i })
        .click();
      await page.getByRole("menuitem", { name: "Copy as article" }).click();
      const copyDialog = page.getByRole("dialog", { name: "Copy as article" });
      await expect(copyDialog).toContainText(
        `The copy stays below “${parentTitle}” (/${parentSlug}).`,
      );
      await copyDialog.getByLabel("Web address").fill("spring-story");
      await expect(copyDialog).toContainText(`/${parentSlug}/spring-story`);
      await page.keyboard.press("Escape");
      await expect(copyDialog).toBeHidden();

      await page.goto(
        `${adminBaseURL}/web-studio/collections/pages/${parentId}`,
      );

      const parentInspector = page.getByRole("complementary", {
        name: "Inspector",
      });

      const slugInput = parentInspector.getByRole("textbox", {
        name: "Address part",
      });

      await expect(
        page.getByRole("textbox", { name: "Address part" }),
      ).toHaveCount(1);
      await expect(slugInput).toHaveValue(parentSlug);
      await slugInput.fill(renamedParentSlug);
      await page.getByRole("button", { name: /^Save Draft$/i }).click();
      await expect(page.getByText("Submitting...")).toBeHidden();
      await expect(
        parentInspector.getByText(
          `Live now: /${parentSlug}. After publishing: /${renamedParentSlug}.`,
        ),
      ).toBeVisible();
      await saveShot(page, info, "03-editor-sidebar-address.png");

      await page.setViewportSize({ width: 390, height: 844 });
      await expect(parentInspector).toBeHidden();

      const mobileSlugInput = page.getByRole("textbox", {
        name: "Address part",
      });

      await expect(mobileSlugInput).toHaveCount(1);
      await expect(mobileSlugInput).toBeVisible();

      const titleBox = requireBox(
        await page.getByRole("textbox", { name: /^Title/ }).boundingBox(),
        "Title",
      );

      const addressBox = requireBox(
        await mobileSlugInput.boundingBox(),
        "Address part",
      );

      const summaryBox = requireBox(
        await page.getByRole("textbox", { name: /^Summary/ }).boundingBox(),
        "Summary",
      );

      expect(addressBox.y).toBeGreaterThan(titleBox.y);
      expect(addressBox.y).toBeLessThan(summaryBox.y);

      await mobileSlugInput.scrollIntoViewIfNeeded();
      await expectNoHorizontalOverflow(page, "editor sidebar 390px");
      await saveShot(page, info, "07-editor-sidebar-390px.png");
      await page.setViewportSize({ width: 1440, height: 900 });

      const publishTrigger = page.getByRole("button", {
        name: "Publish",
        exact: true,
      });

      await publishTrigger.focus();
      await page.keyboard.press("Enter");
      const publishDialog = page.getByRole("dialog", { name: "Publish page" });
      await expect(publishDialog).toBeVisible();
      await expect(
        publishDialog.getByText("105 pages below it move with it"),
      ).toBeVisible();
      await expect(
        publishDialog.getByText("Old links will keep working automatically."),
      ).toBeVisible();

      const confirmPublish = publishDialog.getByRole("button", {
        name: "Publish and change 106 addresses",
      });

      await expect(confirmPublish).toBeEnabled();
      await expect(
        publishDialog.getByText(`/${parentSlug}`, { exact: true }),
      ).toBeVisible();
      await expect(
        publishDialog.getByText(`/${renamedParentSlug}`, { exact: true }),
      ).toBeVisible();
      await publishDialog.getByRole("button", { name: "View all" }).click();

      const branchSearch = publishDialog.getByRole("textbox", {
        name: "Search affected pages",
      });

      await expect(branchSearch).toBeFocused();
      await branchSearch.pressSequentially(grandchildTitle);
      await expect(
        publishDialog.getByRole("link", { name: childTitle, exact: true }),
      ).toHaveCount(0);
      await expect(
        publishDialog.getByRole("link", { name: grandchildTitle }),
      ).toBeVisible();
      await expect(confirmPublish).toBeEnabled();
      await expect(branchSearch).toBeFocused();
      await branchSearch.press("Enter");
      await expect(branchSearch).toBeFocused();
      await expect(publishDialog).toBeVisible();
      expect(sentPublishDigests).toEqual([]);
      await branchSearch.fill("");
      await expect(
        publishDialog.getByRole("link", { name: childTitle, exact: true }),
      ).toBeVisible();

      const nextPageButton = publishDialog.getByRole("button", {
        name: "Next",
        exact: true,
      });

      await nextPageButton.focus();
      await page.keyboard.press("Enter");
      await expect(nextPageButton).toBeFocused();
      await expect(publishDialog.getByText("101–105 of 105")).toBeVisible();
      await expect(
        publishDialog.getByRole("link", { name: "Team note 103", exact: true }),
      ).toBeVisible();
      await expect(nextPageButton).toBeFocused();

      const prevPageButton = publishDialog.getByRole("button", {
        name: "Previous",
        exact: true,
      });

      await prevPageButton.focus();
      await page.keyboard.press("Enter");
      await expect(prevPageButton).toBeFocused();
      await expect(publishDialog.getByText("1–100 of 105")).toBeVisible();
      await expect(prevPageButton).toBeFocused();
      await expect(confirmPublish).toBeEnabled();
      await expectNoAxeViolations(page, "publish branch review dialog");
      await saveShot(page, info, "04-publish-branch-dialog.png");

      await confirmPublish.click();
      await expect(
        publishDialog.getByText(
          "The website changed while you were looking. Check the list again.",
        ),
      ).toBeVisible();
      expect(sentPublishDigests).toEqual([firstDigest]);
      expect(branchReadCount).toBeGreaterThanOrEqual(2);

      await confirmPublish.click();
      await expect(publishDialog).toBeHidden();
      await expect(publishTrigger).toBeFocused();
      expect(sentPublishDigests).toEqual([firstDigest, secondDigest]);

      await page.goto(`${adminBaseURL}/web-studio/collections/pages`);
      await expect(
        page.getByText(`/${renamedParentSlug}/team`, { exact: true }).first(),
      ).toBeVisible();

      const structureButton = page.getByRole("button", {
        name: "Structure",
        exact: true,
      });

      const main = page.getByRole("main");

      await structureButton.focus();
      await page.keyboard.press("Enter");
      await expect(structureButton).toHaveAttribute("aria-pressed", "true");
      await expect(main.getByRole("link", { name: childTitle })).toBeVisible();

      const destinationActions = main.getByRole("button", {
        name: `Actions for ${destinationTitle}`,
      });

      await destinationActions.press("Enter");
      await expect(
        page.getByRole("menuitem", { name: "Move page…" }),
      ).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(destinationActions).toBeFocused();
      await destinationActions.click();
      await expect(
        page.getByRole("menuitem", { name: "Move up" }),
      ).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(main.getByRole("link", { name: childTitle })).toBeVisible();

      const toggleParent = main.getByRole("button", {
        name: `Collapse pages below ${parentTitle}`,
      });

      await toggleParent.focus();
      await page.keyboard.press("Enter");
      await expect(
        main.getByRole("button", {
          name: `Expand pages below ${parentTitle}`,
        }),
      ).toHaveAttribute("aria-expanded", "false");
      await expect(main.getByRole("link", { name: childTitle })).toHaveCount(0);

      const search = main.getByRole("searchbox", {
        name: "Search page structure",
      });

      await expect(search).toHaveAttribute(
        "placeholder",
        "Search by title or draft address",
      );
      await search.fill("/no-matching-draft-address");
      await expect(
        main.getByText("No matching titles or draft addresses"),
      ).toBeVisible();
      await search.fill(grandchildTitle);
      await expect(
        main.getByText("1 page found", { exact: true }),
      ).toBeVisible();
      await expect(main.getByRole("link", { name: parentTitle })).toBeVisible();
      await expect(main.getByRole("link", { name: childTitle })).toBeVisible();
      await expect(
        main.getByRole("link", { name: grandchildTitle }),
      ).toBeVisible();
      await expect(destinationActions).toHaveCount(0);
      await search.fill(`/${renamedParentSlug}/team`);
      await expect(search).toBeFocused();
      await expect(main.getByRole("link", { name: childTitle })).toBeVisible();
      await main.getByRole("button", { name: "Clear search" }).press("Enter");
      await expect(search).toBeFocused();
      await expect(main.getByRole("link", { name: childTitle })).toHaveCount(0);
      await main
        .getByRole("button", { name: `Expand pages below ${parentTitle}` })
        .press("Enter");
      await expect(
        main.getByRole("button", {
          name: `Collapse pages below ${parentTitle}`,
        }),
      ).toHaveAttribute("aria-expanded", "true");
      await expect(main.getByRole("link", { name: childTitle })).toBeVisible();

      await expectNoAxeViolations(page, "Structure view desktop");
      await saveShot(page, info, "01-structure-desktop.png");

      await destinationActions.focus();
      await page.keyboard.press("Enter");
      const moveUpItem = page.getByRole("menuitem", { name: "Move up" });
      await expect(moveUpItem).toBeVisible();

      const orderSaved = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname ===
            "/web-studio/api/web-studio/page-order" &&
          response.request().method() === "POST",
      );

      await moveUpItem.click();
      const savedOrder = await orderSaved;
      expect(savedOrder.status()).toBe(200);
      expect(savedOrder.request().postDataJSON()).toMatchObject({
        siteId,
        parentPage: null,
        pages: expect.arrayContaining([
          { id: destinationId, position: null },
          { id: parentId, position: null },
        ]),
      });
      await expect(moveUpItem).toBeHidden();
      await expect(
        page.getByRole("menuitem", { name: "Move page…" }),
      ).toBeHidden();
      await expect.poll(() => orderEndpointCalls).toBeGreaterThanOrEqual(1);

      const destinationRow = main
        .locator("li")
        .filter({ has: page.getByRole("link", { name: destinationTitle }) })
        .first();

      await expect(destinationRow).toContainText("Public");
      await expect(destinationRow).not.toContainText("Changed");

      await expect(destinationActions).toBeFocused();
      await destinationActions.press("Enter");
      await page.getByRole("menuitem", { name: "Move after…" }).press("Enter");

      const position = page.getByRole("dialog", {
        name: `Move “${destinationTitle}” after…`,
      });

      await expect(position.getByRole("searchbox")).toHaveAttribute(
        "placeholder",
        "Search by title or draft address",
      );
      await position.getByRole("searchbox").fill(parentTitle);
      await expect(position.getByRole("status")).toHaveText("1 page found");
      await position
        .getByRole("button", { name: new RegExp(parentTitle) })
        .press("Enter");
      await expect(position).toBeHidden();
      await expect.poll(() => orderEndpointCalls).toBe(2);
      await expect(destinationActions).toBeFocused();
      await expect(destinationRow).toContainText(`/${destinationSlug}`);

      const childActions = page.getByRole("button", {
        name: `Actions for ${childTitle}`,
      });

      await childActions.focus();
      await page.keyboard.press("Enter");
      await page.getByRole("menuitem", { name: "Move page…" }).click();

      const moveDialog = page.getByRole("dialog", {
        name: `Move “${childTitle}”`,
      });

      await expect(moveDialog).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(moveDialog).toBeHidden();
      await expect(childActions).toBeFocused();

      await page.keyboard.press("Enter");
      await page.getByRole("menuitem", { name: "Move page…" }).click();

      const pressBackdrop = () =>
        page
          .locator('[data-slot="dialog-overlay"]')
          .click({ position: { x: 8, y: 8 } });

      await expect(moveDialog).toBeVisible();
      await pressBackdrop();
      await expect(moveDialog).toBeHidden();
      await expect(childActions).toBeFocused();

      await page.keyboard.press("Enter");
      await page.getByRole("menuitem", { name: "Move page…" }).click();
      await expect(moveDialog).toBeVisible();
      await expectNoAxeViolations(page, "Move page dialog");
      await saveShot(page, info, "02-move-page-dialog.png");

      const moveParentTrigger = moveDialog.getByRole("button", {
        name: `New parent page ${parentTitle} (/${renamedParentSlug})`,
      });

      await moveParentTrigger.focus();
      await page.keyboard.press("Enter");

      const moveSearch = page.getByRole("textbox", {
        name: "Search parent pages",
      });

      await expect(moveSearch).toBeFocused();
      await moveSearch.fill(grandchildTitle);

      const unavailable = page.getByRole("region", {
        name: "Pages that can’t be chosen as a parent",
      });

      await expect(unavailable).toContainText(grandchildTitle);
      await expect(unavailable).not.toContainText("more page");
      await moveSearch.fill(destinationTitle);
      await expect(
        page.getByRole("option", { name: new RegExp(destinationTitle) }),
      ).toBeVisible();
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await expect(
        moveDialog.getByRole("button", {
          name: `New parent page ${destinationTitle} (/${destinationSlug})`,
        }),
      ).toBeVisible();

      await expect(
        moveDialog.getByText(`New address: /${destinationSlug}/team`),
      ).toBeVisible();

      const moveEndpoint = (url: URL) =>
        url.pathname === `/web-studio/api/pages/${childId}`;

      const submitMove = moveDialog.getByRole("button", { name: "Move page" });
      const refusal = "Choose a different parent.";

      await page.route(
        moveEndpoint,
        (route) => route.fulfill({ status: 422, json: { error: refusal } }),
        { times: 1 },
      );
      await submitMove.press("Enter");
      await expect(moveDialog.getByRole("alert")).toContainText(refusal);
      await expect(moveDialog.getByRole("heading")).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(
        moveDialog.getByRole("button", {
          name: `New parent page ${destinationTitle} (/${destinationSlug})`,
        }),
      ).toBeFocused();

      const releaseRefusal = Promise.withResolvers<boolean>();
      const focusedDialog = moveDialog.and(page.locator(":focus-within"));

      await page.route(
        moveEndpoint,
        async (route) => {
          await releaseRefusal.promise;
          await route.fulfill({ status: 422, json: { error: refusal } });
        },
        { times: 1 },
      );

      try {
        await submitMove.press("Enter");
        await expect(
          moveDialog.getByRole("button", { name: "Moving…" }),
        ).toBeDisabled();
        await pressBackdrop();
        await expect(focusedDialog).toBeVisible();
      } finally {
        releaseRefusal.resolve(true);
      }

      await expect(moveDialog.getByRole("alert")).toContainText(refusal);
      await expect(focusedDialog).toBeVisible();

      const openElsewhere =
        "You have this page open for editing somewhere else. Save and close it there, or open the page and take over editing.";

      await page.route(
        moveEndpoint,
        async (route) => {
          const opened = route.request().headers()[
            "x-asym-web-studio-loaded-at"
          ];

          await route.fulfill({
            status: 409,
            json: {
              errors: [
                {
                  message: openElsewhere,
                  data: {
                    code: "editing_moved",
                    collection: "pages",
                    id: childId,
                    loadedAt: opened,
                    savedAt: opened,
                  },
                },
              ],
            },
          });
        },
        { times: 1 },
      );
      await moveDialog.getByRole("button", { name: "Move page" }).click();
      await expect(moveDialog.getByRole("alert")).toHaveText(openElsewhere);
      await expect(
        moveDialog.getByRole("button", { name: "Reload list" }),
      ).toHaveCount(0);

      const moveRequests: string[] = [];
      let savedStatus = 0;

      await page.route(moveEndpoint, async (route) => {
        const method = route.request().method();
        moveRequests.push(method);

        if (method === "PATCH") {
          const saved = await route.fetch({ maxRedirects: 0 });
          savedStatus = saved.status();
          await saved.dispose();
          await route.abort("failed");

          return;
        }

        await route.continue();
      });

      await submitMove.click();
      await expect(moveDialog).toBeHidden();
      await page.unroute(moveEndpoint);
      expect(savedStatus).toBe(200);
      expect(moveRequests).toEqual(["PATCH", "GET"]);
      await expect(
        main.getByText(
          `Not public yet. Publish “${childTitle}” to change its address.`,
        ),
      ).toBeVisible();
      await expect(
        main.getByRole("button", { name: `Actions for ${childTitle}` }),
      ).toBeFocused();

      const collapseL1 = main.getByRole("button", {
        name: `Collapse pages below ${level1Title}`,
      });

      await collapseL1.click();
      await expect(main.getByRole("link", { name: level2Title })).toHaveCount(
        0,
      );

      const childActionsAfterFirstMove = main.getByRole("button", {
        name: `Actions for ${childTitle}`,
      });

      await childActionsAfterFirstMove.focus();
      await page.keyboard.press("Enter");
      await page.getByRole("menuitem", { name: "Move page…" }).click();

      const deepMoveDialog = page.getByRole("dialog", {
        name: `Move “${childTitle}”`,
      });

      const deepParentTrigger = deepMoveDialog.getByRole("button", {
        name: `New parent page ${destinationTitle} (/${destinationSlug})`,
      });

      await deepParentTrigger.focus();
      await page.keyboard.press("Enter");
      await page.keyboard.type(level3Title);
      await expect(
        page.getByRole("option", { name: new RegExp(level3Title) }),
      ).toBeVisible();
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await expect(
        deepMoveDialog.getByText(`New address: /${level1Slug}/l2/l3/team`),
      ).toBeVisible();
      await deepMoveDialog.getByRole("button", { name: "Move page" }).click();
      await expect(deepMoveDialog).toBeHidden();
      await expect(main.getByRole("link", { name: level2Title })).toBeVisible();
      await expect(main.getByRole("link", { name: level3Title })).toBeVisible();
      await expect(main.getByRole("link", { name: childTitle })).toBeVisible();
      await expect(
        main.getByRole("button", { name: `Actions for ${childTitle}` }),
      ).toBeFocused();

      await page.setViewportSize({ width: 390, height: 844 });
      await expectNoHorizontalOverflow(page, "Structure view 390px");
      await expectNoAxeViolations(page, "Structure view 390px");
      await saveShot(page, info, "06-structure-390px.png");

      await page.setViewportSize({ width: 640, height: 400 });
      await main
        .getByRole("link", { name: childTitle })
        .scrollIntoViewIfNeeded();
      await expectNoHorizontalOverflow(page, "Structure view 200% zoom");
      await saveShot(page, info, "09-structure-200pct-zoom.png");
    } finally {
      await cleanupPages(page, createdIds);
    }
  });

  test("keeps the new website's structure when a previous order finishes", async ({
    page,
  }) => {
    const sawPayloadDbFailure = attachPayloadDbConsoleListener(page);
    await signInAs(page, "admin", "demoAdmin", adminBaseURL);
    const main = randomUUID();
    const other = randomUUID();
    const root = randomUUID();
    const pending = Promise.withResolvers<boolean>();

    await page.route("**/web-studio/api/web-studio/sites", (route) =>
      route.fulfill({
        json: {
          sites: [
            { id: main, label: "Main" },
            { id: other, label: "Other" },
          ],
        },
      }),
    );

    const firstPages = [
      { id: randomUUID(), title: "About", slug: "about" },
      { id: randomUUID(), title: "Team", slug: "team" },
    ];

    const otherPages = [
      { id: root, title: "Directory", slug: "directory" },
      {
        id: randomUUID(),
        title: "Directory child",
        slug: "child",
        parentPage: root,
      },
      { id: randomUUID(), title: "Events", slug: "events" },
      ...Array.from({ length: 150 }, (_, index) => ({
        id: randomUUID(),
        title: `Report ${String(index + 1).padStart(3, "0")}`,
        slug: `report-${index + 1}`,
      })),
    ];

    await page.route("**/web-studio/api/pages?*", (route) => {
      const params = new URL(route.request().url()).searchParams;
      const site = params.get("where[site][equals]");

      if (site !== main && site !== other) {
        return route.continue();
      }

      const docs = site === main ? firstPages : otherPages;
      const number = Number(params.get("page"));
      const limit = Number(params.get("limit"));

      return route.fulfill({
        json: {
          docs: docs.slice((number - 1) * limit, number * limit),
          hasNextPage: number * limit < docs.length,
          nextPage: number + 1,
        },
      });
    });
    await page.route("**/web-studio/api/page-orders?*", (route) =>
      route.fulfill({ json: { docs: [], hasNextPage: false } }),
    );
    await page.route(
      "**/web-studio/api/web-studio/page-publication*",
      (route) =>
        route.fulfill({ json: { states: {}, visibility: {}, paths: {} } }),
    );

    const order = "**/web-studio/api/web-studio/page-order";

    await page.route(order, async (route) => {
      await pending.promise;
      await route.fulfill({ json: { positions: {} } });
    });
    await switchOrganization(
      page,
      adminBaseURL,
      requireDemoAdminTenantId(),
      "/web-studio/collections/pages",
    );
    await waitForWebStudioShellOrSkip(page, sawPayloadDbFailure);
    await page.getByRole("button", { name: "Structure", exact: true }).click();

    const tree = page.getByRole("group", { name: "Page structure" });

    await tree.getByRole("button", { name: "Actions for Team" }).press("Enter");
    const saving = page.waitForRequest(order);
    await page.getByRole("menuitem", { name: "Move up" }).press("Enter");
    await saving;
    const website = tree.getByRole("combobox", { name: /^Website/ });
    await website.press("ArrowDown");
    await page.getByRole("option", { name: "Other" }).press("Enter");
    const child = tree.getByRole("link", { name: "Directory child" });
    await expect(child).toBeVisible();
    await expect(website).toBeFocused();
    pending.resolve(true);
    await tree
      .getByRole("button", { name: "Actions for Events" })
      .press("Enter");
    await expect(page.getByRole("menuitem", { name: "Move up" })).toBeEnabled();
    await page.keyboard.press("Escape");
    await expect(child).toBeVisible();

    await tree.getByRole("button", { name: "Next 52 pages" }).press("Enter");
    await expect(tree.getByRole("link", { name: "Report 099" })).toBeFocused();
    await tree
      .getByRole("button", { name: "Previous 100 pages" })
      .press("Enter");
    await expect(
      tree.getByRole("link", { name: "Directory", exact: true }),
    ).toBeFocused();

    const search = tree.getByRole("searchbox", {
      name: "Search page structure",
    });

    await search.fill("Report");
    const next = tree.getByRole("button", { name: "Next results" });
    const previous = tree.getByRole("button", { name: "Previous results" });

    await expect(tree.getByText("Showing 1–100 of 150 pages")).toBeVisible();
    await expect(search).toBeFocused();
    await next.press("Enter");
    await expect(tree.getByRole("link", { name: "Report 101" })).toBeFocused();
    await expect(next).toBeDisabled();
    await previous.press("Enter");
    await expect(tree.getByRole("link", { name: "Report 001" })).toBeFocused();
    await expect(previous).toBeDisabled();

    const refusal = Promise.withResolvers<boolean>();

    await page.route(order, async (route) => {
      await refusal.promise;
      await route.fulfill({
        status: 409,
        json: { error: "Somebody else changed these pages." },
      });
    });

    await tree
      .getByRole("button", { name: "Actions for Report 001" })
      .press("Enter");
    const changing = page.waitForRequest(order);
    await page.getByRole("menuitem", { name: "Move down" }).press("Enter");
    await changing;
    await expect(page.getByRole("menuitem")).toHaveCount(0);

    await tree
      .getByRole("button", { name: "Actions for Report 050" })
      .press("Enter");
    await page.keyboard.press("Home");
    await expect(
      page.getByRole("menuitem", { name: "Move page…" }),
    ).toBeFocused();
    const removed = otherPages.findIndex((item) => item.title === "Report 050");
    expect(removed).toBeGreaterThan(-1);
    otherPages.splice(removed, 1);
    refusal.resolve(true);

    await expect(
      tree.getByText("Somebody else changed these pages."),
    ).toBeVisible();
    await expect(tree.getByRole("link", { name: "Report 051" })).toBeFocused();
  });

  test("resumes a large SQL branch after reload and publishes by keyboard at 320px", async ({
    page,
  }, info) => {
    const sawPayloadDbFailure = attachPayloadDbConsoleListener(page);

    const ids: string[] = [];

    await signInAs(page, "admin", "demoAdmin", adminBaseURL);
    await switchOrganization(
      page,
      adminBaseURL,
      requireDemoAdminTenantId(),
      "/web-studio/collections/pages",
    );
    await waitForWebStudioShellOrSkip(page, sawPayloadDbFailure);

    const connection = largeMoveDatabase();

    try {
      const slug = `work-${Date.now()}`;
      const pathAfter = `/${slug}`;

      const response = await page.request.post(
        `${adminBaseURL}/web-studio/api/pages?draft=true`,
        {
          headers: {
            ...(await writeHeaders(page, adminBaseURL)),
            ...NO_IDLE_CONNECTION,
          },
          data: {
            site: await siteOf(page, adminBaseURL),
            family: "standard",
            title: "Mission reports",
            slug,
          },
        },
      );

      expect(response.status(), await response.text()).toBe(201);
      const root = createdDocSchema.parse(await response.json()).doc.id;
      ids.push(root);

      await withFixture(async (f, [publisher, service, db]) => {
        const before = await preparePage(db, f, root, "about");
        await beginAsService(db);
        const original = await fulfilQuery(db, before);
        await db.query("commit");
        await seedChildren(db, f, 251);

        const startingRelease = z
          .object({ res: z.object({ page_release_id: z.guid() }) })
          .parse(original.rows[0]).res.page_release_id;

        const version = randomUUID();
        const scope = randomUUID();
        const head = randomUUID();
        const savedAt = new Date().toISOString();
        const steps: number[] = [];
        const interrupted = Promise.withResolvers<boolean>();
        let published: string | undefined;
        let confirmations = 0;
        const reads: Promise<boolean>[] = [];

        await page.route(
          "**/web-studio/api/web-studio/page-publication*",
          (route) =>
            route.fulfill({
              json: {
                states: { [root]: "public" },
                visibility: { [root]: "shown" },
                paths: { [root]: published ? pathAfter : "/about" },
              },
            }),
        );

        await page.route("**/web-studio/api/web-studio/heads*", (route) =>
          route.fulfill({
            json: {
              canPublish: true,
              confirmationScope: scope,
              orgDefaultReach: "listed",
              latestVersionId: version,
              plannedPath: pathAfter,
              addressChanging: !published,
              oldLinksCanFollow: true,
              siteNavigations: [],
              head: {
                id: head,
                status: "live",
                path: published ? pathAfter : "/about",
                releaseId: published ?? startingRelease,
                headRevision: published ? 2 : 1,
                reach: "listed",
                sourceVersionId: published ? version : before.pageVersion,
                sourceUpdatedAt: savedAt,
                withdrawalCause: null,
                publishedAt: savedAt,
                updatedAt: savedAt,
              },
            },
          }),
        );

        await page.route(
          "**/web-studio/api/web-studio/page-branch*",
          async (route) => {
            const params = new URL(route.request().url()).searchParams;
            expect(params.get("docId")).toBe(root);

            const readable = reads.shift();

            if (readable && !(await readable)) {
              await route.fulfill({ status: 503, json: {} });

              return;
            }

            await beginAsUser(db, f.publisher, f.tenant, f.devAssignment);

            const result = await db.query(
              "select public.review_site_page_branch($1,$2,$3,$4,$5,$6) as review",
              [
                f.tenant,
                f.site,
                root,
                pathAfter,
                params.has("resume") ? null : (params.get("search") ?? ""),
                Number(params.get("offset")),
              ],
            );

            await db.query("commit");

            const { review } = z
              .object({ review: z.record(z.string(), z.unknown()) })
              .parse(result.rows[0]);

            await route.fulfill({ json: { ...review, path: pathAfter } });
          },
        );

        await page.route(
          "**/web-studio/api/web-studio/prepare-branch",
          async (route) => {
            const step = z
              .object({
                docId: z.literal(root),
                path: z.literal(pathAfter),
                digest: z.string(),
                prepared: z.int(),
                search: z.string(),
                offset: z.int(),
              })
              .parse(route.request().postDataJSON());

            steps.push(step.prepared);

            if (steps.length === 1) {
              await interrupted.promise;
              await route.fulfill({ status: 503, json: {} });

              return;
            }

            await beginAsUser(
              publisher,
              f.publisher,
              f.tenant,
              f.devAssignment,
            );

            const result = await publisher.query(
              "select public.prepare_site_page_branch($1,$2,$3,$4,$5,$6,$7,$8) as progress",
              [
                f.tenant,
                f.site,
                root,
                step.path,
                step.digest,
                step.prepared,
                step.search,
                step.offset,
              ],
            );

            await publisher.query("commit");

            const { progress } = z
              .object({ progress: z.object({ prepared: z.int() }) })
              .parse(result.rows[0]);

            await route.fulfill({ json: progress });
          },
        );

        await page.route(
          "**/web-studio/api/web-studio/publish",
          async (route) => {
            const { requestKey, branchDigest } = publishBodySchema.parse(
              route.request().postDataJSON(),
            );

            confirmations += 1;

            const args = {
              pageDoc: root,
              pageSlug: slug,
              pageVersion: version,
            };

            const intentId = await requestIntent(publisher, f, {
              ...args,
              subjectKind: "standard",
              branchDigest,
              confirmation: { key: requestKey, release: startingRelease },
            });

            await beginAsService(service);

            const result = await fulfilQuery(service, {
              ...args,
              intentId,
              digest: sha256(version),
              pageBody: {
                title: "Mission reports",
                slug,
                path: pathAfter,
                blocks: [],
              },
            });

            await service.query("commit");
            published = z
              .object({ res: z.object({ page_release_id: z.guid() }) })
              .parse(result.rows[0]).res.page_release_id;
            await route.fulfill({
              json: {
                intentId,
                pageReleaseId: published,
                reach: "listed",
                path: pathAfter,
              },
            });
          },
        );

        await page.goto(`${adminBaseURL}/web-studio/collections/pages/${root}`);

        const trigger = page.getByRole("button", {
          name: "Publish",
          exact: true,
        });

        const dialog = page.getByRole("dialog", { name: "Publish page" });

        const search = dialog.getByRole("textbox", {
          name: "Search affected pages",
        });

        const confirm = dialog.getByRole("button", {
          name: "Publish and change 252 addresses",
        });

        await expect(trigger).toBeEnabled();
        await trigger.press("Enter");

        try {
          await search.focus();
        } finally {
          interrupted.resolve(true);
        }

        const title = dialog.getByRole("heading", { name: "Publish page" });
        const retry = dialog.getByRole("button", { name: "Check again" });
        await expect(retry).toBeVisible();
        await expect(
          dialog.getByText("0 of 251 pages are prepared."),
        ).toBeVisible();
        await expect(search).toBeFocused();
        await expect(
          dialog.getByRole("link", { name: "A letter" }).first(),
        ).toBeVisible();
        await expect(confirm).toBeDisabled();
        const heard = await page.evaluateHandle(observeAnnouncements);
        await retry.click();

        await expect(
          dialog.getByText("All pages are ready to publish."),
        ).toBeVisible();

        await expect
          .poll(() => heard.evaluate(({ messages }) => messages))
          .toContain("All pages are ready to publish.");

        expect(steps).toEqual([0, 0, 250]);
        await expect(title).toBeFocused();
        await search.focus();
        await page.keyboard.type("page-1");
        await expect(
          dialog.getByText("Showing 1–100 of 111 pages"),
        ).toBeVisible();
        await expect(search).toBeFocused();

        const next = dialog.getByRole("button", { name: "Next", exact: true });

        const saved = page.waitForResponse(
          (res) =>
            res.url().endsWith("/prepare-branch") &&
            z.object({ offset: z.int() }).parse(res.request().postDataJSON())
              .offset === 100,
        );

        await next.press("Enter");
        await saved;
        await expect(next).toBeFocused();

        const ready = await heard.evaluate(({ messages, disconnect }) => {
          disconnect();

          return messages.filter(
            (text) => text === "All pages are ready to publish.",
          );
        });

        expect(ready).toHaveLength(1);
        await page.keyboard.press("Escape");
        await expect(dialog).toBeHidden();
        await expect(trigger).toBeFocused();
        await page.reload();
        await expect(trigger).toBeEnabled();
        await trigger.press("Enter");
        await expect(search).toHaveValue("page-1");
        await expect(
          dialog.getByText("Showing 101–111 of 111 pages"),
        ).toBeVisible();
        await expect(
          dialog.getByRole("link", { name: "A letter" }),
        ).toHaveCount(11);
        await expect(confirm).toBeEnabled();
        await page.setViewportSize({ width: 320, height: 760 });
        await expectNoHorizontalOverflow(page, "resumed branch");
        expect(
          await dialog.evaluate((node) => node.scrollWidth - node.clientWidth),
        ).toBeLessThanOrEqual(2);
        await expectNoAxeViolations(page, "resumed branch at 320px");
        await saveShot(page, info, "09-large-branch-320px.png");

        reads.push(Promise.resolve(false));
        await search.fill("page-25");
        await expect(
          dialog.getByText(/Your newest search couldn’t be read/),
        ).toBeVisible();
        await expect(search).toBeFocused();
        await expect(search).toHaveValue("page-25");
        await expect(retry).toBeInViewport({ ratio: 1 });
        await expect(
          dialog.getByText("Showing 101–111 of 111 pages"),
        ).toBeVisible();
        await expect(confirm).toBeDisabled();

        await publishPage(db, f, "about/new");
        const fresh = Promise.withResolvers<boolean>();
        reads.push(Promise.resolve(true), fresh.promise);

        try {
          await retry.press("Enter");
          await expect(
            dialog.getByText("Checking pages below this one…"),
          ).toBeVisible();
          await expect(
            dialog.getByRole("button", { name: "Checking…" }),
          ).toBeFocused();
          await expect(search).toHaveValue("page-25");
          await expect(dialog.getByText(/251 of 251|101–111/)).toHaveCount(0);
          await expect(
            dialog.getByRole("link", { name: "A letter" }),
          ).toHaveCount(0);
          await expect(
            dialog.getByRole("button", { name: /^Publish/ }),
          ).toBeDisabled();
        } finally {
          fresh.resolve(false);
        }

        await expect(retry).toBeFocused();
        await expect(search).toHaveValue("page-25");
        await expect(
          dialog.getByRole("button", { name: /^Publish/ }),
        ).toBeDisabled();

        const kept = page.waitForResponse((res) =>
          res.url().endsWith("/prepare-branch"),
        );

        await retry.press("Enter");
        await kept;
        await expect(title).toBeFocused();
        await expect(
          dialog.getByRole("link", { name: "A letter" }),
        ).toHaveCount(3);

        const updated = dialog.getByRole("button", {
          name: "Publish and change 253 addresses",
        });

        await expect(updated).toBeEnabled();
        await updated.press("Enter");
        await expect(dialog).toBeHidden();
        expect(confirmations).toBe(1);

        const moved = await db.query(
          "select count(*)::int as total from public.site_release_heads where site_id=$1 and (path=$2 or starts_with(path,$2||'/'))",
          [f.site, pathAfter],
        );

        expect(moved.rows).toEqual([{ total: 253 }]);
      }, connection);
    } finally {
      await cleanupPages(page, ids);
    }
  });
});
