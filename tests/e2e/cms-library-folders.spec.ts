import { randomUUID } from "node:crypto";

import { expect } from "@playwright/test";
import { z } from "zod";

import {
  chooseFromMenu,
  columnButton,
  expectNoAxeViolations,
  expectPageFits,
  expectReachable,
  folderColumn,
  phoneButton,
  phoneSheet,
  resultLine,
  saveShot,
  test,
} from "./helpers/library-folders";

import type { Locator, Page } from "@playwright/test";

const NOTHING_IS_LOST =
  "Nothing will be deleted, unpublished or moved on the website.";

const clearSelection = (page: Page) =>
  page.getByRole("button", { name: "Clear selection", exact: true });

const tick = (page: Page, title: string) =>
  page.getByRole("checkbox", { name: `Select ${title}`, exact: true });

const actionsFor = (place: Locator, name: string) =>
  place.getByRole("button", { name: `Folder actions for ${name}` });

async function expectTableFits(page: Page, state: string) {
  const table = page.getByRole("table");

  await expect(table, state).toBeVisible();

  const beyond = await table.evaluate((element) => {
    let widest = 0;
    let area = element.parentElement;

    while (area) {
      if (getComputedStyle(area).overflowX !== "visible") {
        widest = Math.max(widest, area.scrollWidth - area.clientWidth);
      }

      area = area.parentElement;
    }

    return widest;
  });

  expect(beyond, `sideways scroll in ${state}`).toBeLessThanOrEqual(0);
}

test.describe("@cms Content Library folders in the browser", () => {
  test.describe.configure({ timeout: 180_000 });

  test("organizes pages by keyboard, keeps its place and removes a folder without losing anything", async ({
    page,
    library,
  }) => {
    const campaign = `Campaign ${library.tag}`;
    const renamed = `Appeals ${library.tag}`;
    const spring = `Spring ${library.tag}`;
    const pageTitle = `Folder page ${library.tag}`;
    const storyTitle = `Folder story ${library.tag}`;

    await library.addPage(pageTitle);
    await library.addPage(storyTitle, { family: "article" });
    await library.open();

    const column = folderColumn(page);

    await expect(columnButton(page)).toHaveAttribute("aria-expanded", "false");
    await expect(column).toHaveCount(0);
    await expect(tick(page, pageTitle)).toBeVisible();
    await saveShot(page, "01-no-folders-yet-1280.png");

    await columnButton(page).focus();
    await page.keyboard.press("Enter");
    await expect(column).toBeVisible();

    const newFolder = column.getByRole("button", { name: "New folder" });

    await expect(newFolder).toBeEnabled();
    await newFolder.focus();
    await page.keyboard.press("Enter");

    const creating = page.getByRole("dialog", { name: "New folder" });

    await expect(
      creating.getByText(
        "For staff organization only. Your website won’t change.",
      ),
    ).toBeVisible();
    await creating.getByRole("textbox", { name: "Name" }).fill(campaign);
    await page.keyboard.press("Enter");
    await expect(resultLine(page)).toHaveText(`Created folder “${campaign}”.`);
    await expect(newFolder).toBeFocused();

    await chooseFromMenu(page, actionsFor(column, campaign), "New subfolder");
    await page
      .getByRole("dialog", { name: "New subfolder" })
      .getByRole("textbox", { name: "Name" })
      .fill(spring);
    await page.keyboard.press("Enter");
    await expect(
      column.getByRole("button", { name: spring, exact: true }),
    ).toBeVisible();
    await expect(actionsFor(column, campaign)).toBeFocused();

    await chooseFromMenu(page, actionsFor(column, campaign), "Rename");

    const renaming = page.getByRole("dialog", { name: "Rename folder" });

    await expect(renaming).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(renaming).toHaveCount(0);
    await expect(actionsFor(column, campaign)).toBeFocused();

    await chooseFromMenu(page, actionsFor(column, campaign), "Rename");
    await renaming.getByRole("textbox", { name: "Name" }).fill(renamed);
    await page.keyboard.press("Enter");
    await expect(resultLine(page)).toHaveText(
      `Renamed folder to “${renamed}”.`,
    );
    await expect(actionsFor(column, renamed)).toBeFocused();

    for (const title of [pageTitle, storyTitle]) {
      await tick(page, title).focus();
      await page.keyboard.press("Space");
    }

    await page.getByRole("button", { name: "Move 2 items" }).focus();
    await page.keyboard.press("Enter");

    const picker = page.getByRole("dialog", { name: "Move 2 items" });
    const move = picker.getByRole("button", { name: "Move", exact: true });
    const place = picker.getByRole("radio", { name: renamed });

    await expect(place).toBeVisible();
    await expect(picker.getByRole("radio", { checked: true })).toHaveCount(0);
    await expect(move).toBeDisabled();
    await expectNoAxeViolations(page, "the folder picker for several pages");
    await saveShot(page, "02-picker-for-several-1280.png");

    await place.focus();
    await page.keyboard.press("Space");
    await expect(place).toBeChecked();
    const filter = picker.getByRole("searchbox", { name: "Search folders" });
    await filter.fill("No such destination");
    await expect(place).toHaveCount(0);
    await expect(move).toBeDisabled();
    await filter.clear();
    await expect(place).toBeChecked();
    await expect(move).toBeEnabled();
    await move.focus();
    await page.keyboard.press("Enter");
    await expect(picker).toHaveCount(0);
    await expect(resultLine(page)).toHaveText(`Moved 2 items to “${renamed}”.`);
    await expect(resultLine(page)).toBeFocused();
    await expect(clearSelection(page)).toHaveCount(0);
    await expect(tick(page, pageTitle)).not.toBeChecked();
    await expect(tick(page, storyTitle)).not.toBeChecked();

    await column.getByRole("button", { name: renamed, exact: true }).click();
    await expect(page).toHaveURL(/[?&]folder=/u);
    await expect(resultLine(page)).toBeEmpty();
    await expect(tick(page, storyTitle)).toBeVisible();
    await expectNoAxeViolations(page, "an open folder at 1280 pixels");
    await saveShot(page, "03-open-folder-1280.png");

    await chooseFromMenu(
      page,
      page.getByRole("button", { name: `Actions for ${pageTitle}` }),
      "Move to folder",
    );

    const single = page.getByRole("dialog", { name: "Move to folder" });

    await expect(single.getByText("Current")).toBeVisible();
    const moveOne = single.getByRole("button", { name: "Move", exact: true });

    await single.getByRole("radio", { name: spring }).focus();
    await page.keyboard.press("Space");
    await expect(moveOne).toBeEnabled();
    await moveOne.focus();
    await page.keyboard.press("Enter");
    await expect(resultLine(page)).toHaveText(`Moved 1 item to “${spring}”.`);
    await expect(resultLine(page)).toBeFocused();
    await expect(tick(page, pageTitle)).toHaveCount(0);

    await chooseFromMenu(page, actionsFor(column, renamed), "Remove folder");

    const removing = page.getByRole("alertdialog", {
      name: `Remove “${renamed}”?`,
    });

    await expect(removing).toHaveAccessibleDescription(
      `1 item will become Unfiled, and 1 folder will move to the top level. ${NOTHING_IS_LOST}`,
    );

    await expect(
      removing.getByRole("heading", { name: /Remove “/u }),
    ).toHaveCount(1);

    await expectNoAxeViolations(page, "the question before removing");
    await saveShot(page, "04-remove-folder-1280.png");

    await removing
      .getByRole("button", { name: "Remove folder" })
      .press("Enter");
    await expect(removing).toHaveCount(0);
    await expect(resultLine(page)).toHaveText(`Removed folder “${renamed}”.`);
    await expect(resultLine(page)).toBeFocused();
    await expect(page).not.toHaveURL(/[?&]folder=/u);
    await expect(
      column.getByRole("button", { name: spring, exact: true }),
    ).toBeVisible();

    await columnButton(page).click();

    for (const [title, folder] of [
      [pageTitle, spring],
      [storyTitle, "Unfiled"],
    ] as const) {
      await expect(
        page.getByRole("row").filter({ hasText: title }),
      ).toContainText(folder);
    }

    await saveShot(page, "05-after-removing-1280.png");
  });

  test("ends the selection when the view changes, also with Back and Forward", async ({
    page,
    library,
  }) => {
    const title = `Ticked page ${library.tag}`;
    const above = await library.addFolder(`Year ${library.tag}`);
    const below = await library.addFolder(`Month ${library.tag}`, above.id);

    await library.addPage(title, { folderId: above.id });
    await library.open(`?folder=${above.id}`);

    const column = folderColumn(page);
    const emptyFolder = page.getByText("This folder is empty");

    await tick(page, title).check();
    await expect(clearSelection(page)).toBeVisible();

    await column
      .getByRole("button", { name: `Expand ${above.name}`, exact: true })
      .click();
    await column.getByRole("button", { name: below.name, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`folder=${below.id}`, "u"));
    await expect(emptyFolder).toBeVisible();
    await expect(clearSelection(page)).toHaveCount(0);

    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`folder=${above.id}`, "u"));
    await expect(tick(page, title)).toBeVisible();
    await expect(tick(page, title)).not.toBeChecked();
    await expect(clearSelection(page)).toHaveCount(0);

    await tick(page, title).check();
    await expect(clearSelection(page)).toBeVisible();
    await page.goForward();
    await expect(page).toHaveURL(new RegExp(`folder=${below.id}`, "u"));
    await expect(emptyFolder).toBeVisible();
    await expect(clearSelection(page)).toHaveCount(0);

    await page.reload();
    await expect(page).toHaveURL(new RegExp(`folder=${below.id}`, "u"));
    await expect(emptyFolder).toBeVisible();
    await expect(
      column.getByRole("button", { name: below.name, exact: true }),
    ).toHaveAttribute("aria-current", "page");

    await page.goBack();
    await expect(tick(page, title)).toBeVisible();
    await expect(tick(page, title)).not.toBeChecked();
    await expect(clearSelection(page)).toHaveCount(0);
  });

  test("starts an article in the open folder and shows its folder beside the text", async ({
    page,
    library,
  }) => {
    const title = `Filed article ${library.tag}`;
    const above = await library.addFolder(`News ${library.tag}`);
    const below = await library.addFolder(`Asia ${library.tag}`, above.id);

    await library.open(`?folder=${above.id}`);
    await page
      .getByRole("link", { name: "New article", exact: true })
      .first()
      .click();
    await expect(
      page.getByRole("heading", { name: "New article" }),
    ).toBeVisible();

    const willBeFiled = page.getByText(
      `This article will be in “${above.name}”.`,
    );

    await expect(willBeFiled).toBeVisible();
    await page.getByRole("button", { name: "Don’t use the folder" }).click();
    await expect(
      page.getByText("This article won’t be in a folder."),
    ).toBeVisible();
    await page.getByRole("button", { name: "Use the folder" }).click();
    await expect(willBeFiled).toBeVisible();
    await willBeFiled.scrollIntoViewIfNeeded();
    await saveShot(page, "06-new-article-in-folder-1280.png");

    const updated = `Reports ${library.tag}`;
    const titleField = page.getByRole("textbox", { name: /^Title/u });
    const create = page.getByRole("button", { name: "Create draft" });
    await titleField.fill(title);
    await library.renameAsColleague(above, updated);
    await create.press("Enter");
    await expect(
      page.getByText(`This article will be in “${updated}”.`),
    ).toBeVisible();
    await expect(titleField).toHaveValue(title);
    await expect(create).toBeFocused();
    await create.press("Enter");
    await expect(page).toHaveURL(/\/collections\/pages\/[a-f0-9-]+$/u);

    const inspector = page.getByRole("complementary", { name: "Inspector" });
    const card = page.getByRole("region", { name: "Folder", exact: true });

    await expect(
      inspector.getByRole("region", { name: "Folder" }),
    ).toBeVisible();
    await expect(card).toHaveCount(1);
    await expect(card).toContainText("Staff organization only");
    await expect(card.getByRole("status")).toBeEmpty();
    await expect(card).toContainText(updated);
    await card.scrollIntoViewIfNeeded();
    await saveShot(page, "07-page-folder-beside-text-1280.png");

    await card.getByRole("button", { name: "Move to folder" }).click();

    const picker = page.getByRole("dialog", { name: "Move to folder" });

    await picker.getByRole("radio", { name: below.name }).click();
    await picker.getByRole("button", { name: "Move", exact: true }).click();
    await expect(picker).toHaveCount(0);
    await expect(card).toContainText(`${updated} / ${below.name}`);
    await expect(card.getByRole("status")).toHaveText(
      `Moved to “${below.name}”.`,
    );
    await expect(
      card.getByRole("button", { name: "Move to folder" }),
    ).toBeFocused();

    await page.setViewportSize({ width: 1024, height: 768 });
    await expect(inspector).toBeHidden();
    await expect(card).toHaveCount(1);
    await expect(card).toContainText(`${updated} / ${below.name}`);
    await card.scrollIntoViewIfNeeded();
    await saveShot(page, "08-page-folder-below-text-1024.png");

    await page.setViewportSize({ width: 1280, height: 720 });
    await library.open(`?folder=${below.id}`);
    await expect(tick(page, title)).toBeVisible();
  });

  test("asks for the destination again when a colleague renames it before a folder move", async ({
    page,
    library,
  }) => {
    const source = await library.addFolder(`Letters ${library.tag}`);
    const target = await library.addFolder(`Campaign ${library.tag}`);
    const updated = `Winter ${library.tag}`;
    await library.open();

    await chooseFromMenu(
      page,
      actionsFor(folderColumn(page), source.name),
      "Move folder",
    );

    const dialog = page.getByRole("dialog", { name: `Move “${source.name}”` });
    const inside = dialog.getByRole("combobox", { name: "Inside" });
    const move = dialog.getByRole("button", { name: "Move folder" });
    await inside.click();
    await page.getByRole("option", { name: target.name }).click();
    await library.renameAsColleague(target, updated);
    await move.press("Enter");
    await dialog.getByRole("button", { name: "Refresh" }).press("Enter");

    await expect(dialog.getByRole("status")).toContainText(
      "The folder you chose was renamed or moved. Choose a place again.",
    );

    await expect(inside).toContainText("Choose a place");
    await expect(move).toBeDisabled();
    await inside.click();
    await page.getByRole("option", { name: updated }).click();
    await move.press("Enter");

    await expect(resultLine(page)).toHaveText(
      `Moved folder “${source.name}” to “${updated}”.`,
    );
  });

  test("names the folder in the preview when the list still has the old name", async ({
    page,
    library,
  }) => {
    const folder = await library.addFolder(`Spring ${library.tag}`);
    const updated = `Winter ${library.tag}`;
    await library.open();
    const actions = actionsFor(folderColumn(page), folder.name);
    await expect(actions).toBeVisible();
    await library.renameAsColleague(folder, updated);
    await chooseFromMenu(page, actions, "Remove folder");

    const dialog = page.getByRole("alertdialog", {
      name: `Remove “${updated}”?`,
    });

    await expect(dialog.getByRole("status")).toContainText(
      `“${folder.name}” is now called “${updated}”.`,
    );
    await dialog.getByRole("button", { name: "Remove folder" }).press("Enter");
    await expect(resultLine(page)).toHaveText(`Removed folder “${updated}”.`);
  });

  test("asks again before moving items to a renamed parent", async ({
    page,
    library,
  }) => {
    const parent = await library.addFolder(`Year ${library.tag}`);
    const child = await library.addFolder(`Letters ${library.tag}`, parent.id);
    const updated = `Archive ${library.tag}`;

    await library.addPage(`Letter ${library.tag}`, { folderId: child.id });
    await library.open(`?folder=${child.id}`);

    const column = folderColumn(page);

    await chooseFromMenu(page, actionsFor(column, child.name), "Remove folder");

    const dialog = page.getByRole("alertdialog", {
      name: `Remove “${child.name}”?`,
    });

    const remove = dialog.getByRole("button", { name: "Remove folder" });

    const spoken = dialog.locator('p[aria-live="polite"]');

    await expect(dialog).toHaveAccessibleDescription(/^1 item will stay in/u);

    await expect(spoken).toContainText(
      `Remove “${child.name}”? 1 item will stay in “${parent.name}”`,
    );

    await library.renameAsColleague(parent, updated);
    await remove.press("Enter");
    await expect(dialog.getByRole("status")).toContainText(
      "Review the updated summary",
    );

    await expect(spoken).toContainText(
      `Remove “${child.name}”? 1 item will stay in “${updated}”`,
    );

    await remove.press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(resultLine(page)).toHaveText(
      `Removed folder “${child.name}”.`,
    );
  });

  test("reloads an older page without applying its folder change", async ({
    page,
    library,
  }) => {
    const folder = await library.addFolder(`Before update ${library.tag}`);
    await library.open();

    const column = folderColumn(page);
    await chooseFromMenu(page, actionsFor(column, folder.name), "Rename");

    const dialog = page.getByRole("dialog", { name: "Rename folder" });
    await dialog
      .getByRole("textbox", { name: "Name" })
      .fill(`After update ${library.tag}`);

    await page.route("**/web-studio/folders", async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue();

        return;
      }

      const command = z
        .record(z.string(), z.unknown())
        .parse(route.request().postDataJSON());

      Reflect.deleteProperty(command, "expectedGeneration");
      const postData = JSON.stringify(command);

      if (command.action === "remove") {
        const response = await route.fetch({ postData });

        const legacyFields = z
          .object({ code: z.string(), error: z.string() })
          .parse(await response.json());

        await route.fulfill({ response, json: legacyFields });

        return;
      }

      await route.continue({ postData });
    });
    await dialog.getByRole("button", { name: "Save name" }).click();
    await expect(dialog.getByRole("alert")).toContainText(
      "Web Studio was updated. Reload this page and try again.",
    );
    await dialog.getByRole("button", { name: "Reload page" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(
      column.getByRole("button", { name: folder.name, exact: true }),
    ).toBeVisible();

    await chooseFromMenu(
      page,
      actionsFor(column, folder.name),
      "Remove folder",
    );

    const removal = page.getByRole("alertdialog", {
      name: `Remove “${folder.name}”?`,
    });

    const remove = removal.getByRole("button", { name: "Remove folder" });

    await expect(remove).toBeEnabled();
    await remove.press("Enter");
    await expect(removal.getByRole("alert")).toContainText(
      "Web Studio was updated. Reload this page and try again.",
    );
    await expect(
      removal.getByRole("button", { name: /Refresh|Try again|Reload page/ }),
    ).toHaveCount(0);
    await expect(removal.getByRole("status")).not.toContainText(
      "Review the updated summary",
    );
  });

  test("works on after somebody else renamed or removed a folder", async ({
    page,
    library,
  }) => {
    const folder = await library.addFolder(`Shared ${library.tag}`);
    const newName = `Shared again ${library.tag}`;
    const ownName = `Shared with all ${library.tag}`;

    await library.open();

    const column = folderColumn(page);

    await chooseFromMenu(page, actionsFor(column, folder.name), "Rename");

    const renaming = page.getByRole("dialog", { name: "Rename folder" });

    await expect(renaming.getByRole("status")).toBeEmpty();
    await library.renameAsColleague(folder, newName);
    await renaming.getByRole("textbox", { name: "Name" }).fill(ownName);
    await page.keyboard.press("Enter");
    await renaming
      .getByRole("alert")
      .getByRole("button", { name: "Refresh" })
      .click();
    await expect(
      renaming.getByText(`This folder is now called “${newName}”.`),
    ).toBeVisible();
    await expect(renaming.getByRole("alert")).toHaveCount(0);
    await saveShot(page, "09-refreshed-rename-1280.png");
    await renaming.getByRole("button", { name: "Save name" }).click();
    await expect(resultLine(page)).toHaveText(
      `Renamed folder to “${ownName}”.`,
    );

    await column.getByRole("button", { name: ownName, exact: true }).click();
    await expect(page.getByText("This folder is empty")).toBeVisible();
    await library.removeAsColleague(folder);
    await page.reload();
    await expect(resultLine(page)).toHaveText(
      "That folder is no longer available. Showing all content.",
    );
    await expect(page).not.toHaveURL(/[?&]folder=/u);

    await library.open(`?folder=${randomUUID()}`);
    await expect(resultLine(page)).toHaveText(
      "That folder is no longer available. Showing all content.",
    );
    await expect(page).not.toHaveURL(/[?&]folder=/u);

    await library.open(`?site=${randomUUID()}&folder=unfiled`);
    await expect(resultLine(page)).toHaveText(
      "That website isn’t available. Showing all content.",
    );
    await expect(page).not.toHaveURL(/[?&](?:site|folder)=/u);
    await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
  });

  test("stays a table on a laptop, with the folder column open and closed", async ({
    page,
    library,
  }) => {
    await library.addPage(`Laptop page ${library.tag}`);
    await library.open();
    await expect(columnButton(page)).toHaveAttribute("aria-expanded", "false");
    await expectTableFits(page, "a list without folders");

    await columnButton(page).click();
    await expect(folderColumn(page)).toBeVisible();
    await expectTableFits(page, "a list without folders, column open");

    const folder = await library.addFolder(`Laptop folder ${library.tag}`);

    await library.open();
    await expect(
      folderColumn(page).getByRole("button", {
        name: folder.name,
        exact: true,
      }),
    ).toBeVisible();
    await expectTableFits(page, "a list with folders, column open");
    await saveShot(page, "10-column-open-1280.png");

    await columnButton(page).click();
    await expect(folderColumn(page)).toHaveCount(0);
    await expect(
      page.getByRole("columnheader", { name: "Folder" }),
    ).toBeVisible();
    await expectTableFits(page, "a list with folders, column closed");
    await saveShot(page, "11-column-closed-1280.png");

    await page.reload();
    await expect(
      page.getByRole("columnheader", { name: "Folder" }),
    ).toBeVisible();
    await expect(columnButton(page)).toHaveAttribute("aria-expanded", "false");
    await expect(folderColumn(page)).toHaveCount(0);
  });

  test("keeps its place in a long folder column", async ({ page, library }) => {
    const names = Array.from(
      { length: 30 },
      (_, index) =>
        `Shelf ${String(index + 1).padStart(2, "0")} ${library.tag}`,
    );

    for (const name of names) {
      await library.addFolder(name);
    }

    await library.open();

    const last = folderColumn(page).getByRole("button", {
      name: names.at(-1) ?? "",
      exact: true,
    });

    await expectReachable(last, "the last of 30 folders");
    await last.click();
    await expect(page.getByText("This folder is empty")).toBeVisible();
    await expect(last).toHaveAttribute("aria-current", "page");
    await expect(last, "the opened folder").toBeInViewport({ ratio: 0.98 });
    await saveShot(page, "17-long-folder-column-1280.png");

    await page.reload();
    await expect(last, "the open folder after a reload").toBeInViewport({
      ratio: 0.98,
    });
  });

  test("opens a folder on a phone", async ({ page, library }) => {
    const filed = `Filed page ${library.tag}`;
    const loose = `Loose page ${library.tag}`;
    const folder = await library.addFolder(`Pocket ${library.tag}`);

    await library.addPage(filed, { folderId: folder.id });
    await library.addPage(loose);
    await page.setViewportSize({ width: 320, height: 640 });
    await library.open();

    const button = phoneButton(page);

    await expect(button).toHaveText("Folder: All content");
    expect((await button.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await expect(page.getByRole("link", { name: loose })).toBeVisible();

    await button.click();
    await phoneSheet(page)
      .getByRole("button", { name: folder.name, exact: true })
      .click();
    await expect(phoneSheet(page)).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`folder=${folder.id}`, "u"));
    await expect(button).toHaveText(`Folder: ${folder.name}`);
    await expect(button).toBeFocused();
    await expect(page.getByRole("link", { name: filed })).toBeVisible();
    await expect(page.getByRole("link", { name: loose })).toHaveCount(0);
  });

  test("shows five levels of folders on a phone", async ({ page, library }) => {
    const levels = [
      "Ministry reports",
      "Asia and the Pacific",
      "Field updates",
      "Spring campaign",
      "Partner letters",
    ].map((name) => `${name} ${library.tag}`);

    let parentId: string | null = null;

    for (const name of levels) {
      ({ id: parentId } = await library.addFolder(name, parentId));
    }

    const deepest = levels.at(-1) ?? "";
    const title = `Phone page ${library.tag}`;

    await library.addPage(title, { folderId: parentId ?? undefined });
    await page.setViewportSize({ width: 320, height: 640 });
    await library.open(`?folder=${parentId ?? ""}`);
    await expect(phoneButton(page)).toHaveText(`Folder: ${deepest}`);
    await expectPageFits(page, "an open folder on a phone");
    await saveShot(page, "12-open-folder-320.png");

    await phoneButton(page).click();

    const sheet = phoneSheet(page);

    for (const name of levels) {
      const row = sheet.getByRole("button", { name, exact: true });

      await expectReachable(row, `${name} in the sheet`);
      await expectReachable(
        actionsFor(sheet, name),
        `the menu of ${name} in the sheet`,
      );
      expect((await row.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    }

    await expectNoAxeViolations(page, "the folder sheet on a phone");
    await saveShot(page, "13-five-levels-sheet-320.png");

    await actionsFor(sheet, deepest).click();
    await page.getByRole("menuitem", { name: "Rename", exact: true }).click();

    const renaming = page.getByRole("dialog", { name: "Rename folder" });

    await expect(renaming).toBeVisible();
    await expect(sheet).toHaveCount(0);
    await renaming.getByRole("button", { name: "Cancel" }).click();
    await expect(renaming).toHaveCount(0);
    await expect(phoneButton(page)).toBeFocused();

    await library.open();

    const folderOfCard = page.getByText(`Folder${deepest}`);

    await expect(folderOfCard).toBeVisible();
    await folderOfCard.scrollIntoViewIfNeeded();
    await saveShot(page, "14-card-names-its-folder-320.png");
    await page.getByRole("button", { name: `Actions for ${title}` }).click();
    await page.getByRole("menuitem", { name: "Move to folder" }).click();

    const picker = page.getByRole("dialog", { name: "Move to folder" });

    for (const name of levels) {
      const row = picker.locator("label").filter({ hasText: name });

      await expectReachable(row, `${name} in the picker`);
    }

    await expectReachable(
      picker.getByRole("button", { name: "Move", exact: true }),
      "the main button of the picker",
    );
    await expectPageFits(page, "the picker on a phone");
    await expectNoAxeViolations(page, "the picker on a phone");
    await saveShot(page, "15-five-levels-picker-320.png");
  });

  for (const size of [
    { width: 640, height: 360 },
    { width: 320, height: 256 },
  ]) {
    test(`reaches the main button of every folder dialog at ${size.width} by ${size.height}`, async ({
      page,
      library,
    }) => {
      const folder = await library.addFolder(`Low window ${library.tag}`);
      const title = `Low page ${library.tag}`;

      await library.addFolder(`Other ${library.tag}`);
      await library.addPage(title);
      await page.setViewportSize(size);
      await library.open();
      await expect(phoneButton(page)).toBeVisible();
      await expectPageFits(page, "the list in a low window");

      const shotOf = (name: string) =>
        `16-${name}-${size.width}x${size.height}.png`;

      const expectUsable = async (dialog: Locator, button: string) => {
        const main = dialog.getByRole("button", { name: button, exact: true });

        await expect(dialog).toBeVisible();
        await expectReachable(main, `${button} at ${size.width}`);
        await saveShot(page, shotOf(button.toLowerCase().replace(" ", "-")));
        await expectReachable(
          dialog.getByRole("heading"),
          `the title above ${button} at ${size.width}`,
        );
        await dialog.getByRole("button", { name: "Cancel" }).click();
        await expect(dialog).toHaveCount(0);
      };

      await phoneButton(page).click();
      await phoneSheet(page)
        .getByRole("button", { name: "New folder" })
        .click();
      await expectUsable(
        page.getByRole("dialog", { name: "New folder" }),
        "Create folder",
      );

      for (const { entry, name, role, button } of [
        {
          entry: "Rename",
          name: "Rename folder",
          role: "dialog",
          button: "Save name",
        },
        {
          entry: "Move folder",
          name: `Move “${folder.name}”`,
          role: "dialog",
          button: "Move folder",
        },
        {
          entry: "Remove folder",
          name: `Remove “${folder.name}”?`,
          role: "alertdialog",
          button: "Remove folder",
        },
      ] as const) {
        await phoneButton(page).click();
        await actionsFor(phoneSheet(page), folder.name).click();
        await page.getByRole("menuitem", { name: entry, exact: true }).click();
        await expectUsable(page.getByRole(role, { name }), button);
      }

      await page.getByRole("button", { name: `Actions for ${title}` }).click();
      await page.getByRole("menuitem", { name: "Move to folder" }).click();

      const picker = page.getByRole("dialog", { name: "Move to folder" });

      await expectReachable(
        picker.locator("label").filter({ hasText: folder.name }),
        `a folder in the picker at ${size.width}`,
      );
      await expectUsable(picker, "Move");
    });
  }
});
