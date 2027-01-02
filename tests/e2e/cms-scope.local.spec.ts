import { randomUUID } from "node:crypto";

import { expect, test } from "@playwright/test";

import {
  chooseStudio,
  expectNoCarryOver,
  expectOnlyScope,
  expectPreviewClosed,
  expectReceipt,
  expectSameAbsence,
  expectStalePublish,
  expectStaleTabRefused,
  expectVisitorSees,
  expectWrongWebsite,
  openEditor,
  openWebsite,
  publishFromEditor,
  publishInitial,
  revokeForSave,
  saveTitle,
  scopeSites,
  signInToStudio,
  siteHeads,
  storedState,
  writeHeaders,
} from "./helpers/cms-scope";
import { storedNavigation } from "./helpers/web-studio-records";
import { chooseNamedOrganization, webStudioScope } from "./helpers/web-studio";
import {
  clipboardOf,
  openLayoutClipboard,
} from "./helpers/web-studio-clipboard";
import { adminBaseURL } from "./base-urls";

test.use({ trace: "off", serviceWorkers: "block" });

test(
  "staff edit, publish, switch organizations and lose access",
  {
    tag: "@cms-local",
    annotation: [
      {
        type: "gap",
        description:
          "#1356 — name and menu around the page are not compared for visitors yet.",
      },
      {
        type: "gap",
        description:
          "#1349 and #1351 — reconciliation after a lost save or publish response.",
      },
    ],
  },
  async ({ page, browser }) => {
    test.setTimeout(600_000);
    const { A1, A2, B1 } = scopeSites();
    const staffB = await browser.newPage();
    const donor = await browser.newPage();
    const dualContext = await browser.newContext();
    const dual = await dualContext.newPage();
    const change = `${A1.marker} ${randomUUID()}`;

    try {
      await test.step("Staff establish three different public pages at the same path", async () => {
        await signInToStudio(page, "staffA");
        await expectOnlyScope(page, A1, [A1, A2]);
        await publishInitial(page, A1);
        await openWebsite(page, A2);
        await expectOnlyScope(page, A2, [A1, A2]);
        await publishInitial(page, A2);
        await expectWrongWebsite(page, A2, A1);
        await openWebsite(page, A1);
        await expectWrongWebsite(page, A2, A1);
        await signInToStudio(staffB, "staffB");
        await expectOnlyScope(staffB, B1, [B1]);
        await publishInitial(staffB, B1);
      });

      const oldA1 = await expectVisitorSees(A1, A1.marker);
      const oldA2 = await expectVisitorSees(A2, A2.marker);
      const oldB1 = await expectVisitorSees(B1, B1.marker);

      await test.step("A saved edit appears in private preview while all visitors still see the original pages", async () => {
        await openEditor(page, A1);
        await saveTitle(page, A1, change);
        expectReceipt(A1, change);

        const tab = await page.context().newPage();

        const preview = await tab.goto(
          `${adminBaseURL}/web-studio/preview/pages/${A1.pageId}`,
        );

        expect(preview?.status()).toBe(200);
        expect(preview?.headers()["cache-control"]).toContain("no-store");
        await expect(
          tab.getByText(change, { exact: true }).first(),
        ).toBeVisible();
        await tab.close();
        expect(await expectVisitorSees(A1, A1.marker, [change])).toBe(oldA1);
        expect(await expectVisitorSees(A2, A2.marker, [change])).toBe(oldA2);
        expect(await expectVisitorSees(B1, B1.marker, [change])).toBe(oldB1);
      });

      await test.step("Publishing A1 moves only its own live head", async () => {
        const headsA1Before = siteHeads(A1);
        const headsA2Before = siteHeads(A2);
        const headsB1Before = siteHeads(B1);
        await publishFromEditor(page, A1, change);
        expect(siteHeads(A1)).not.toEqual(headsA1Before);
        expect(siteHeads(A2)).toEqual(headsA2Before);
        expect(siteHeads(B1)).toEqual(headsB1Before);
        await expectVisitorSees(A1, change);
        expect(await expectVisitorSees(A2, A2.marker, [change])).toBe(oldA2);
        expect(await expectVisitorSees(B1, B1.marker, [change])).toBe(oldB1);
      });

      const lastGood = await expectVisitorSees(A1, change);
      const stale = `${A1.marker} stale ${randomUUID()}`;
      const newer = `${A1.marker} newer ${randomUUID()}`;

      await test.step("A later save makes the open publish dialog stale and the last release stays live", async () => {
        await saveTitle(page, A1, stale);
        const opened = expectReceipt(A1, stale);
        await expectStalePublish(page, A1, opened, newer);
        expect(await expectVisitorSees(A1, change, [stale, newer])).toBe(
          lastGood,
        );
        expect(
          await expectVisitorSees(A2, A2.marker, [change, stale, newer]),
        ).toBe(oldA2);
        expect(
          await expectVisitorSees(B1, B1.marker, [change, stale, newer]),
        ).toBe(oldB1);
      });

      await test.step("B staff and a signed-in donor cannot distinguish A from an absent document", async () => {
        await signInToStudio(donor, "donor");
        await expectSameAbsence(page, staffB, A1, newer, { ownSite: B1 });
        await expectPreviewClosed(page, staffB, A1, newer);
        await expectSameAbsence(page, donor, A1, newer, { donor: true });
        await openWebsite(page, A2);
        await expectSameAbsence(page, staffB, A2, A2.marker, { ownSite: B1 });
        await expectSameAbsence(page, donor, A2, A2.marker, { donor: true });
        await openWebsite(page, A1);
      });

      const dualEdit = `${A1.marker} private ${randomUUID()}`;

      await test.step("The same editor switches to B without carrying A's work across", async () => {
        await page.goto(`${adminBaseURL}/web-studio`);
        await signInToStudio(dual, "both");
        await expectOnlyScope(dual, A1, [A1, A2]);
        await openEditor(dual, A1);
        await saveTitle(dual, A1, dualEdit);
        expectReceipt(A1, dualEdit);
        const oldHeaders = await writeHeaders(dual, adminBaseURL);
        const before = storedState(B1);
        await chooseStudio(dual, "GiveHope Demo Organization");
        await expectOnlyScope(dual, B1, [B1]);
        await expectStaleTabRefused(dual, B1, oldHeaders, dualEdit);
        await expectSameAbsence(page, dual, A1, dualEdit, { ownSite: B1 });
        await expectNoCarryOver(dual, A1, dualEdit);
        expect(storedState(B1)).toEqual(before);
        expect(await expectVisitorSees(B1, B1.marker, [dualEdit])).toBe(oldB1);
      });

      await test.step("Revocation between open and save refuses the write and restoring access allows a fresh save", async () => {
        await openEditor(dual, B1);
        const recovered = await dualContext.newPage();

        try {
          await revokeForSave(dual, B1);
          await openEditor(recovered, B1);
          const restored = `${B1.marker} restored ${randomUUID()}`;
          await saveTitle(recovered, B1, restored);
          expectReceipt(B1, restored);
          expect(
            await expectVisitorSees(B1, B1.marker, [restored, dualEdit]),
          ).toBe(oldB1);
          expect(
            await expectVisitorSees(A1, change, [dualEdit, restored]),
          ).toBe(lastGood);
        } finally {
          await recovered.close();
        }
      });
    } finally {
      await dualContext.close();
      await donor.close();
      await staffB.close();
    }
  },
);

test(
  "a signed-in editor can stay with unsaved words, a copied block and a selected page, or leave them behind on a website switch",
  { tag: "@cms-local" },
  async ({ page }) => {
    const { A1, A2 } = scopeSites();
    await signInToStudio(page, "staffA");
    const original = await webStudioScope(page);
    expect(original.website).toBe(A1.siteId);

    const address = (id: string) =>
      `${adminBaseURL}/web-studio/collections/navigation/${id}`;

    const first = await storedNavigation(A1.menuId);
    const second = await storedNavigation(A2.menuId);
    const words = `Field letters ${randomUUID()}`;
    const other = await page.context().newPage();
    const pages = `${adminBaseURL}/web-studio/collections/pages`;

    const selectionOf = ({ pageId }: { pageId: string }) =>
      other
        .getByRole("row")
        .filter({ has: other.locator(`a[href$="/pages/${pageId}"]`) })
        .getByRole("checkbox", { name: /^Select / });

    await other.goto(`${pages}/${A1.pageId}`);
    await openLayoutClipboard(other);
    await other.getByRole("menuitem", { name: "Copy Field" }).click();
    await expect.poll(() => clipboardOf(page)).toContain(A1.marker);
    await other.goto(pages);
    await selectionOf(A1).check();
    await page.goto(address(A1.menuId));
    const label = page.getByRole("textbox", { name: /^Label/ }).first();
    await expect(label).toHaveValue(first.label);
    await label.fill(words);

    const requestSwitch = async () => {
      await page.getByRole("button", { name: /account menu/ }).click();
      await page.getByRole("menuitem", { name: "Switch website" }).click();

      return page.getByRole("dialog").filter({
        has: page.getByRole("heading", { name: "Leave without saving" }),
      });
    };

    const stay = await requestSwitch();
    await stay.getByRole("button", { name: "Stay on this page" }).click();
    await expect(stay).toBeHidden();
    await expect(label).toHaveValue(words);
    await expect(selectionOf(A1)).toBeChecked();
    expect(await clipboardOf(page)).toContain(A1.marker);
    expect(await webStudioScope(page)).toEqual(original);
    const leave = await requestSwitch();
    await leave.getByRole("button", { name: "Leave anyway" }).click();
    await expect(
      page.getByRole("heading", { name: "Choose a website" }),
    ).toBeVisible();
    await chooseNamedOrganization(page, /Site 2|scope-partners\.localhost/);
    expect(await webStudioScope(page)).toEqual({
      ...original,
      website: A2.siteId,
    });
    await expectNoCarryOver(page, A1, words, "website");
    expect(await clipboardOf(page)).toBeNull();
    await page.goto(address(A2.menuId));
    await expect(label).toHaveValue(second.label);
    expect(await page.content()).not.toContain(words);
    await other.goto(`${pages}/${A2.pageId}`);
    await openLayoutClipboard(other);
    await expect(
      other.getByRole("menuitem", { name: "Paste Field" }),
    ).toBeDisabled();
    await other.goto(pages);
    await expect(selectionOf(A2)).not.toBeChecked();
    await expect(selectionOf(A1)).toHaveCount(0);
    expect(await storedNavigation(A1.menuId)).toEqual(first);
    expect(await storedNavigation(A2.menuId)).toEqual(second);
    await openWebsite(page, A1);
    await page.goto(address(A1.menuId));
    await expect(label).toHaveValue(first.label);
    await other.goto(pages);
    await expect(selectionOf(A1)).not.toBeChecked();
    expect(await clipboardOf(page)).toBeNull();
    await other.close();
  },
);
