import { expect, test } from "@playwright/test";

import { z } from "zod";
import { adminBaseURL } from "./base-urls";
import {
  attachPayloadDbConsoleListener,
  waitForWebStudioShellOrSkip,
} from "./cms-skip-if-no-payload";
import {
  deleteDocument,
  fixturePerson,
  signInAs,
  switchOrganization,
} from "./helpers/web-studio";

function requireDemoAdminTenantId(): string {
  const membership = fixturePerson("demoAdmin").memberships[0];

  if (!membership) {
    throw new Error("Expected demoAdmin membership");
  }

  return membership.tenantId;
}

test.describe("@cms Web Studio templates gallery (D-18: WP6 part 2b keys a Web Studio login by its UUID, so the gallery signs in a fixture person with a staff row, not Demo access's e2e-admin-user)", () => {
  async function signInAsAdmin(page: import("@playwright/test").Page) {
    const sawPayloadDbFailure = attachPayloadDbConsoleListener(page);
    await signInAs(page, "admin", "demoAdmin", adminBaseURL);
    await switchOrganization(
      page,
      adminBaseURL,
      requireDemoAdminTenantId(),
      "/web-studio/templates",
    );
    await waitForWebStudioShellOrSkip(page, sawPayloadDbFailure);
  }

  for (const starter of ["standard", "article"]) {
    test(`Back after creating a ${starter} draft offers a fresh starter`, async ({
      page,
    }) => {
      await signInAsAdmin(page);
      const start = `${adminBaseURL}/web-studio/pages/new-from-template?template=${starter}`;
      await page.goto(start);
      const title = page.getByRole("textbox", { name: /^Title/ }).first();
      const created: string[] = [];
      const submissions: string[] = [];

      page.on("request", (request) => {
        if (
          request.method() === "POST" &&
          new URL(request.url()).pathname.endsWith(
            "/web-studio/create-from-template",
          )
        ) {
          submissions.push(
            z.object({ title: z.string() }).parse(request.postDataJSON()).title,
          );
        }
      });

      const create = async (text: string) => {
        await title.fill(text);
        await page.getByRole("button", { name: "Create draft" }).click();
        await expect(page).toHaveURL(/\/collections\/pages\/[a-f0-9-]+$/);
        created.push(
          z.guid().parse(new URL(page.url()).pathname.split("/").at(-1)),
        );
        await expect(title).toHaveValue(text);
        await expect(title).toBeFocused();
      };

      const first = `First ${starter} ${Date.now()}`;
      const second = `Second ${starter} ${Date.now()}`;

      try {
        await create(first);
        await page.goBack();
        await expect(page).toHaveURL(start);
        await expect(title).toBeEditable();
        await expect(title).toHaveValue("");
        await expect(
          page.getByRole("textbox", { name: /URL slug/ }),
        ).toHaveValue("");
        await create(second);
        expect(submissions).toEqual([first, second]);
        expect(new Set(created).size).toBe(2);
      } finally {
        for (const id of created) {
          await deleteDocument(page, adminBaseURL, "pages", id);
        }
      }
    });
  }

  test("starts an article from Pages with the keyboard and offers only story sections", async ({
    page,
  }) => {
    await signInAsAdmin(page);
    await page.goto(`${adminBaseURL}/web-studio/collections/pages`);
    await expect(
      page.getByRole("link", { name: "New page", exact: true }),
    ).toBeVisible();

    const start = page.getByRole("link", { name: "New article", exact: true });
    await start.focus();
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("heading", { name: "New article" }),
    ).toBeVisible();
    await expect(page.getByRole("combobox", { name: /Template/ })).toHaveCount(
      0,
    );
    const title = page.getByRole("textbox", { name: /^Title/ });
    const slug = `school-${Date.now()}`;

    await title.focus();
    await page.keyboard.type(slug);
    await page.keyboard.press("Tab");
    await expect(page.getByRole("textbox", { name: /URL slug/ })).toBeFocused();
    await page.keyboard.press("Tab");
    const date = page.getByLabel("Article date");
    await expect(date).toBeFocused();
    await expect(date).toHaveValue(/^\d{4}-\d{2}-\d{2}$/);
    const day = await date.inputValue();
    const save = page.getByRole("button", { name: "Create draft" });
    await expect(save).toBeEnabled();
    await save.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/collections\/pages\/[a-f0-9-]+$/);
    const id = z.guid().parse(new URL(page.url()).pathname.split("/").at(-1));

    try {
      await expect(
        page.getByText("Article", { exact: true }).first(),
      ).toBeVisible();
      await expect(page.getByRole("combobox", { name: /Kind/ })).toHaveCount(0);
      const editorDate = page.locator('input[name="articleDate"]');
      await expect(editorDate).toHaveAccessibleName("Article date");
      await expect(editorDate).toHaveAttribute("type", "date");
      await expect(editorDate).toHaveValue(day);
      await expect(editorDate).toHaveAccessibleDescription(
        "You can leave this blank until you publish.",
      );

      await editorDate.clear();
      await expect(editorDate).toHaveValue("");
      await editorDate.fill("2024-02-29");
      await expect(editorDate).toHaveValue("2024-02-29");
      await page
        .getByRole("button", { name: /Add Layout section/i })
        .first()
        .click();

      for (const name of [
        "Rich Text Section",
        "Media Feature",
        "Gallery",
        "Testimonial",
        "Call To Action",
      ]) {
        await expect(
          page.getByRole("button", { name, exact: true }).first(),
        ).toBeVisible();
      }

      await expect(
        page.getByRole("button", {
          name: /^(Hero Section|Cards|FAQ|Impact Stats)$/,
        }),
      ).toHaveCount(0);
      await page.keyboard.press("Escape");
      await page
        .getByRole("button", { name: /more options.*document/i })
        .click();
      const copy = page.getByRole("menuitem", { name: "Copy as page" });

      await expect(copy).toBeVisible();

      const indent = await copy.evaluate((item) => {
        const label = document.createRange();
        label.selectNodeContents(item);

        return (
          label.getBoundingClientRect().left -
          item.getBoundingClientRect().left -
          Number.parseFloat(getComputedStyle(item).paddingLeft)
        );
      });

      expect(Math.abs(indent)).toBeLessThanOrEqual(1);
      await copy.click();
      const dialog = page.getByRole("dialog", { name: "Copy as page" });
      await expect(dialog).toBeVisible();
      await expect(
        page.getByText("Empty rich text section", { exact: true }),
      ).toBeVisible();
      await page.setViewportSize({ width: 390, height: 844 });
      const address = "w".repeat(80);
      await dialog.getByLabel("Web address").fill(address);
      const preview = dialog.getByText(`/${address}`, { exact: true });
      await expect(preview).toBeVisible();

      const lines = await preview.evaluate((element) => {
        const text = document.createRange();
        text.selectNodeContents(element);

        return text.getClientRects().length;
      });

      expect(lines).toBeGreaterThan(1);
      expect(
        await dialog.evaluate(
          (element) => element.scrollWidth <= element.clientWidth + 1,
        ),
      ).toBe(true);
      await page.keyboard.press("Escape");
    } finally {
      await deleteDocument(page, adminBaseURL, "pages", id);
    }
  });

  test("templates route loads native shell", async ({ page }) => {
    await signInAsAdmin(page);

    await expect(page.getByTestId("web-studio-native-shell")).toBeVisible();
    await expect(
      page.getByRole("heading", { name: /template/i }).first(),
    ).toBeVisible();

    const cards = page.getByRole("article");

    await expect(cards.getByRole("heading")).toHaveText([
      "Page",
      "Article",
      "Missionary giving page",
      "Project page",
    ]);

    await cards
      .filter({
        has: page.getByRole("heading", { name: "Article", exact: true }),
      })
      .getByRole("link", { name: /Use template/ })
      .click();
    await expect(
      page.getByRole("heading", { name: "New article" }),
    ).toBeVisible();
  });
});
