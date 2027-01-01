import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { Client } from "pg";
import { z } from "zod";

import { adminBaseURL } from "./base-urls";
import {
  waitForEditableField,
  waitForHydratedControl,
} from "./helpers/auth-mail";
import {
  fixturePerson,
  signInAs,
  switchOrganization,
  writeHeaders,
} from "./helpers/web-studio";
import type { Page, TestInfo } from "@playwright/test";

const root = `${adminBaseURL}/web-studio`;
const created = z.object({ doc: z.object({ id: z.guid(), site: z.guid() }) });
const send = "Gemeindeunterstuetzungsangebot anfragen und Nachricht senden";

test.use({ channel: "chrome" });

async function capture(
  page: Page,
  info: TestInfo,
  name: string,
  scope: string,
) {
  for (const width of [390, 820, 1440]) {
    await page.setViewportSize({ width, height: 960 });
    await page.evaluate(() => window.scrollTo(0, 0));

    if (name === "questions") {
      const tabs = page.getByRole("tablist", { name: "Prepare your form" });

      const bottom = await tabs.evaluate(
        (node) => node.getBoundingClientRect().bottom,
      );

      expect(
        await tabs
          .getByRole("tab")
          .last()
          .evaluate((node) => node.getBoundingClientRect().bottom),
      ).toBeLessThanOrEqual(bottom);
    }

    await page.screenshot({
      path: info.outputPath(`${name}-${width}.png`),
      fullPage: true,
    });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
  }

  const scan = await new AxeBuilder({ page })
    .include(scope)
    .withTags(["wcag2a", "wcag2aa"])
    .analyze();

  expect(
    scan.violations.filter(
      (item) => item.impact === "serious" || item.impact === "critical",
    ),
  ).toEqual([]);
}

async function chooseSite(page: Page) {
  const sites = z
    .object({ sites: z.array(z.object({ id: z.guid() })) })
    .parse(
      await (await page.request.get(`${root}/api/web-studio/sites`)).json(),
    );

  if (sites.sites.length > 1) {
    const site = page.getByRole("combobox", { name: /Website/ });
    await site.press("ArrowDown");
    await site.press("Enter");
  }
}

test("@cms staff prepare a form by keyboard, try it privately, and remove it before publishing", async ({
  page,
}, info) => {
  test.setTimeout(300_000);

  const person = z
    .object({ tenantId: z.guid() })
    .parse(fixturePerson("demoAdmin").memberships[0]);

  await signInAs(page, "admin", "demoAdmin", adminBaseURL);
  await switchOrganization(
    page,
    adminBaseURL,
    person.tenantId,
    "/web-studio/collections/forms/create",
  );
  const stamp = Date.now();
  const title = `Contact ${stamp}`;

  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });

  const tab = (name: string) => page.getByRole("tab", { name, exact: true });
  const titleField = page.getByRole("textbox", { name: /Form title/ });
  await expect(titleField).toBeVisible({ timeout: 60_000 });

  await chooseSite(page);
  await titleField.pressSequentially(title);
  await page.getByRole("button", { name: /Resource request/ }).press("Enter");
  await button("Change purpose").press("Enter");
  await button("Undo purpose change").press("Enter");
  await tab("Questions").press("Enter");
  await button("Short text").press("Enter");

  const question = page
    .getByRole("textbox", { name: "Question", exact: true })
    .last();

  await question.press("Control+a");
  await question.pressSequentially("Gemeindeunterstuetzungsangebot");
  await page.getByRole("checkbox", { name: "Answer required" }).press("Space");
  const sendButton = page.getByRole("textbox", { name: "Send button" });
  await sendButton.press("Control+a");
  await sendButton.pressSequentially(send);
  await capture(
    page,
    info,
    "questions",
    '[data-slot="tabs"]:has([aria-label="Prepare your form"])',
  );

  for (const [type, words] of [
    ["One choice", "Preferred time"],
    ["Several choices", "Interests"],
    ["Checkbox", "I agree"],
    ["Date", "Visit date"],
  ] as const) {
    await button(type).press("Enter");
    await question.press("Control+a");
    await question.pressSequentially(words);
    await page
      .getByRole("checkbox", { name: "Answer required" })
      .last()
      .press("Space");
  }

  await expect(button("Long text")).toBeDisabled();
  await tab("Delivery").press("Enter");
  await expect(page.getByText(/Not connected yet/)).toBeVisible();
  await tab("Confirmation").press("Enter");
  await expect(page.getByLabel("Message after sending")).toBeVisible();
  await tab("Review").press("Enter");
  await expect(
    page.getByText(/Gemeindeunterstuetzungsangebot \(required\)/),
  ).toBeVisible();

  const createResponse = page.waitForResponse(
    (res) =>
      res.request().method() === "POST" &&
      new URL(res.url()).pathname === "/web-studio/api/forms",
  );

  await page.locator("#action-save").press("Enter");
  const createdForm = await createResponse;
  expect(createdForm.status(), await createdForm.text()).toBe(201);
  const { doc: form } = created.parse(await createdForm.json());
  await expect(page).toHaveURL(new RegExp(`/forms/${form.id}`));
  const headers = await writeHeaders(page, adminBaseURL);

  const newPage = await page.request.post(
    `${root}/api/pages?draft=true&depth=0`,
    {
      headers,
      data: {
        title,
        site: form.site,
        slug: `contact-${stamp}`,
        family: "standard",
      },
    },
  );

  const { doc } = created.parse(await newPage.json());
  const database = new Client({ connectionString: process.env.DATABASE_URL });
  await database.connect();

  try {
    const saved = async () => {
      const result = await database.query(
        "select id, version_layout as layout, version_updated_at as saved from cms._pages_v where parent_id=$1 and latest",
        [doc.id],
      );

      return z
        .object({
          id: z.guid(),
          layout: z
            .array(
              z.object({ blockType: z.string(), form: z.string().optional() }),
            )
            .nullish(),
          saved: z.date(),
        })
        .parse(result.rows[0]);
    };

    await page.route("**/web-studio/api/web-studio/heads*", async (route) => {
      const version = await saved();

      const section = version.layout?.findIndex(
        (block) => block.blockType === "form",
      );

      await route.fulfill({
        json: {
          canPublish: true,
          orgDefaultReach: "listed",
          latestVersionId: version.id,
          latestVersionUpdatedAt: version.saved.toISOString(),
          formSection: section === -1 ? undefined : section,
          head: null,
          siteNavigations: [],
        },
      });
    });
    let published = 0;

    await page.route("**/web-studio/api/web-studio/publish", async (route) => {
      const version = await saved();
      expect(version.layout ?? []).toEqual([]);
      published += 1;

      await route.fulfill({
        json: {
          intentId: crypto.randomUUID(),
          pageReleaseId: crypto.randomUUID(),
          reach: "listed",
          path: `/contact-${stamp}`,
        },
      });
    });

    await page.goto(`${root}/collections/pages/${doc.id}`);

    const addSection = page.getByRole("button", {
      name: /Add layout section/i,
    });

    await waitForHydratedControl(addSection);
    await addSection.press("Enter");
    await button("Form").press("Enter");
    await button("Insert").press("Enter");
    const picker = page.getByRole("combobox", { name: "Form", exact: true });
    await expect(picker).toBeEnabled({ timeout: 15_000 });
    await picker.press("Space");
    await expect(page.getByRole("option", { name: title })).toBeVisible();
    await page.getByRole("option", { name: title }).press("Enter");
    await expect
      .poll(saved, { timeout: 30_000 })
      .toMatchObject({ layout: [{ blockType: "form", form: form.id }] });
    await button("Publish").press("Enter");
    await expect(
      page.getByText(/This page has a form that can't receive messages yet/),
    ).toBeVisible();
    await expect(button("Publish now")).toBeDisabled();
    expect(published).toBe(0);
    await page.screenshot({ path: info.outputPath("publish-refusal.png") });
    await button("Go to form").press("Enter");
    await expect(page.locator('[id$="layout-row-0"] :focus')).toHaveCount(1);
    const preview = await page.context().newPage();
    const sent: string[] = [];
    const sample = `PrivateAnswer${stamp}`;

    preview.on("request", (request) => {
      if (
        request.url().includes(sample) ||
        request.postData()?.includes(sample)
      ) {
        sent.push(request.method());
      }
    });
    preview.on("console", (message) => {
      if (message.text().includes(sample)) {
        sent.push("console");
      }
    });

    await preview.goto(`${root}/preview/pages/${doc.id}`);
    const entry = preview.getByRole("form", { name: title });
    const email = entry.getByLabel("Email for our reply");
    await waitForEditableField(email);
    await email.pressSequentially(sample);
    await email.press("Enter");
    await expect(entry.getByRole("alert")).toBeFocused();
    await expect(entry.getByRole("link")).toHaveCount(7);
    await capture(preview, info, "errors", "form");
    await email.press("End");
    await email.pressSequentially("@example.org");
    await entry.getByLabel("How can we help?").pressSequentially(sample);
    await entry
      .getByLabel("Gemeindeunterstuetzungsangebot")
      .pressSequentially(sample);
    await entry.getByRole("radio", { name: "Choice 1" }).press("Space");
    await entry.getByRole("checkbox", { name: "Choice 2" }).press("Space");
    await entry.getByRole("checkbox", { name: "I agree" }).press("Space");
    await entry.getByLabel("Visit date").pressSequentially("01152030");
    await entry.getByRole("button", { name: send }).press("Enter");
    await expect(
      entry.getByText("Preview only. Nothing was sent."),
    ).toBeVisible();
    await expect(entry.getByRole("alert")).toHaveCount(0);
    await expect(email).toHaveValue(`${sample}@example.org`);
    expect(sent).toEqual([]);
    await preview.close();
    await page
      .locator('[id$="layout-row-0"]')
      .getByRole("button", { name: /more options/i })
      .first()
      .press("Enter");
    await page.getByRole("menuitem", { name: "Remove" }).press("Enter");
    await expect
      .poll(async () => (await saved()).layout ?? [], { timeout: 30_000 })
      .toEqual([]);
    await button("Publish").press("Enter");
    await expect(button("Publish now")).toBeEnabled();
    await button("Publish now").press("Enter");
    await expect.poll(() => published).toBe(1);
    await expect(page.getByRole("dialog")).toHaveCount(0);
  } finally {
    await database.query("delete from cms._pages_v where parent_id=$1", [
      doc.id,
    ]);
    await database.query("delete from cms.pages where id=$1", [doc.id]);
    await database.query("delete from cms.forms where id=$1", [form.id]);
    await database.end();
  }
});
