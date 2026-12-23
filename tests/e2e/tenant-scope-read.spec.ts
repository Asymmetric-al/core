import { expect, test } from "@playwright/test";

import { documentScope as namedScope } from "./helpers/n2-on";
import { documentScope, TENANTS } from "./helpers/tenant-address";

function marker(prefix: string, assignment: string) {
  return `<span hidden data-tenant-scope="${prefix}" data-tenant-assignment="${assignment}"></span>`;
}

for (const { name, read, prefix } of [
  { name: "tenant address", read: documentScope, prefix: `/${TENANTS.second}` },
  { name: "tenant domain", read: namedScope, prefix: "" },
]) {
  test(`${name} reads the surviving streamed marker and its assignment together`, async ({
    page,
  }) => {
    await page.setContent(
      `${marker(`/${TENANTS.demo}`, "old")}<div hidden>${marker(prefix, "new")}</div>`,
    );
    await page.evaluate(() => {
      setTimeout(() => document.querySelector("body > span")?.remove(), 200);
    });

    expect(await read(page)).toEqual({ prefix, assignment: "new" });
  });

  test(`${name} refuses persistent duplicates even when both scopes agree`, async ({
    page,
  }) => {
    const same = marker(prefix, "same");
    await page.setContent(`${same}<div hidden>${same}</div>`);

    await expect(read(page, 2000)).rejects.toThrow(/data-tenant-scope.*2/s);
  });
}

test("a single marker for another tenant fails with both prefixes", async ({
  page,
}) => {
  await page.route("**/*", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: marker(`/${TENANTS.demo}`, "wrong"),
    }),
  );
  await page.goto(`http://localhost/${TENANTS.second}/settings`);

  await expect(documentScope(page)).rejects.toThrow(
    new RegExp(`${TENANTS.second}.*${TENANTS.demo}`, "s"),
  );
});

test("a marker without an assignment cannot establish a signed-in scope", async ({
  page,
}) => {
  await page.setContent(
    `<span hidden data-tenant-scope="/${TENANTS.demo}"></span>`,
  );
  await expect(documentScope(page)).rejects.toThrow(/data-tenant-assignment/);
});
