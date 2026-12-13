import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import pg from "pg";

import { adminBaseURL } from "./base-urls";
import {
  attachPayloadDbConsoleListener,
  waitForWebStudioShellOrSkip,
} from "./cms-skip-if-no-payload";
import {
  fixturePerson,
  signInAs,
  signsInThroughStub,
  siteOf,
  switchOrganization,
  writeHeaders,
} from "./helpers/web-studio";

async function deletePageDirectly(id: string | number) {
  const client = new pg.Client({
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

const nativePagesUiDisabled =
  process.env.CMS_WEB_STUDIO_NATIVE_PAGES === "false" ||
  process.env.CMS_WEB_STUDIO_NATIVE_PAGES === "0";

test.describe("@cms Web Studio native shell (D-18: WP6 part 2b keys a Web Studio login by its UUID, so the shell signs in a fixture person with a staff row, not Demo access's e2e-admin-user)", () => {
  test.beforeEach(({}, testInfo) => {
    if (nativePagesUiDisabled) {
      testInfo.skip(
        true,
        "CMS_WEB_STUDIO_NATIVE_PAGES disables native Pages UI; shell assertions do not apply. Smoke script sets CMS_WEB_STUDIO_NATIVE_PAGES=true — see docs/guides/development/site-studio-payload.md.",
      );
    }
  });

  async function signInAsAdmin(page: Page) {
    const sawPayloadDbFailure = attachPayloadDbConsoleListener(page);
    await signInAs(page, "admin", "demoAdmin", adminBaseURL);
    await switchOrganization(
      page,
      adminBaseURL,
      fixturePerson("demoAdmin").memberships[0]!.tenantId,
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

  test("native shell renders without prerender-time clock errors", async ({
    page,
  }) => {
    const renderErrors: string[] = [];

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
      if (message.type() === "error") {
        recordRenderError(message.text());
      }
    });
    page.on("pageerror", (error) => recordRenderError(error.message));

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

  test("staff edits persist as a private draft through native autosave (D-18: WP6 part 2b pages carry a Site and a family)", async ({
    page,
  }) => {
    test.setTimeout(150_000);
    const browserErrors: string[] = [];
    page.on("pageerror", (error) => browserErrors.push(error.message));
    let documentId: string | number | undefined;
    let testBodyFailed = false;

    try {
      await signInAsAdmin(page);
      const slug = `native-draft-check-${Date.now()}`;

      // Payload's REST routes answer under /web-studio/api, and a write
      // carries the document's scope and origin (AL-2675, WP2b slice C).
      const created = await page.request.post(
        `${adminBaseURL}/web-studio/api/pages?draft=true`,
        {
          headers: await writeHeaders(page, adminBaseURL),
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
      documentId = (await created.json()).doc.id;

      await page.reload();
      await expect(
        page.getByText("Native draft check", { exact: true }).first(),
      ).toBeVisible();
      await page.goto(
        `${adminBaseURL}/web-studio/collections/pages/${documentId}`,
      );
      const title = page.getByRole("textbox", { name: /^Title/ }).first();
      await expect(title).toHaveValue("Native draft check");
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

      if (signsInThroughStub) {
        await expect(
          publicationRow.getByText("Editors only", { exact: true }),
        ).toBeVisible();
        await expect(
          publicationRow.getByText(
            "The site can't show this until it is published.",
            { exact: true },
          ),
        ).toBeVisible();
      } else {
        await expect(
          publicationRow.getByText("Publication state unavailable", {
            exact: true,
          }),
        ).toBeVisible();
        await expect(
          publicationRow.getByRole("button", { name: "Retry" }),
        ).toBeVisible();
        await expect(
          publicationRow.getByText("Editors only", { exact: true }),
        ).toHaveCount(0);
      }

      await expect
        .poll(
          async () => {
            const response = await page.request.get(
              `${adminBaseURL}/web-studio/api/pages/${documentId}?draft=true&depth=0`,
            );

            const doc = response.ok() ? await response.json() : null;

            return (
              doc?.title === "Native draft check saved" &&
              doc?._status === "draft"
            );
          },
          { timeout: 60_000 },
        )
        .toBe(true);
      await page.reload();
      await expect(title).toHaveValue("Native draft check saved");
      expect(browserErrors).toEqual([]);
    } catch (error) {
      testBodyFailed = true;
      throw error;
    } finally {
      const cleanupErrors: unknown[] = [];

      try {
        if (documentId !== undefined) {
          const deleted = await page.request.delete(
            `${adminBaseURL}/web-studio/api/pages/${documentId}`,
            { headers: await writeHeaders(page, adminBaseURL) },
          );

          if (signsInThroughStub) {
            expect(deleted.ok()).toBe(true);
          } else {
            expect(deleted.status()).toBe(403);
            await deletePageDirectly(documentId);
          }
        }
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

      if (cleanupErrors.length) {
        test.info().annotations.push({
          type: "cleanup",
          description: `${cleanupErrors.length} draft cleanup action(s) failed`,
        });

        if (!testBodyFailed) {
          throw new AggregateError(cleanupErrors, "Draft cleanup failed");
        }
      }
    }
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
          headers,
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
      documentId = (await created.json()).doc.id;

      await page.goto(
        `${adminBaseURL}/web-studio/collections/pages/${documentId}`,
      );

      for (const [field, collection] of [
        ["#field-layout__0__backgroundImage", "media"],
      ] as const) {
        const combobox = page.locator(field).getByRole("combobox");

        if (!(await combobox.isVisible())) {
          const toggle = page
            .locator('[id$="layout-row-0"] button[aria-expanded="false"]')
            .first();

          if (await toggle.isVisible()) {
            await toggle.click();
          }
        }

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
        expect((await response.json()).docs).toBeInstanceOf(Array);
        await combobox.press("Escape");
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

      if (signsInThroughStub) {
        expect(deleted.status).toBe(200);

        const gone = await page.request.get(
          `${adminBaseURL}/web-studio/api/pages/${documentId}?draft=true&depth=0`,
        );

        expect(gone.ok()).toBe(false);
        documentId = undefined;
      } else {
        expect(deleted.status).toBe(403);
        expect(deleted.text).toContain("signed-in session");
        await deletePageDirectly(documentId!);

        const gone = await page.request.get(
          `${adminBaseURL}/web-studio/api/pages/${documentId}?draft=true&depth=0`,
        );

        expect(gone.ok()).toBe(false);
        documentId = undefined;
      }
    } finally {
      if (documentId !== undefined) {
        if (signsInThroughStub) {
          await page.request.delete(
            `${adminBaseURL}/web-studio/api/pages/${documentId}`,
            { headers: await writeHeaders(page, adminBaseURL) },
          );
        } else {
          await deletePageDirectly(documentId);
        }
      }
    }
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
