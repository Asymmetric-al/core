import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { z } from "zod";

import {
  bumpGeneration,
  generation,
  moveNameToB,
  P_EMAIL,
  TB,
  proofReady,
  restoreName,
  saveName,
  signIn,
  sql,
} from "./helpers/n2-on";

test.skip(!proofReady(), "run through `bun run test:e2e:n2-on`");

const STALE_MESSAGE =
  "This page was opened for a different organization. Reload the page to continue; nothing was saved.";

const sitePresentationsSchema = z.object({
  docs: z.array(z.object({ id: z.string() })),
});

const createdPageSchema = z.object({
  doc: z.object({ id: z.union([z.string(), z.number()]) }).optional(),
});

const templateResponseSchema = z.object({
  id: z.string().optional(),
});

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function requirePageId(id: string | null): string {
  if (!id) {
    throw new Error("Expected created page id");
  }

  return id;
}

async function documentFetchInPlace(page: Page) {
  await expect(page.locator("[data-web-studio-scope]")).toBeAttached();
  await page.waitForFunction(
    () => !window.fetch.toString().includes("[native code]"),
  );
}

async function enterWebStudio(page: Page) {
  const documents: string[] = [];
  page.on("request", (request) => {
    if (request.resourceType() === "document") {
      const url = new URL(request.url());
      documents.push(url.pathname + url.search);
    }
  });
  await signIn(page, P_EMAIL);
  await page.goto("/admin/web-studio");
  await page.waitForURL(
    /\/admin\/web-studio\/organization\?next=%2Fweb-studio$/,
  );
  const choice = page.getByRole("button", { name: /Development/ });
  await expect(choice).toBeVisible();
  const before = documents.length;

  const answered = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/admin/web-studio/organization" &&
      response.request().method() === "POST",
  );

  await choice.click();
  const answer = await answered;
  await page.waitForURL((url) => url.pathname === "/admin/web-studio");
  await expect(page.locator("[data-web-studio-scope]")).toBeAttached();

  return {
    documents,
    afterChoice: () => documents.slice(before),
    softRedirect: answer.headers()["x-action-redirect"] ?? null,
  };
}

async function createDraftPage(page: Page, title: string): Promise<string> {
  await documentFetchInPlace(page);

  const sitesText = await page.evaluate(async () => {
    const sites = await fetch(
      "/admin/web-studio/api/site-presentations?limit=1&depth=0&sort=id",
    );

    return await sites.text();
  });

  const site = sitePresentationsSchema.parse(JSON.parse(sitesText)).docs[0]?.id;

  const created = await page.evaluate(
    async ({ pageTitle, siteId }) => {
      const response = await fetch("/admin/web-studio/api/pages?draft=true", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          title: pageTitle,
          slug: pageTitle.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-"),
          site: siteId,
          family: "standard",
          _status: "draft",
        }),
      });

      return {
        ok: response.ok,
        status: response.status,
        text: await response.text(),
      };
    },
    { pageTitle: title, siteId: site },
  );

  const parsed = createdPageSchema.safeParse(JSON.parse(created.text));

  if (!created.ok || !parsed.success || !parsed.data.doc) {
    throw new Error(`create failed: ${created.status}`);
  }

  return String(parsed.data.doc.id);
}

function titleOf(id: string): string {
  return sql(`SELECT title FROM cms.pages WHERE id::text = '${id}'`);
}

async function deletePage(page: Page, id: string) {
  page.on("dialog", (dialog) => {
    dialog.accept().catch(() => undefined);
  });
  await page.goto("/admin/web-studio");
  await documentFetchInPlace(page);

  const status = await page.evaluate(async (pageId) => {
    const response = await fetch(`/admin/web-studio/api/pages/${pageId}`, {
      method: "DELETE",
    });

    return response.status;
  }, id);

  expect(status).toBe(200);
  expect(titleOf(id)).toBe("");
}

async function deletePageAfter(
  page: Page,
  id: string,
  body: () => Promise<void>,
) {
  let failure: Error | null = null;

  try {
    await body();
  } catch (error) {
    failure = toError(error);
  }

  try {
    await deletePage(page, id);
  } catch (error) {
    failure ??= toError(error);
  }

  if (failure !== null) {
    throw failure;
  }
}

test("a choice in Web Studio's chooser enters by a document load; the API tab shows the JSON and offers no new-tab link; the REST address opened as a page is refused", async ({
  page,
  context,
}) => {
  const studio = await enterWebStudio(page);
  expect(studio.softRedirect).toBeNull();
  expect(studio.afterChoice()).toContain("/admin/web-studio");
  const title = `N2 on api ${Date.now()}`;
  const id = await createDraftPage(page, title);
  await deletePageAfter(page, id, async () => {
    await page.goto(`/admin/web-studio/collections/pages/${id}`);
    await expect(page.locator("[data-web-studio-scope]")).toBeAttached();
    const loginLoads: string[] = [];
    context.on("request", (request) => {
      if (
        request.resourceType() === "document" &&
        new URL(request.url()).pathname.startsWith("/admin/login")
      ) {
        loginLoads.push(request.url());
      }
    });

    const [preview] = await Promise.all([
      context.waitForEvent("page"),
      page
        .locator(`a[href="/admin/web-studio/preview/pages/${id}"]`)
        .filter({ visible: true })
        .first()
        .click(),
    ]);

    await expect(preview.getByRole("heading", { name: title })).toBeVisible();
    expect(new URL(preview.url()).pathname).toBe(
      `/admin/web-studio/preview/pages/${id}`,
    );
    expect(loginLoads).toEqual([]);
    await preview.close();

    await page.goto(`/admin/web-studio/collections/pages/${id}/api`);
    await expect(page.locator(".query-inspector")).toContainText(id);
    await expect(
      page.locator(".query-inspector__api-url-open-button"),
    ).toBeHidden();
    await expect(
      page.locator(".query-inspector__api-url-input"),
    ).toBeAttached();

    const opened = await context.newPage();
    const answer = await opened.goto(`/admin/web-studio/api/pages/${id}`);
    expect(answer?.status()).toBe(409);
    expect(answer?.headers()["x-asym-web-studio-refusal"]).toBe(
      "scope_mismatch",
    );
    await opened.close();
  });
});

async function createFromTemplate(page: Page, stamp: string) {
  const result = await page.evaluate(async (suffix) => {
    const response = await fetch(
      "/admin/web-studio/api/web-studio/create-from-template",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          starterKey: "standard",
          title: `N2 on template ${suffix}`,
          slug: `n2-on-template-${suffix}`,
        }),
      },
    );

    return {
      status: response.status,
      refusal: response.headers.get("x-asym-web-studio-refusal"),
      text: await response.text().catch(() => ""),
    };
  }, stamp);

  let id: string | null = null;

  if (result.text) {
    try {
      const parsed = templateResponseSchema.safeParse(JSON.parse(result.text));

      if (parsed.success && parsed.data.id) {
        id = parsed.data.id;
      }
    } catch {
      id = null;
    }
  }

  return {
    status: result.status,
    refusal: result.refusal,
    id,
  };
}

function pagesWithSlug(slug: string): string {
  return sql(`SELECT count(*) FROM cms.pages WHERE slug = '${slug}'`);
}

test("Web Studio left open after the name's generation moved refuses a page made from a template with the reload prompt, and makes none", async ({
  page,
}) => {
  await enterWebStudio(page);
  await page.waitForLoadState("load");
  await documentFetchInPlace(page);
  await expect(
    page.getByRole("region", { name: "Your documents" }).getByRole("tabpanel"),
  ).toBeVisible();

  const fresh = `${Date.now()}a`;
  const made = await createFromTemplate(page, fresh);
  expect(
    made.status,
    "the same call with the current generation makes a draft",
  ).toBe(200);
  expect(made.id).not.toBeNull();
  expect(pagesWithSlug(`n2-on-template-${fresh}`)).toBe("1");

  const removed = await page.evaluate(async (pageId) => {
    const response = await fetch(`/admin/web-studio/api/pages/${pageId}`, {
      method: "DELETE",
    });

    return response.status;
  }, requirePageId(made.id));

  expect(removed).toBe(200);
  expect(pagesWithSlug(`n2-on-template-${fresh}`)).toBe("0");

  const stale = `${Date.now()}b`;
  const saved = saveName();

  try {
    bumpGeneration();
    const answer = await createFromTemplate(page, stale);
    expect(answer).toEqual({
      status: 409,
      refusal: "scope_mismatch",
      id: null,
    });
    const notice = page.getByRole("alertdialog");
    await expect(notice).toBeVisible();
    await expect(notice).toContainText(STALE_MESSAGE);
    expect(pagesWithSlug(`n2-on-template-${stale}`)).toBe("0");
  } finally {
    restoreName(saved);
  }
});

test("Web Studio left open after the name's generation moved refuses a list read and a save with the reload prompt, and saves nothing", async ({
  page,
}) => {
  await enterWebStudio(page);
  const title = `N2 on stale ${Date.now()}`;
  const id = await createDraftPage(page, title);
  const saved = saveName();
  await deletePageAfter(page, id, async () => {
    try {
      await page.goto(`/admin/web-studio/collections/pages/${id}`);
      const field = page.getByRole("textbox", { name: /^Title/ }).first();
      await expect(field).toHaveValue(title);
      await documentFetchInPlace(page);
      await expect(
        page.getByRole("button", { name: /^Save Draft$/i }),
      ).toBeEnabled();

      const moved = String(bumpGeneration());
      await field.fill(`${title} changed`);

      const saving = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname ===
            `/admin/web-studio/api/pages/${id}` &&
          response.request().method() === "PATCH" &&
          !response.url().includes("autosave=true"),
      );

      await page.getByRole("button", { name: /^Save Draft$/i }).click();
      const save = await saving;
      expect(save.status()).toBe(409);
      expect(save.headers()["x-asym-web-studio-refusal"]).toBe(
        "scope_mismatch",
      );
      const notice = page.getByRole("alertdialog");
      await expect(notice).toBeVisible();
      await expect(notice).toContainText(STALE_MESSAGE);

      const list = await page.evaluate(async () => {
        const response = await fetch("/admin/web-studio/api/pages?limit=5");

        return {
          status: response.status,
          refusal: response.headers.get("x-asym-web-studio-refusal"),
        };
      });

      expect(list).toEqual({ status: 409, refusal: "scope_mismatch" });
      expect(titleOf(id)).toBe(title);

      const reloaded = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname.startsWith(
            "/admin/web-studio/api/",
          ) &&
          response.request().headers()["x-asym-scope-generation"] === moved &&
          response.status() === 200,
      );

      await notice.getByRole("button", { name: "Reload" }).click();
      await reloaded;
      await expect(
        page.getByRole("textbox", { name: /^Title/ }).first(),
      ).toHaveValue(title);
    } finally {
      restoreName(saved);
    }
  });
});

test("moving the name to B refuses both a Web Studio REST request and a server function from A's open documents", async ({
  page,
}) => {
  await enterWebStudio(page);
  const rest = await page.context().newPage();
  await rest.goto("/admin/web-studio");
  await documentFetchInPlace(rest);
  const card = page.getByRole("region", { name: "Your documents" });
  await expect(card.getByRole("tabpanel")).toBeVisible();
  const saved = saveName();

  try {
    const priorGeneration = String(generation());
    moveNameToB();
    const current = await page.context().newPage();
    await current.goto("/admin/web-studio");
    await current
      .getByRole("button", { name: "Open Harbor Light Mission" })
      .click();
    await expect(current.locator("[data-web-studio-scope]")).toHaveAttribute(
      "data-web-studio-scope",
      TB,
    );
    const slug = `moved-${Date.now()}`;
    const rejection = await createFromTemplate(rest, slug);
    expect(rejection.id).toBeNull();
    expect(rejection.status).toBe(409);
    expect(rejection.refusal).toBe("scope_mismatch");
    expect(pagesWithSlug(`n2-on-template-${slug}`)).toBe("0");

    const call = page.waitForResponse(
      (answer) =>
        answer.request().method() === "POST" &&
        new URL(answer.url()).pathname === "/admin/web-studio" &&
        Boolean(answer.request().headers()["next-action"]),
    );

    await card.getByRole("tab", { name: "Recently viewed" }).click();
    const refused = await call;
    expect(refused.status()).toBe(500);
    expect(refused.request().headers()["x-asym-web-studio-generation"]).toBe(
      priorGeneration,
    );
    await expect(page.getByRole("alertdialog")).toContainText(STALE_MESSAGE);
  } finally {
    restoreName(saved);
    await rest.close();
  }
});
