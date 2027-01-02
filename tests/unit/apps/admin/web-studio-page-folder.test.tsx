// @vitest-environment jsdom

import { fireEvent, screen, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { createLibraryServer } from "./web-studio-library-server";
import {
  DOC,
  SITE,
  closeStudio,
  connectStudio,
  openStudioEditor,
  pass,
} from "./web-studio-payload-editor";

const CAMPAIGN = "aaaaaaaa-aaaa-4aaa-8aaa-000000000001";
const SPRING = "aaaaaaaa-aaaa-4aaa-8aaa-000000000002";

afterEach(closeStudio);

async function openPage(family: string) {
  const library = createLibraryServer({
    sites: [{ id: SITE, label: "Main" }],
    folders: [
      { id: CAMPAIGN, name: "Campaign", parentId: null },
      { id: SPRING, name: "Spring", parentId: CAMPAIGN },
    ],
    pages: [
      {
        id: DOC,
        title: "The title",
        slug: "about",
        family,
        site: SITE,
        folder: CAMPAIGN,
      },
    ],
  });

  const network = connectStudio();

  window.fetch = async (input, init) => {
    const address = new URL(
      input instanceof Request ? input.url : input,
      window.location.href,
    );

    return address.pathname.endsWith("/web-studio/folders")
      ? await library.respond(address, init)
      : await network.fetch(input, init);
  };

  await openStudioEditor({ pageData: { values: { family } } });

  return library;
}

const folderEntries = () => screen.queryAllByRole("region", { name: "Folder" });

const inSideColumn = () =>
  within(
    within(screen.getByRole("complementary", { name: "Inspector" })).getByRole(
      "region",
      { name: "Folder" },
    ),
  );

test("shows the folder of a page in the side column and moves the page from there", async () => {
  const library = await openPage("standard");

  expect(inSideColumn().getByText("Campaign")).toBeTruthy();

  const spoken = inSideColumn().getByRole("status").firstElementChild;
  expect(spoken?.getAttribute("aria-live")).toBe("polite");

  const move = inSideColumn().getByRole("button", { name: "Move to folder" });
  move.focus();
  fireEvent.click(move);
  await pass(50);
  expect(
    within(screen.getByRole("dialog")).queryByText(/^Web address:/),
  ).toBeNull();
  fireEvent.click(screen.getByRole("radio", { name: "Spring" }));
  fireEvent.click(screen.getByRole("button", { name: "Move" }));
  await pass(500);

  expect(library.pages[0]?.folder).toBe(SPRING);
  expect(inSideColumn().getByText("Moved to “Spring”.")).toBe(spoken);
  expect(document.activeElement).toBe(move);
  expect(
    folderEntries().map((entry) =>
      entry.textContent.includes("Campaign / Spring"),
    ),
  ).toEqual([true, true]);
});

test("shows no folder for a page that can't be in one", async () => {
  const library = await openPage("missionary");

  expect(folderEntries()).toEqual([]);
  expect(library.requests).toEqual([]);
});
