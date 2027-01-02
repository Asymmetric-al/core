import { randomUUID } from "node:crypto";
import { isJsonBodyRecord } from "../../apps/admin/lib/value-guards";
import type { JsonBodyObject } from "../../apps/admin/lib/value-guards";
import { serializePageForPublish } from "../../apps/admin/src/cms/publish-serializer";
import { newPublicForm } from "@asym/lib/cms/public-form";
import {
  existingPageText,
  textWithPageLink,
} from "../fixtures/existing-page-text";
import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { ConsoleMessage, Locator, Page } from "@playwright/test";
import { Client } from "pg";
import { z } from "zod";

import { adminBaseURL } from "./base-urls";
import {
  attachPayloadDbConsoleListener,
  waitForWebStudioShellOrSkip,
} from "./cms-skip-if-no-payload";
import {
  createDraftPage,
  deleteDocument,
  fixturePerson,
  NO_IDLE_CONNECTION,
  signInAs,
  signsInThroughStub,
  siteOf,
  switchOrganization,
  writeHeaders,
} from "./helpers/web-studio";
import type { PagePublicationAnswer } from "../../apps/admin/src/cms/page-publication";

const payloadIdSchema = z.union([z.string(), z.number()]);

const createdPageSchema = z.object({
  doc: z.object({ id: payloadIdSchema }),
});

const draftPageSchema = z.object({
  content: z.object({ root: z.object({ children: z.array(z.unknown()) }) }),
  title: z.string().optional(),
  _status: z.string().optional(),
});

const savedPreferenceSchema = z.object({
  doc: z.object({ id: z.guid(), value: z.unknown() }),
});

const docsListSchema = z.object({
  docs: z.array(z.unknown()),
});

const consoleType = (message: ConsoleMessage) => message.type();

function attachRenderErrorListeners(page: Page, renderErrors: string[]) {
  const recordRenderError = (message: string) => {
    if (
      /blocking-prerender-current-time|unstable value.*Date\.now\(\)/s.test(
        message,
      )
    ) {
      renderErrors.push(message);
    }
  };

  page.on("console", (message) => {
    if (consoleType(message) === "error") {
      recordRenderError(message.text());
    }
  });
  page.on("pageerror", (error) => recordRenderError(error.message));
}

async function verifyDraftPublicationRow(publicationRow: Locator) {
  if (signsInThroughStub) {
    await expect(
      publicationRow.getByText("Editors only", { exact: true }),
    ).toBeVisible();
    await expect(
      publicationRow.getByText(
        "The website can't show this until it is published.",
        { exact: true },
      ),
    ).toBeVisible();

    return;
  }

  await expect(
    publicationRow.getByText("Publication state unavailable", { exact: true }),
  ).toBeVisible();
  await expect(
    publicationRow.getByRole("button", { name: "Retry" }),
  ).toBeVisible();
  await expect(
    publicationRow.getByText("Editors only", { exact: true }),
  ).toHaveCount(0);
}

async function deletePageDirectly(id: string | number) {
  const client = new Client({
    connectionString: process.env.DATABASE_URL,
  });

  await client.connect();

  try {
    await client.query("delete from cms._pages_v where parent_id = $1", [
      String(id),
    ]);
    await client.query("delete from cms.pages where id = $1", [String(id)]);
  } finally {
    await client.end();
  }
}

async function writeDirectly(text: string, values: unknown[]) {
  const client = new Client({
    connectionString: process.env.DATABASE_URL,
  });

  await client.connect();

  try {
    await client.query(text, values);
  } finally {
    await client.end();
  }
}

async function readEveryPage(drawer: Locator, name: string) {
  const rows = drawer.getByRole("table").locator("tbody tr");
  const next = drawer.getByRole("button", { name: "Next table page" });
  const position = drawer.getByRole("textbox", { name: "Go to table page" });
  const listed = new Set<string>();

  async function readPage(at: number) {
    await expect(position).toHaveValue(String(at));
    await expect(rows.first()).toBeVisible();
    const shown = await rows.allInnerTexts();
    expect(shown.length).toBeLessThanOrEqual(100);

    for (const found of shown.join("\n").match(new RegExp(name, "g")) ?? []) {
      listed.add(found);
    }

    if (await next.isEnabled()) {
      await next.click();
      await readPage(at + 1);
    }
  }

  await readPage(1);

  return listed;
}

async function deleteNativeDraftIfCreated(
  page: Page,
  documentId: string | number | undefined,
) {
  if (documentId === undefined) {
    return;
  }

  const deleted = await deleteDocument(
    page,
    adminBaseURL,
    "pages",
    String(documentId),
  );

  if (signsInThroughStub) {
    expect(deleted.ok()).toBe(true);
  } else {
    expect(deleted.status()).toBe(403);
    await deletePageDirectly(documentId);
  }
}

async function expandMediaComboboxIfCollapsed(page: Page, combobox: Locator) {
  if (await combobox.isVisible()) {
    return;
  }

  const toggle = page
    .locator('[id$="layout-row-0"] button[aria-expanded="false"]')
    .first();

  if (await toggle.isVisible()) {
    await toggle.click();
  }
}

async function verifyBrowserDeleteOutcome(
  page: Page,
  documentId: string | number,
  deleted: { status: number; text: string },
) {
  if (signsInThroughStub) {
    expect(deleted.status).toBe(200);
  } else {
    expect(deleted.status).toBe(403);
    expect(deleted.text).toContain("signed-in session");
    await deletePageDirectly(documentId);
  }

  const gone = await page.request.get(
    `${adminBaseURL}/web-studio/api/pages/${documentId}?draft=true&depth=0`,
  );

  expect(gone.ok()).toBe(false);
}

async function cleanupPickerDraftIfNeeded(
  page: Page,
  documentId: string | number | undefined,
) {
  if (documentId === undefined) {
    return;
  }

  if (signsInThroughStub) {
    const deleted = await deleteDocument(
      page,
      adminBaseURL,
      "pages",
      String(documentId),
    );

    expect(deleted.status()).toBe(200);
  } else {
    await deletePageDirectly(documentId);
  }
}

function recordDraftCleanupAnnotation(cleanupErrors: unknown[]) {
  if (cleanupErrors.length === 0) {
    return;
  }

  test.info().annotations.push({
    type: "cleanup",
    description: `${cleanupErrors.length} draft cleanup action(s) failed`,
  });
}

function throwIfDraftCleanupFailed(cleanupErrors: unknown[]) {
  if (cleanupErrors.length > 0) {
    throw new AggregateError(cleanupErrors, "Draft cleanup failed");
  }
}

test.describe("@cms Web Studio native shell (D-18: WP6 part 2b keys a Web Studio login by its UUID, so the shell signs in a fixture person with a staff row, not Demo access's e2e-admin-user)", () => {
  async function signInAsAdmin(page: Page) {
    const sawPayloadDbFailure = attachPayloadDbConsoleListener(page);
    await signInAs(page, "admin", "demoAdmin", adminBaseURL);
    const membership = fixturePerson("demoAdmin").memberships[0];

    if (!membership) {
      throw new Error("Expected demoAdmin membership.");
    }

    await switchOrganization(
      page,
      adminBaseURL,
      membership.tenantId,
      "/web-studio/collections/pages",
    );
    await waitForWebStudioShellOrSkip(page, sawPayloadDbFailure);
  }

  test("authenticated staff sees Mission Control shell on Pages list", async ({
    page,
  }) => {
    await signInAsAdmin(page);

    await expect(page.getByTestId("web-studio-native-shell")).toBeVisible();
    await expect(
      page.getByRole("heading", { name: /pages/i }).first(),
    ).toBeVisible();
  });

  test("a service worker cannot use a listed Web Studio operation", async ({
    page,
  }) => {
    await signInAsAdmin(page);

    const response = await page.request.get(
      `${adminBaseURL}/web-studio/api/pages`,
      {
        headers: { "service-worker": "script", ...NO_IDLE_CONNECTION },
      },
    );

    expect(response.status()).toBe(403);
    expect(response.headers()["cache-control"]).toBe("no-store");
  });

  test("a provider sign-in view leads to Web Studio recovery", async ({
    page,
  }) => {
    await signInAsAdmin(page);
    await page.goto(`${adminBaseURL}/web-studio/forgot`);
    await expect(
      page.getByRole("heading", { name: "This page isn’t here" }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Back to Web Studio" }),
    ).toHaveAttribute("href", "/web-studio");
  });

  test("the rows, total and bulk deletion use both bookmarked filter groups", async ({
    page,
  }) => {
    await signInAsAdmin(page);
    const stamp = `groups-${Date.now()}`;
    const match = `Both ${stamp}`;
    const moved = `Moved ${stamp}`;
    const changed = `Changed ${stamp}`;
    const kept = `Kept ${stamp}`;
    const first = `First ${stamp}`;
    const second = `Second ${stamp}`;
    const ids: string[] = [];
    const api = `${adminBaseURL}/web-studio/api/forms`;

    const headers = {
      ...(await writeHeaders(page, adminBaseURL)),
      ...NO_IDLE_CONNECTION,
    };

    const site = await siteOf(page, adminBaseURL);

    const remaining = z.object({
      docs: z.array(z.object({ title: z.string() })),
    });

    try {
      for (const title of [match, moved, kept, first, second]) {
        const created = await page.request.post(api, {
          headers,
          data: { title, site, definition: newPublicForm("general_inquiry") },
        });

        expect(created.status()).toBe(201);
        ids.push(String(createdPageSchema.parse(await created.json()).doc.id));
      }

      const query = new URLSearchParams({
        "where[and][0][id][in]": ids.slice(0, 4).join(","),
        "where[or][0][title][equals]": match,
        "where[or][1][title][equals]": second,
        "where[or][2][title][equals]": moved,
        "where[or][3][title][equals]": kept,
        sort: "title",
      });

      await page.goto(`${adminBaseURL}/web-studio/collections/forms?${query}`);
      await expect(
        page.getByRole("checkbox", { name: `Select ${match}` }),
      ).toBeVisible();
      await expect(
        page.getByRole("checkbox", { name: `Select ${first}` }),
      ).toHaveCount(0);
      await expect(
        page.getByRole("checkbox", { name: `Select ${second}` }),
      ).toHaveCount(0);
      await expect(
        page.locator('[data-slot="data-grid-panel-pagination"]'),
      ).toContainText("1 - 3 of 3");
      await page.getByRole("checkbox", { name: `Select ${match}` }).check();
      await page.getByRole("checkbox", { name: `Select ${moved}` }).check();
      await page
        .locator("[data-web-studio-bulk-delete]")
        .getByRole("button", { name: "Delete" })
        .click();

      await expect(page.getByText(/about to delete 2 forms/i)).toBeVisible();

      const renamed = await page.request.patch(`${api}/${ids[1]}`, {
        headers,
        data: { title: changed },
      });

      expect(renamed.status()).toBe(200);

      const deleted = page.waitForResponse(
        (response) =>
          response.request().method() === "DELETE" &&
          response.url().startsWith(`${api}?`),
      );

      await page.getByRole("button", { name: "Confirm", exact: true }).click();
      expect((await deleted).status()).toBe(200);

      const result = await page.request.get(
        `${api}?where[title][like]=${stamp}&sort=title`,
        { headers },
      );

      const { docs } = remaining.parse(await result.json());
      expect(docs.map((doc) => doc.title)).toEqual([
        changed,
        first,
        kept,
        second,
      ]);
    } finally {
      for (const id of ids) {
        await page.request.delete(`${api}/${id}`, { headers });
      }
    }
  });

  test("Pages clears a saved draft grouping and sort while keeping the bookmarked title filter", async ({
    page,
  }) => {
    await signInAsAdmin(page);
    const pages = `${adminBaseURL}/web-studio/collections/pages`;
    const title = "Local CMS Draft Preview";

    const saved = await page.request.get(
      `${pages}?groupBy=_status&sort=-_status`,
    );

    expect(saved.ok()).toBe(true);

    await page.route(
      "**/web-studio/api/web-studio/page-publication?*",
      async (route) => {
        const ids =
          new URL(route.request().url()).searchParams.get("ids")?.split(",") ??
          [];

        await route.fulfill({
          json: {
            states: Object.fromEntries(ids.map((id) => [id, "shared_by_link"])),
            visibility: Object.fromEntries(ids.map((id) => [id, "shown"])),
          } satisfies PagePublicationAnswer,
        });
      },
    );

    const filters = new URLSearchParams({
      "where[or][0][and][0][_status][equals]": "published",
      "where[or][0][and][1][title][equals]": title,
    });

    await page.goto(`${pages}?${filters}`);
    const row = page.getByRole("row").filter({ hasText: title });
    await expect(
      row.getByText("Shared by link", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Local CMS Home" }),
    ).toHaveCount(0);
    await expect(page).toHaveURL(
      (url) =>
        url.searchParams.get("where[or][0][and][0][title][equals]") === title &&
        !decodeURIComponent(url.search).includes("_status"),
    );

    await page.goto(pages);
    await expect(
      page.getByRole("link", { name: "Local CMS Home" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Group by", exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("region", { name: /^Draft/ })).toHaveCount(0);
  });

  test("native shell renders without prerender-time clock errors", async ({
    page,
  }) => {
    const renderErrors: string[] = [];
    attachRenderErrorListeners(page, renderErrors);

    try {
      await signInAsAdmin(page);
      await page.goto(`${adminBaseURL}/web-studio/collections/navigation`);
      await expect(page.getByTestId("web-studio-native-shell")).toBeVisible();
      expect(renderErrors).toEqual([]);
    } finally {
      await page.request.post(`${adminBaseURL}/api/auth/signout`, {
        headers: { Origin: new URL(adminBaseURL).origin },
      });
    }
  });

  async function readBody(page: Page, id: string | number) {
    const read = await page.request.get(
      `${adminBaseURL}/web-studio/api/pages/${id}?draft=true&depth=0`,
      { headers: NO_IDLE_CONNECTION },
    );

    return draftPageSchema.parse(await read.json()).content;
  }

  test("rich text checks a picture before it puts it in the draft", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await signInAsAdmin(page);

    const id = await createDraftPage(
      page,
      adminBaseURL,
      `Picture in text ${Date.now()}`,
    );

    try {
      await page.goto(`${adminBaseURL}/web-studio/collections/pages/${id}`);
      const editor = page.getByRole("textbox", { name: "Body text" });
      await editor.click();
      await page.keyboard.type("/relationship");
      await page.getByText("Relationship", { exact: true }).last().click();
      const drawer = page.getByRole("dialog").last();

      const opener = drawer
        .getByRole("table")
        .locator("tbody tr")
        .first()
        .getByRole("button")
        .first();

      await opener.press("Enter");

      const review = drawer.getByRole("region", {
        name: "Where this picture may be shown",
      });

      await expect(review.getByRole("alert")).toContainText(
        "We couldn’t check this picture.",
      );
      await expect(
        review.getByRole("button", { name: "Use this picture" }),
      ).toHaveCount(0);
      await drawer
        .getByRole("button", { name: "Cancel choice" })
        .press("Enter");
      await expect(drawer.getByRole("table")).toBeVisible();
      await expect(opener).toBeFocused();
      await expect(editor.locator("[data-lexical-decorator]")).toHaveCount(0);

      const announcement = page.locator(
        '[data-ui-sdk-announcer][aria-live="polite"]',
      );

      await expect(announcement).toHaveText("Choice cancelled.");

      await page.route(
        "**/web-studio/api/web-studio/media/answers",
        async (route) => {
          const body: unknown = route.request().postDataJSON();

          const lookup = z
            .object({
              assetIds: z.tuple([z.guid()]),
              siteId: z.guid(),
            })
            .safeParse(body);

          if (!lookup.success) {
            await route.fulfill({ status: 409 });

            return;
          }

          await route.fulfill({
            json: [
              {
                assetId: lookup.data.assetIds[0],
                siteId: lookup.data.siteId,
                website: "Harbor",
                state: "allowed",
                reason: "confirmed",
                revision: 1,
                source: "own",
                safety: "no",
                lastDay: null,
              },
            ],
          });
        },
      );

      await opener.press("Enter");
      await review
        .getByRole("button", { name: "Answer the questions" })
        .press("Enter");
      await review
        .getByRole("radio", { name: "We were given permission to use it" })
        .press("Space");
      await review.getByRole("button", { name: "Save answers" }).press("Enter");
      await expect(review.getByRole("alert")).toContainText(
        "The answers changed.",
      );
      await expect(review.getByRole("alert")).toBeFocused();
      await review
        .getByRole("button", { name: "Cancel", exact: true })
        .press("Enter");
      await review
        .getByRole("button", { name: "Use this picture" })
        .press("Enter");
      await expect(drawer).toBeHidden();
      await expect(editor.locator("[data-lexical-decorator]")).toHaveCount(1);
      await expect(editor).toBeFocused();
      await expect(announcement).toHaveText("Picture added.");
    } finally {
      await deleteNativeDraftIfCreated(page, id);
    }
  });

  async function publishAndCheck(page: Page, expected: string) {
    await page
      .getByRole("button", { name: "Publish", exact: true })
      .press("Enter");
    const dialog = page.getByRole("dialog", { name: "Publish page" });
    await dialog.getByRole("radio", { name: /^Listed/ }).press("Space");
    await dialog.getByRole("button", { name: "Publish now" }).press("Enter");
    await expect(
      page.getByText(expected, { exact: true }).first(),
    ).toBeVisible();

    if (await dialog.isVisible()) {
      await page.keyboard.press("Escape");
    }

    await expect(dialog).toBeHidden();
  }

  async function checkPublicationLimit(
    page: Page,
    id: string,
    expected: string,
  ) {
    const version = randomUUID();

    await page.route("**/web-studio/api/web-studio/heads*", (route) =>
      route.fulfill({
        json: {
          canPublish: true,
          confirmationScope: version,
          orgDefaultReach: "listed",
          latestVersionId: version,
          head: null,
          siteNavigations: [],
        },
      }),
    );

    const read = async () => {
      const response = await page.request.get(
        `${adminBaseURL}/web-studio/api/pages/${id}?draft=true&depth=0`,
        { headers: NO_IDLE_CONNECTION },
      );

      expect(response.status()).toBe(200);
      const draft: unknown = await response.json();

      if (!isJsonBodyRecord(draft) || draft.id !== id) {
        throw new Error("The saved page was not returned");
      }

      return draft;
    };

    const serialize = (draft: JsonBodyObject) =>
      serializePageForPublish(draft, {
        mediaAltById: new Map(),
        sitePagePaths: new Map(),
      });

    await page.route("**/web-studio/api/web-studio/publish", async (route) => {
      const draft = await read();

      try {
        serialize(draft);
      } catch (error) {
        if (error instanceof Error) {
          await route.fulfill({ status: 400, json: { error: error.message } });

          return;
        }

        throw error;
      }

      await route.fulfill({
        status: 409,
        json: {
          error:
            "Your organization is publishing a lot of changes right now. Wait a few minutes and publish again.",
        },
      });
    });

    await page.goto(`${adminBaseURL}/web-studio/collections/pages/${id}`);
    await publishAndCheck(page, expected);

    return async () => serialize(await read());
  }

  test("a saved draft with too many lists opens and can be repaired without losing its words", async ({
    page,
  }) => {
    await signInAsAdmin(page);

    const id = await createDraftPage(
      page,
      adminBaseURL,
      `School supplies ${Date.now()}`,
    );

    try {
      const base = { direction: "ltr", format: "", indent: 0, version: 1 };
      const words = "School supplies";

      let node: JsonBodyObject = {
        type: "text",
        text: words,
        detail: 0,
        format: 0,
        mode: "normal",
        style: "",
        version: 1,
      };

      for (let i = 0; i < 16; i += 1) {
        const item = { ...base, type: "listitem", value: 1, children: [node] };
        node = {
          ...base,
          type: "list",
          listType: "bullet",
          tag: "ul",
          start: 1,
          children: [item],
        };
      }

      const response = await page.request.patch(
        `${adminBaseURL}/web-studio/api/pages/${id}?draft=true&depth=0`,
        {
          headers: {
            ...(await writeHeaders(page, adminBaseURL)),
            ...NO_IDLE_CONNECTION,
          },
          data: {
            content: { root: { ...base, type: "root", children: [node] } },
            legacyContentFallback: true,
          },
        },
      );

      expect(response.status(), await response.text()).toBe(200);

      const repaired = await checkPublicationLimit(
        page,
        id,
        "The body text has too many lists inside each other to publish. Move some of them out a level.",
      );

      const editor = page.getByRole("textbox", { name: "Body text" });
      await expect(editor).toContainText(words);
      await expect(editor.getByRole("list")).toHaveCount(16);
      await editor.focus();
      await expect(editor).toBeFocused();
      await page.keyboard.press("Control+End");
      await page.keyboard.press("Control+Shift+Home");

      await expect
        .poll(() => page.evaluate(() => window.getSelection()?.toString()))
        .toBe(words);

      await page.keyboard.press("ArrowLeft");
      await page.keyboard.press("Backspace");
      await expect(editor.getByRole("list")).toHaveCount(15);

      await expect
        .poll(
          async () =>
            JSON.stringify(await readBody(page, id)).match(/"type":"list"/g)
              ?.length,
          { timeout: 30_000 },
        )
        .toBe(15);

      await page.reload();
      await expect(editor).toContainText(words);
      await expect(editor.getByRole("list")).toHaveCount(15);
      expect(JSON.stringify((await repaired()).body.content)).toContain(words);

      await publishAndCheck(
        page,
        "Your organization is publishing a lot of changes right now. Wait a few minutes and publish again.",
      );
    } finally {
      await deleteNativeDraftIfCreated(page, id);
    }
  });

  test("publishing a saved gallery with 101 pictures tells staff the count and the limit", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await signInAsAdmin(page);

    const id = await createDraftPage(
      page,
      adminBaseURL,
      `Gallery ${Date.now()}`,
    );

    const ids = Array.from({ length: 101 }, () => randomUUID());

    try {
      await writeDirectly(
        "insert into cms.media (id,tenant,alt) select asset,$2,'School supplies' from unnest($1::uuid[]) asset",
        [ids, fixturePerson("demoAdmin").memberships[0]?.tenantId],
      );

      const layout = [
        {
          id: randomUUID(),
          blockType: "gallery",
          images: ids.map((media) => ({ media, id: randomUUID() })),
        },
      ];

      await writeDirectly("update cms.pages set layout=$2 where id=$1", [
        id,
        JSON.stringify(layout),
      ]);
      await writeDirectly(
        "update cms._pages_v set version_layout=$2 where parent_id=$1 and latest",
        [id, JSON.stringify(layout)],
      );

      const publishAgain = await checkPublicationLimit(
        page,
        id,
        "This page has too many pictures to publish. It has 101, and a page can have up to 100.",
      );

      await expect(publishAgain()).rejects.toThrow("It has 101");
    } finally {
      await deleteNativeDraftIfCreated(page, id);
      await writeDirectly("delete from cms.media where id=any($1::uuid[])", [
        ids,
      ]);
    }
  });

  test("the picture list shows at most 100 rows when a larger number is saved or was saved earlier, and its pages reach every picture", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await signInAsAdmin(page);

    const added = 130;
    const name = `Listed picture ${Date.now()}`;
    const tenantId = fixturePerson("demoAdmin").memberships[0]?.tenantId;
    const preference = `${adminBaseURL}/web-studio/api/payload-preferences/collection-media`;

    const headers = {
      ...(await writeHeaders(page, adminBaseURL)),
      ...NO_IDLE_CONNECTION,
    };

    let id: string | number | undefined;
    let preferenceId: string | undefined;

    try {
      await writeDirectly(
        `insert into cms.media (tenant, alt, created_at)
         select $1::varchar, $2::text || ' ' || lpad(n::text, 3, '0'),
                timestamptz '2001-01-01' + n * interval '1 second'
         from generate_series(1, $3::int) n`,
        [tenantId, name, added],
      );

      const saved = await page.request.post(preference, {
        headers,
        data: { value: { limit: 5000 } },
      });

      expect(saved.ok()).toBe(true);
      const { doc } = savedPreferenceSchema.parse(await saved.json());
      preferenceId = doc.id;
      expect(doc.value).toEqual({ limit: 100 });

      await writeDirectly(
        `update cms.payload_preferences set value = '{"limit":5000}' where id = $1`,
        [preferenceId],
      );

      id = await createDraftPage(
        page,
        adminBaseURL,
        `Picture list ${Date.now()}`,
      );
      await page.goto(`${adminBaseURL}/web-studio/collections/pages/${id}`);
      await page.getByRole("textbox", { name: "Body text" }).click();
      await page.keyboard.type("/relationship");
      await page.getByText("Relationship", { exact: true }).last().click();

      const drawer = page.getByRole("dialog").last();
      await expect(drawer.getByRole("table").locator("tbody tr")).toHaveCount(
        100,
      );

      const listed = await readEveryPage(drawer, `${name} \\d{3}`);
      expect(listed.size).toBe(added);
    } finally {
      await writeDirectly(
        "delete from cms.media where tenant = $1 and alt like $2",
        [tenantId, `${name} %`],
      );
      await writeDirectly("delete from cms.payload_preferences where id = $1", [
        preferenceId,
      ]);
      await deleteNativeDraftIfCreated(page, id);
    }
  });

  test("staff can still edit an existing page with a picture, a separator, a checklist and an automatic link", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await signInAsAdmin(page);

    const id = await createDraftPage(
      page,
      adminBaseURL,
      `Existing text ${Date.now()}`,
    );

    const api = `${adminBaseURL}/web-studio/api`;

    try {
      const response = await page.request.get(`${api}/media?limit=1&depth=0`, {
        headers: NO_IDLE_CONNECTION,
      });

      const [picture] = z
        .tuple([z.object({ id: z.string() })])
        .parse(docsListSchema.parse(await response.json()).docs);

      const saved = await page.request.patch(
        `${api}/pages/${id}?draft=true&depth=0`,
        {
          headers: {
            ...(await writeHeaders(page, adminBaseURL)),
            ...NO_IDLE_CONNECTION,
          },
          data: { content: existingPageText(picture.id) },
        },
      );

      expect(saved.status()).toBe(400);
      expect(await saved.text()).toContain("We couldn’t check");

      const fixture = new Client({
        connectionString: process.env.DATABASE_URL,
      });

      await fixture.connect();

      try {
        const prior = [id, JSON.stringify(existingPageText(picture.id))];
        await fixture.query(
          "update cms.pages set content=$2 where id=$1",
          prior,
        );
        await fixture.query(
          "update cms._pages_v set version_content=$2 where parent_id=$1 and latest",
          prior,
        );
      } finally {
        await fixture.end();
      }

      await page.goto(`${adminBaseURL}/web-studio/collections/pages/${id}`);
      const editor = page.getByRole("textbox", { name: "Body text" });
      await expect(
        editor.getByRole("heading", { name: "Library news", level: 1 }),
      ).toHaveCSS("text-align", "center");
      await expect(editor.getByText("Library news")).toHaveCSS(
        "text-decoration-line",
        "underline",
      );
      await expect(editor.locator("hr")).toHaveCount(1);
      await expect(editor.getByText("Books delivered")).toBeVisible();
      await expect(
        editor.getByRole("link", { name: "https://library.example.org" }),
      ).toBeVisible();
      await editor.getByText("welcomes readers.", { exact: false }).click();
      await editor.press("End");
      await page.keyboard.type(" Come visit.");

      await expect
        .poll(async () => JSON.stringify(await readBody(page, id)), {
          timeout: 30_000,
        })
        .toContain("Come visit.");
      await page.reload();
      await expect(editor).toContainText("Come visit.");

      const { root } = await readBody(page, id);
      expect(root.children).toMatchObject([
        { tag: "h1", format: "center", children: [{ format: 8 }] },
        { type: "relationship", relationTo: "media", value: picture.id },
        { type: "horizontalrule" },
        { listType: "check", children: [{ checked: true }] },
        {
          children: [
            { type: "autolink" },
            { text: " welcomes readers. Come visit." },
          ],
        },
      ]);
    } finally {
      await deleteNativeDraftIfCreated(page, id);
    }
  });

  test("a page that links to itself is opened for editing once", async ({
    page,
  }, info) => {
    test.setTimeout(180_000);
    await signInAsAdmin(page);
    const title = `Read again ${Date.now()}`;
    const id = await createDraftPage(page, adminBaseURL, title);

    try {
      const linked = await page.request.patch(
        `${adminBaseURL}/web-studio/api/pages/${id}?draft=true&depth=0`,
        {
          headers: {
            ...(await writeHeaders(page, adminBaseURL)),
            ...NO_IDLE_CONNECTION,
          },
          data: { content: textWithPageLink(id, "Back to the start") },
        },
      );

      expect(linked.ok()).toBe(true);
      await page.goto(`${adminBaseURL}/web-studio/collections/pages/${id}`);

      const text = page.getByRole("textbox", { name: "Body text" });
      await expect(text.getByText("Back to the start")).toBeVisible();
      await text.getByRole("paragraph").click({ position: { x: 24, y: 8 } });
      await page.getByRole("button", { name: "Edit link" }).click();
      await page.getByRole("button", { name: `Edit ${title}` }).click();

      const notice = page.getByRole("heading", {
        name: `“${title}” is already open`,
      });

      const close = page.getByRole("button", { name: "Close window" });
      await expect(notice).toBeVisible();
      await expect(close).toBeFocused();
      await expect(close).toHaveAccessibleDescription(/behind this window/);
      await expect(
        page.locator("[data-web-studio-native-document]"),
      ).toHaveCount(1);

      await page.screenshot({ path: info.outputPath("open-once.png") });
      await close.click();
      await expect(notice).toBeHidden();
    } finally {
      await deleteNativeDraftIfCreated(page, id);
    }
  });

  test("staff add a typed video within text and reopen the same private preview", async ({
    page,
  }, info) => {
    test.setTimeout(180_000);

    async function capture(view: string, label: Locator) {
      for (const width of [390, 820, 1440]) {
        await page.setViewportSize({ width, height: 1000 });

        await label.scrollIntoViewIfNeeded();
        expect((await label.boundingBox())?.width).toBeGreaterThan(100);

        await page.screenshot({
          path: info.outputPath(`video-${view}-${width}.png`),
        });
      }
    }

    const contacts: string[] = [];

    await page
      .context()
      .route(
        /^https?:\/\/(?:[a-z0-9.-]+\.)?(?:youtube(?:-nocookie)?\.com|youtu\.be|ytimg\.com|googlevideo\.com|vimeo\.com|vimeocdn\.com)\//i,
        async (route) => {
          contacts.push(route.request().url());
          await route.abort();
        },
      );

    await signInAsAdmin(page);

    const id = await createDraftPage(
      page,
      adminBaseURL,
      `Library report ${Date.now()}`,
    );

    try {
      await page.goto(`${adminBaseURL}/web-studio/collections/pages/${id}`);
      const body = page.getByRole("group", { name: "Body text" });
      const editor = body.getByRole("textbox", { name: "Body text" });
      await editor.click();
      await page.keyboard.type("Neighbours open a new library.");
      await page.keyboard.press("Enter");

      const dialog = page.getByRole("dialog", { name: "Add video" });
      const input = dialog.getByRole("textbox", { name: "Video link" });
      const title = dialog.getByRole("textbox", { name: "Video title" });
      const start = dialog.getByRole("spinbutton");

      const choice = dialog.getByRole("radio", {
        name: "The video has captions",
      });

      await body.getByRole("button", { name: "Add video" }).press("Enter");
      await expect(input).toHaveValue("");
      await input.fill("https://example.org");
      await start.fill("1.5");
      await start.press("Enter");
      await expect(input).toBeFocused();
      await expect(input).toHaveAccessibleDescription(/YouTube or Vimeo/);
      await expect(title).toHaveAccessibleDescription(/title/i);
      await expect(start).toHaveAccessibleDescription(/whole number/i);
      const group = dialog.getByRole("radiogroup");
      await expect(group).toHaveAccessibleDescription(/captions/i);

      for (const field of [input, title, start, group]) {
        await expect(field).toHaveAttribute("aria-invalid", "true");
      }

      await capture("error", input);

      await input.fill("https://youtu.be/Qx9_rBdf-H0?t=1m23s&si=share");
      await title.fill("Before our visit");
      await start.clear();
      await title.press("Enter");
      await expect(choice).toBeFocused();
      await choice.press("Space");
      await title.press("Enter");
      await expect(dialog).toHaveCount(0);
      await body.getByRole("button", { name: "Edit video" }).press("Enter");
      const edit = page.getByRole("dialog", { name: "Edit video" });
      const editTitle = edit.getByRole("textbox", { name: "Video title" });
      await expect(editTitle).toHaveValue("Before our visit");
      await expect(edit.getByRole("spinbutton")).toHaveValue("83");
      await expect(
        edit.getByRole("radio", { name: "The video has captions" }),
      ).toBeChecked();
      await editTitle.fill("A library visit");
      await editTitle.press("Enter");
      await expect(
        body.getByText("A library visit", { exact: true }),
      ).toBeVisible();
      await expect(body.getByText("Before our visit")).toHaveCount(0);

      await expect
        .poll(async () => JSON.stringify(await readBody(page, id)), {
          timeout: 30_000,
        })
        .toContain("A library visit");
      const saved = JSON.stringify(await readBody(page, id));
      expect(saved).toContain("Qx9_rBdf-H0");
      expect(saved).not.toMatch(/youtu\.be|si=share/);
      await page.reload();
      const label = body.getByText("A library visit", { exact: true });
      await expect(label).toBeVisible();
      await expect(
        body.getByText("Neighbours open a new library."),
      ).toBeVisible();

      await capture("editor", label);

      const scan = await new AxeBuilder({ page })
        .include('[role="group"]:has([data-page-video])')
        .withTags(["wcag2a", "wcag2aa"])
        .analyze();

      expect(
        scan.violations.filter(
          (v) => v.impact === "critical" || v.impact === "serious",
        ),
      ).toEqual([]);
      await page.goto(`${adminBaseURL}/web-studio/preview/pages/${id}`);
      const play = page.getByRole("button", { name: /Play video/ });
      await expect(play).toBeDisabled();
      await play.focus();
      await expect(play).toBeFocused();
      await play.press("Enter");
      await expect(
        page.getByText(
          "Plays from YouTube: https://www.youtube.com/watch?v=Qx9_rBdf-H0&t=83s",
        ),
      ).toBeVisible();
      await expect(
        page.locator("article iframe, article a[href*=youtube]"),
      ).toHaveCount(0);

      await capture("preview", page.getByRole("article"));

      expect(contacts).toEqual([]);
      await page.goto(`${adminBaseURL}/web-studio/collections/pages/${id}`);
      const change = body.getByRole("button", { name: "Edit video" });
      const link = edit.getByRole("textbox", { name: "Video link" });
      const seconds = edit.getByRole("spinbutton");
      await change.press("Enter");
      await expect(link).toHaveValue(
        "https://www.youtube.com/watch?v=Qx9_rBdf-H0",
      );
      await seconds.clear();
      await seconds.press("Enter");
      await change.press("Enter");
      await expect(seconds).toHaveValue("");
      await link.fill("https://youtu.be/Qx9_rBdf-H0?t=45");
      await link.press("Enter");
      await change.press("Enter");
      await expect(seconds).toHaveValue("45");
      await page.keyboard.press("Escape");
      await body.getByRole("button", { name: "Remove video" }).press("Enter");
      await expect(editor).toBeFocused();
      await expect(label).toHaveCount(0);
    } finally {
      await deleteNativeDraftIfCreated(page, id);
    }
  });

  test("staff add, move and undo removal of Cards without losing a nested link", async ({
    page,
  }, info) => {
    test.setTimeout(180_000);
    await signInAsAdmin(page);

    const id = await createDraftPage(
      page,
      adminBaseURL,
      `Project news ${Date.now()}`,
    );

    const savedQuestions = {
      blockType: "faq",
      items: [{ question: "Can I help?", answer: "Yes, please get in touch." }],
    };

    const savedCards = {
      blockType: "cards",
      items: [{ title: "Reading together", buttonHref: "/about" }],
    };

    const savedLayout = (
      layout: (typeof savedQuestions | typeof savedCards)[],
    ) =>
      expect
        .poll(
          async () => {
            const response = await page.request.get(
              `${adminBaseURL}/web-studio/api/pages/${id}?draft=true&depth=0`,
              { headers: NO_IDLE_CONNECTION },
            );

            return z
              .object({
                layout: z.array(z.record(z.string(), z.unknown())).nullish(),
              })
              .parse(await response.json());
          },
          { timeout: 30_000 },
        )
        .toMatchObject({ layout });

    try {
      await page.goto(`${adminBaseURL}/web-studio/collections/pages/${id}`);
      const add = page.getByRole("button", { name: /add layout section/i });
      await add.click();
      await page.getByRole("button", { name: "FAQ", exact: true }).click();
      await page.getByRole("button", { name: "Insert", exact: true }).click();
      await page.getByRole("button", { name: /add item/i }).click();
      await page
        .getByRole("textbox", { name: /^Question/ })
        .fill("Can I help?");
      await page
        .getByRole("textbox", { name: /^Answer/ })
        .fill("Yes, please get in touch.");
      await savedLayout([savedQuestions]);
      await add.click();
      await page.getByRole("button", { name: "Cards", exact: true }).click();
      await page.getByRole("button", { name: "Insert", exact: true }).click();
      await page.getByRole("button", { name: /^Add card$/i }).click();
      const layout = page.locator("#field-layout");
      await layout
        .getByRole("textbox", { name: /^Title/ })
        .fill("Reading together");
      await layout
        .getByRole("textbox", { name: /^Text/ })
        .fill("Help a child learn to read.");
      await layout
        .getByRole("textbox", { name: /^Link label/ })
        .fill("Learn more");
      await layout
        .getByRole("textbox", { name: /^Link address/ })
        .fill("/about");

      const actions = (index: number) =>
        page
          .locator(`#layout-row-${index}`)
          .getByRole("button", { name: /more options/i })
          .first();

      await savedLayout([savedQuestions, savedCards]);
      await actions(1).press("Enter");
      await page.getByRole("menuitem", { name: "Move Up" }).press("Enter");
      await expect(
        page.locator("#layout-row-0").getByRole("textbox", { name: /^Title/ }),
      ).toHaveValue("Reading together");
      await actions(0).press("Enter");
      await page.getByRole("menuitem", { name: "Remove" }).press("Enter");
      await expect(
        layout.getByRole("textbox", { name: /^Link address/ }),
      ).toHaveCount(0);
      const undo = page.getByRole("button", { name: "Undo removal" });
      await expect(undo).toBeFocused();
      await expect(undo).toHaveAccessibleDescription("Section removed.");
      await undo.press("Enter");
      const address = layout.getByRole("textbox", { name: /^Link address/ });
      await expect(address).toHaveValue("/about");
      await savedLayout([savedCards, savedQuestions]);
      await page.reload();
      await expect(address).toHaveValue("/about");

      for (const width of [390, 820, 1440]) {
        await page.setViewportSize({ width, height: 1000 });
        await address.scrollIntoViewIfNeeded();
        await page.screenshot({
          path: info.outputPath(`cards-editor-${width}.png`),
        });
      }

      const scan = await new AxeBuilder({ page })
        .include("#field-layout")
        .withTags(["wcag2a", "wcag2aa"])
        .analyze();

      expect(
        scan.violations.filter(
          (v) => v.impact === "critical" || v.impact === "serious",
        ),
      ).toEqual([]);
    } finally {
      await deleteNativeDraftIfCreated(page, id);
    }
  });

  test("staff edits persist as a private draft through native autosave (D-18: WP6 part 2b pages carry a Site and a family)", async ({
    page,
  }) => {
    test.setTimeout(150_000);
    const browserErrors: string[] = [];
    page.on("pageerror", (error) => browserErrors.push(error.message));
    let documentId: string | number | undefined;
    const cleanupErrors: unknown[] = [];

    try {
      await signInAsAdmin(page);
      const slug = `native-draft-check-${Date.now()}`;

      // Payload's REST routes answer under /web-studio/api, and a write
      // carries the document's scope and origin (AL-2675, WP2b slice C).
      const created = await page.request.post(
        `${adminBaseURL}/web-studio/api/pages?draft=true`,
        {
          headers: {
            ...(await writeHeaders(page, adminBaseURL)),
            ...NO_IDLE_CONNECTION,
          },
          data: {
            title: "Native draft check",
            slug,
            site: await siteOf(page, adminBaseURL),
            family: "standard",
            _status: "draft",
            content: {
              root: {
                type: "root",
                children: [],
                direction: null,
                format: "",
                indent: 0,
                version: 1,
              },
            },
          },
        },
      );

      expect(created.status()).toBe(201);
      documentId = createdPageSchema.parse(await created.json()).doc.id;

      await page.reload();
      await expect(
        page.getByText("Native draft check", { exact: true }).first(),
      ).toBeVisible();
      await page.goto(
        `${adminBaseURL}/web-studio/collections/pages/${documentId}`,
      );
      const title = page.getByRole("textbox", { name: /^Title/ }).first();
      await expect(title).toHaveValue("Native draft check");
      const body = page.locator('[data-lexical-editor="true"]').first();
      const message = "Body text entered in a previously empty draft.";
      await expect(body).toBeVisible();

      const opened = await page.request.get(
        `${adminBaseURL}/web-studio/api/pages/${documentId}?draft=true&depth=0`,
        { headers: NO_IDLE_CONNECTION },
      );

      expect(opened.ok()).toBe(true);
      expect(
        draftPageSchema.parse(await opened.json()).content.root.children,
      ).toEqual([]);
      await body.click();
      await page.keyboard.insertText(message);
      await expect(body).toContainText(message);
      const saveDraft = page.getByRole("button", { name: /^Save Draft$/i });
      await expect(saveDraft).toBeVisible();
      await title.fill("Native draft check saved");

      const documentState = page.getByRole("region", {
        name: "Document state",
      });

      await expect(
        documentState.getByText("Autosaved draft", { exact: true }),
      ).toBeVisible();
      await expect(saveDraft).toBeDisabled();

      // Publication state: an unpublished draft stays with editors and is
      // not readable on the organization's site.
      const publicationRow = documentState.locator("dl > div", {
        has: page.getByRole("term").getByText("Visibility", { exact: true }),
      });

      await verifyDraftPublicationRow(publicationRow);

      await expect
        .poll(
          async () => {
            const response = await page.request.get(
              `${adminBaseURL}/web-studio/api/pages/${documentId}?draft=true&depth=0`,
              { headers: NO_IDLE_CONNECTION },
            );

            const doc = response.ok()
              ? draftPageSchema.parse(await response.json())
              : null;

            return (
              doc?.title === "Native draft check saved" &&
              JSON.stringify(doc.content.root.children).includes(message) &&
              doc?._status === "draft"
            );
          },
          { timeout: 60_000 },
        )
        .toBe(true);
      await page.reload();
      await expect(title).toHaveValue("Native draft check saved");
      await expect(body).toContainText(message);
      await expect(page.getByText(/editor state is empty/i)).toHaveCount(0);
      expect(browserErrors).toEqual([]);
    } finally {
      try {
        await deleteNativeDraftIfCreated(page, documentId);
      } catch (error) {
        cleanupErrors.push(error);
      }

      try {
        const signedOut = await page.request.post(
          `${adminBaseURL}/api/auth/signout`,
          { headers: { Origin: new URL(adminBaseURL).origin } },
        );

        expect(signedOut.ok()).toBe(true);
      } catch (error) {
        cleanupErrors.push(error);
      }

      recordDraftCleanupAnnotation(cleanupErrors);
    }

    throwIfDraftCleanupFailed(cleanupErrors);
  });

  // AL-2677, F1 and F13 (fix check G6): where CI runs this spec, Web
  // Studio's two pickers load through Payload's form transport (a POST with
  // X-Payload-HTTP-Method-Override: GET) and a browser's bodyless DELETE, no
  // Content-Length and no Content-Type, removes a document. Web Studio has no
  // upload-type field: its media picker is a relationship to the media
  // upload collection, read by the same Relationship input.
  test("a draft's pickers load by Payload's form transport and a bodyless browser delete removes it (D-18: WP6 part 2b pages carry a Site and a family, and starters replace the template relationship)", async ({
    page,
  }) => {
    test.setTimeout(150_000);
    let documentId: string | number | undefined;

    try {
      await signInAsAdmin(page);
      const headers = await writeHeaders(page, adminBaseURL);

      const created = await page.request.post(
        `${adminBaseURL}/web-studio/api/pages?draft=true`,
        {
          headers: { ...headers, ...NO_IDLE_CONNECTION },
          data: {
            title: "Picker and delete check",
            slug: `picker-delete-check-${Date.now()}`,
            site: await siteOf(page, adminBaseURL),
            family: "standard",
            _status: "draft",
            layout: [{ blockType: "hero", headline: "Picker check" }],
            content: {
              root: {
                type: "root",
                children: [],
                direction: null,
                format: "",
                indent: 0,
                version: 1,
              },
            },
          },
        },
      );

      expect(created.status()).toBe(201);
      documentId = createdPageSchema.parse(await created.json()).doc.id;

      await page.goto(
        `${adminBaseURL}/web-studio/collections/pages/${documentId}`,
      );

      for (const [field, collection] of [
        ["#field-layout__0__backgroundImage", "media"],
      ] as const) {
        const combobox = page.locator(field).getByRole("combobox");
        await expandMediaComboboxIfCollapsed(page, combobox);

        await combobox.click();

        const lookup = page.waitForResponse((response) => {
          const request = response.request();

          return (
            new URL(response.url()).pathname ===
              `/web-studio/api/${collection}` &&
            request.method() === "POST" &&
            request.headers()["x-payload-http-method-override"] === "GET" &&
            Boolean(request.postData()?.includes("Picker"))
          );
        });

        await combobox.fill("Picker");
        const response = await lookup;
        expect(response.status()).toBe(200);
        expect(docsListSchema.parse(await response.json()).docs).toBeInstanceOf(
          Array,
        );
        await combobox.press("Escape");
        const alt = "Local CMS Demo Image";
        await combobox.fill(alt);
        await expect(
          page.getByRole("option", { name: alt }).first(),
        ).toBeVisible();
        await combobox.press("Enter");
        await expect(page.locator(field).getByTitle(alt)).toHaveCount(0);
        await expect(
          page.getByRole("status").filter({ hasText: "Not on the page yet." }),
        ).toContainText(alt);
        await page
          .getByRole("button", { name: "Cancel choice" })
          .press("Enter");
        await expect(combobox).toBeFocused();
        await expect(
          page.locator('[data-ui-sdk-announcer][aria-live="polite"]'),
        ).toHaveText("Choice cancelled.");
      }

      const deleted = await page.evaluate(
        async ({ id, scope }) => {
          const res = await fetch(`/web-studio/api/pages/${id}`, {
            method: "DELETE",
            headers: scope,
          });

          return { status: res.status, text: await res.text() };
        },
        { id: documentId, scope: headers },
      );

      await verifyBrowserDeleteOutcome(page, documentId, deleted);
      documentId = undefined;
    } finally {
      await cleanupPickerDraftIfNeeded(page, documentId);
    }
  });

  test.describe("phone navigation", () => {
    test.use({ viewport: { width: 320, height: 640 }, hasTouch: true });

    test("renders the page list as cards before scripts arrive and keeps tablet sorting", async ({
      page,
    }) => {
      await signInAsAdmin(page);

      const {
        promise: scripts,
        resolve: releaseScripts,
      }: PromiseWithResolvers<void> = Promise.withResolvers();

      await page.route(
        (url) => url.pathname.endsWith(".js"),
        async (route) => {
          await scripts;
          await route.continue();
        },
      );
      const cards = page.getByRole("list", { name: "Pages" });
      const sort = page.getByRole("button", { name: /^Sort/ });

      try {
        await page.goto(`${adminBaseURL}/web-studio/collections/pages`, {
          waitUntil: "commit",
        });
        await expect(
          page.getByRole("heading", { name: "Pages", exact: true }),
        ).toBeVisible();
        await expect.soft(cards).toBeVisible({ timeout: 5000 });
        await expect
          .soft(cards.getByRole("link").first())
          .toBeVisible({ timeout: 3000 });
        await expect.soft(sort).toBeVisible({ timeout: 3000 });
        await expect
          .soft(page.getByRole("table"))
          .toHaveCount(0, { timeout: 3000 });
      } finally {
        releaseScripts();
      }

      await page.waitForLoadState("load");
      await expect(cards).toBeVisible();
      await page.setViewportSize({ width: 768, height: 1024 });
      await expect(cards).toBeVisible();
      await expect(sort).toBeVisible();
      await sort.tap();
      await expect(
        page.getByRole("menuitemradio", { name: "Title" }),
      ).toBeVisible();
      await page.keyboard.press("Escape");
      await page.setViewportSize({ width: 1440, height: 900 });
      await expect(page.getByRole("table")).toBeVisible();
      await expect(cards).toHaveCount(0);
      await expect(sort).toHaveCount(0);
    });

    test("keeps the section and selection controls usable in narrow collections", async ({
      page,
    }) => {
      await signInAsAdmin(page);
      const title = `Mobile page with a long descriptive address ${Date.now()}`;
      const slug = title.toLowerCase().replaceAll(" ", "-");
      const id = await createDraftPage(page, adminBaseURL, title);

      try {
        await page.reload();
        const cards = page.getByRole("list", { name: "Pages" });
        const select = cards.getByRole("checkbox", { name: `Select ${title}` });

        const target = cards.locator("label").filter({
          has: page.getByRole("checkbox", { name: `Select ${title}` }),
        });

        await expect(select).toBeVisible();
        await expect(async () => {
          const size = await target.boundingBox();
          expect(size?.width).toBeGreaterThanOrEqual(44);
          expect(size?.height).toBeGreaterThanOrEqual(44);
        }).toPass({ timeout: 5000 });
        await target.tap({ position: { x: 3, y: 3 } });
        await expect(select).toBeChecked();
        await select.tap();
        await expect(select).not.toBeChecked();
        const address = cards.getByText(`/${slug}`, { exact: true });
        await expect(address).toBeVisible();
        expect(
          await address.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
        ).toBe(true);
        await cards.getByRole("link", { name: title }).tap();
        const save = page.getByRole("button", { name: /^Save Draft$/i });
        await expect(save).toBeVisible();

        const actions = page.locator("header").filter({
          has: page.getByRole("navigation", { name: "Document views" }),
        });

        const preview = actions.getByRole("link", { name: /Open preview/ });

        const settings = actions.getByRole("button", {
          name: "Workspace settings",
        });

        await expect(preview).toBeVisible();

        const rowTop = (control: Locator) =>
          control.evaluate((node) => node.getBoundingClientRect().top);

        expect
          .soft(Math.abs((await rowTop(preview)) - (await rowTop(settings))))
          .toBeLessThanOrEqual(1);
        expect
          .soft((await save.boundingBox())?.height)
          .toBeGreaterThanOrEqual(44);

        const details = page.getByRole("button", {
          name: "Details",
          exact: true,
        });

        await expect(details).toBeVisible();
        expect
          .soft((await details.boundingBox())?.height)
          .toBeGreaterThanOrEqual(44);

        const currentSlug = page
          .getByText(`/${slug}`, { exact: true })
          .filter({ visible: true });

        await expect(currentSlug).toBeVisible();
        expect
          .soft(
            await currentSlug.evaluate(
              (el) => el.scrollWidth <= el.clientWidth + 1,
            ),
          )
          .toBe(true);
        const state = page.locator("[data-web-studio-state-strip] dd:visible");
        expect
          .soft(
            await state.evaluateAll((nodes) =>
              nodes.every(
                (node) =>
                  node.scrollWidth <= node.clientWidth + 1 &&
                  [...node.children].every(
                    (child) => child.scrollWidth <= child.clientWidth + 1,
                  ),
              ),
            ),
          )
          .toBe(true);
        await details.tap();
        await expect(details).toHaveAttribute("aria-expanded", "true");

        for (const width of [640, 768, 1024]) {
          await page.setViewportSize({ width, height: 800 });

          const back = page
            .getByRole("banner")
            .getByRole("link", { name: "Pages", exact: true });

          await expect(back).toBeVisible();
          expect
            .soft(
              await back.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
            )
            .toBe(true);
        }

        await page.setViewportSize({ width: 1440, height: 900 });
        await page
          .getByRole("banner")
          .getByRole("link", { name: "Pages", exact: true })
          .tap();

        const tableAddress = page
          .getByText(`/${slug}`, { exact: true })
          .filter({ visible: true })
          .first();

        await expect(tableAddress).toBeVisible();
        expect
          .soft(
            await tableAddress.evaluate((el) => {
              const container = el.closest(".truncate");

              return (
                el.scrollWidth <= el.clientWidth + 1 &&
                (!container ||
                  container.scrollWidth <= container.clientWidth + 1)
              );
            }),
          )
          .toBe(true);
        await page.setViewportSize({ width: 320, height: 640 });
      } finally {
        await deleteNativeDraftIfCreated(page, id);
      }

      await page.goto(`${adminBaseURL}/web-studio/collections/navigation`);

      const section = page
        .getByRole("banner")
        .getByText("Navigation", { exact: true })
        .filter({ visible: true })
        .first();

      await expect(section).toBeVisible();
      expect(
        await section.evaluate((el) => {
          const box = el.getBoundingClientRect();

          return (
            el.clientWidth >= el.scrollWidth &&
            el.contains(
              document.elementFromPoint(box.right - 1, box.y + box.height / 2),
            )
          );
        }),
      ).toBe(true);
    });
  });

  test("a keyboard user checks an uncertain upload and can keep it at 320 pixels", async ({
    page,
  }) => {
    await signInAsAdmin(page);
    await page.setViewportSize({ width: 320, height: 720 });
    let waiting = false;
    const alt = "The community centre after the school opening";

    await page.route("**/api/cms/media/status", (route) =>
      route.fulfill({
        json: {
          uploads: [
            {
              operationId: "31cb03cc-2314-4a54-be9a-24c1514bf355",
              assetId: "795dee8d-ebc3-4c1e-aec0-b247cea84894",
              startedAt: new Date().toISOString(),
              resumeUntil: new Date(Date.now() + 86_400_000).toISOString(),
              details: { alt, credit: null, folder: null },
              byteSize: 23_456,
              mimeType: "image/jpeg",
              registered: false,
              status: waiting ? "waiting" : "unknown",
              reason: null,
              next: waiting ? "send" : "check",
            },
          ],
        },
      }),
    );

    await page.goto(`${adminBaseURL}/web-studio/collections/media`);

    const trigger = page.getByRole("button", {
      name: /Upload image .*unfinished/,
    });

    await trigger.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Upload image" });
    await expect(dialog.getByText(alt)).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: "Send again" }),
    ).toHaveCount(0);
    waiting = true;
    const check = dialog.getByRole("button", { name: "Check again" });
    await check.focus();
    await page.keyboard.press("Enter");
    await expect(dialog.getByRole("status")).toContainText(
      "Waiting for your image",
    );
    await expect(dialog.getByLabel("Choose the original image")).toBeFocused();
    await expect(
      dialog.getByText(/starts again from the beginning/),
    ).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: "Send again" }),
    ).toBeDisabled();
    const stop = dialog.getByRole("button", { name: "Stop upload" });
    await stop.focus();
    await page.keyboard.press("Enter");
    await expect(
      dialog.getByRole("button", { name: "Keep upload" }),
    ).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(stop).toBeFocused();

    expect(
      await dialog.evaluate(
        (element) => element.scrollWidth <= element.clientWidth + 1,
      ),
    ).toBe(true);
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
  });

  test("missing media previews preserve the record and its identifiers", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInAsAdmin(page);
    await page.route("**/api/media/**", (route) =>
      route.fulfill({ status: 404 }),
    );
    await page.goto(`${adminBaseURL}/web-studio/collections/media`);
    const table = page.getByRole("table");
    const link = table.getByRole("link").first();
    await expect(link).toBeVisible();

    const name = z
      .string()
      .parse(await link.textContent())
      .trim();

    await expect(link).toHaveAccessibleName(name);
    await link.click();
    const inspector = page.getByRole("region", { name: "Details" });
    await expect(inspector).toBeVisible();
    await expect
      .soft(inspector.getByRole("img", { name: "Image unavailable" }))
      .toBeVisible();
    await expect(page.getByLabel("Alt text").first()).toBeVisible();

    const panel = page.getByRole("region", {
      name: "Where this picture may be shown",
    });

    await expect(panel).toBeVisible();
    await expect(panel.getByRole("alert")).toContainText(
      "We couldn’t check this picture.",
    );
    await expect(
      panel.getByRole("button", { name: "Use this picture" }),
    ).toHaveCount(0);
    await panel.getByRole("button", { name: "Try again" }).press("Enter");
    await expect(panel.getByRole("alert")).toBeVisible();
    expect(
      await inspector
        .locator("dd")
        .evaluateAll((nodes) =>
          nodes.every((el) => el.scrollWidth <= el.clientWidth + 1),
        ),
    ).toBe(true);
  });

  test("a missing preview offers a keyboard way back to Web Studio (KB-14)", async ({
    page,
  }) => {
    await signInAsAdmin(page);

    await page.goto(`${adminBaseURL}/web-studio/preview/pages/not-a-real-id`);
    await expect(
      page.getByRole("heading", { level: 1, name: "This page isn’t here" }),
    ).toBeVisible();
    await expect(page.getByText("Private preview")).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: "Back to editor" }),
    ).toHaveCount(0);

    const recoveryLink = page
      .getByTestId("web-studio-native-shell")
      .getByRole("link", { name: "Back to Web Studio" })
      .last();

    await page.locator("body").focus();
    await expect(async () => {
      await page.keyboard.press("Tab");
      await expect(recoveryLink).toBeFocused({ timeout: 250 });
    }).toPass({ intervals: [0], timeout: 30_000 });
    await expect(recoveryLink).toBeFocused();
    await page.keyboard.press("Enter");
    await page.waitForURL(/\/web-studio(\/collections\/pages)?\/?$/);
    await expect(
      page.getByRole("heading", { level: 1, name: "This page isn’t here" }),
    ).toHaveCount(0);
    await expect(
      page.getByTestId("web-studio-native-shell").first(),
    ).toBeVisible();
  });

  test("a signed-out visitor to a missing preview is sent to sign in, not shown the recovery view (KB-14)", async ({
    page,
  }) => {
    const previewPath = "/web-studio/preview/pages/not-a-real-id";

    await page.context().clearCookies();
    await page.goto(`${adminBaseURL}${previewPath}`);
    await page.waitForURL((url) => url.pathname === "/login");
    expect(new URL(page.url()).searchParams.get("next")).toBe(previewPath);
    await expect(
      page.getByRole("heading", { name: "This page isn’t here" }),
    ).toHaveCount(0);
  });

  test("editorial collection routes use the native shell (D-18: WP6 part 2b leaves navigation and media beside pages)", async ({
    page,
  }) => {
    await signInAsAdmin(page);

    const editorialRoutes = [
      { href: "/web-studio/collections/navigation", heading: /navigation/i },
      { href: "/web-studio/collections/media", heading: /media/i },
    ] as const;

    for (const route of editorialRoutes) {
      await page.goto(`${adminBaseURL}${route.href}`);
      await page.waitForURL(new RegExp(route.href.replaceAll("/", "\\/")));
      await waitForWebStudioShellOrSkip(page);
      await expect(page.getByTestId("web-studio-native-shell")).toBeVisible();
      await expect(
        page.getByRole("heading", { name: route.heading }).first(),
      ).toBeVisible();
    }
  });
});
