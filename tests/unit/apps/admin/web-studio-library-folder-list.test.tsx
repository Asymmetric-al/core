// @vitest-environment jsdom

import {
  cleanup,
  configure,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  CAMPAIGN,
  HOME,
  SPRING,
  YOUTH,
  campaignLibrary,
  chooseFromMenu,
  folderButton,
  folderColumn,
  folderId,
  idOf,
  openLibrary,
  pageRow,
  press,
  resultLine,
  rowOf,
  shownFolders,
  sites,
  stubBrowser,
} from "./web-studio-library-list";
import { createLibraryServer } from "./web-studio-library-server";

configure({ asyncUtilTimeout: 10_000 });

const campaign = { id: CAMPAIGN, name: "Campaign", parentId: null };

const CHOICE_KEY = "web-studio.pages.folderColumn";
const NO_MATCH = "where[or][0][and][0][title][equals]=none";

beforeEach(() => {
  stubBrowser();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("where a page lies", () => {
  it("clears every tick when Back returns from All content to a folder", async () => {
    const { address, back } = openLibrary(campaignLibrary(), {
      address: `?folder=${CAMPAIGN}`,
    });

    await waitFor(() => folderButton("Campaign"));
    const folderAddress = address();
    fireEvent.click(folderButton("All content"));
    await screen.findByRole("checkbox", { name: "Select Loose page" });

    for (const title of ["Appeal letter", "Loose page"]) {
      fireEvent.click(
        screen.getByRole("checkbox", { name: `Select ${title}` }),
      );
    }

    expect(
      screen.getByRole("group", { name: "2 pages selected" }),
    ).toBeTruthy();
    back();
    expect(address()).toBe(folderAddress);
    expect(
      screen.getByRole("checkbox", {
        name: "Select Appeal letter",
        checked: false,
      }),
    ).toBeTruthy();
    expect(screen.queryByRole("group", { name: /pages? selected/ })).toBeNull();
  });

  it.each([
    ["a folder", CAMPAIGN, ""],
    ["Unfiled", null, ""],
    ["a grouped folder", CAMPAIGN, "&groupBy=family"],
  ] as const)(
    "deletes only the ticks left in %s after a row move",
    async (_, folder, group) => {
      const server = createLibraryServer({
        sites,
        folders: [campaign, { id: SPRING, name: "Letters", parentId: null }],
        pages: [
          pageRow(1, "First", folder),
          pageRow(2, "Second", folder),
          pageRow(3, "Third", folder, { family: "article" }),
          pageRow(4, "Fourth", folder),
        ],
      });

      const { holdNavigation } = openLibrary(server, {
        address: `?folder=${folder ?? "unfiled"}${group}`,
      });

      await screen.findByRole("button", { name: "Actions for First" });

      for (const title of ["First", "Second", "Third"]) {
        fireEvent.click(
          screen.getByRole("checkbox", { name: `Select ${title}` }),
        );
      }

      await chooseFromMenu("Actions for First", "Move to folder");
      fireEvent.click(await screen.findByRole("radio", { name: "Letters" }));
      const arrive = holdNavigation();
      press("Move");
      await waitFor(() =>
        expect(resultLine().textContent).toBe("Moved 1 item to “Letters”."),
      );
      expect(screen.getByRole("link", { name: "First" })).toBeTruthy();
      expect(
        screen.queryByRole("group", { name: "2 pages selected" }),
      ).toBeTruthy();
      arrive();
      await waitFor(() =>
        expect(screen.queryByRole("link", { name: "First" })).toBeNull(),
      );
      expect(
        screen.getAllByRole("checkbox", {
          name: /^Select (Second|Third|Fourth)$/,
          checked: true,
        }),
      ).toHaveLength(2);
      expect
        .soft(screen.queryByRole("group", { name: "2 pages selected" }))
        .toBeTruthy();

      press("Delete");
      fireEvent.click(await screen.findByRole("button", { name: "Confirm" }));
      await waitFor(() => {
        const ids = vi.mocked(fetch).mock.calls.flatMap(([url, init]) => {
          if (init?.method?.toLowerCase() !== "delete") {
            return [];
          }

          const { searchParams } = new URL(
            url instanceof Request ? url.url : url,
            "http://localhost",
          );

          return [...searchParams].flatMap(([key, value]) =>
            key.includes("[id][in]") ? [value] : [],
          );
        });

        expect(ids.sort()).toEqual([idOf(2), idOf(3)]);
      });
    },
  );

  it("keeps a moved page ticked in All content before and after the list arrives", async () => {
    const { holdNavigation } = openLibrary(campaignLibrary());
    const choice = { name: "Select Loose page" };
    fireEvent.click(await screen.findByRole("checkbox", choice));
    await chooseFromMenu("Actions for Loose page", "Move to folder");
    fireEvent.click(await screen.findByRole("radio", { name: "Campaign" }));
    const arrive = holdNavigation();
    press("Move");
    await waitFor(() =>
      expect(resultLine().textContent).toBe("Moved 1 item to “Campaign”."),
    );
    expect(
      screen.getByRole("checkbox", { ...choice, checked: true }),
    ).toBeTruthy();
    arrive();
    await waitFor(() =>
      expect(rowOf("Loose page").getByText("Campaign")).toBeTruthy(),
    );
    expect(
      screen.getByRole("checkbox", { ...choice, checked: true }),
    ).toBeTruthy();
  });

  it("is named for every page of a grouped list, with its move action", async () => {
    const server = createLibraryServer({
      sites,
      folders: [campaign],
      pages: [
        pageRow(1, "Appeal letter", CAMPAIGN),
        pageRow(2, "Loose page"),
        pageRow(3, "News story", CAMPAIGN, { family: "article" }),
      ],
    });

    openLibrary(server, { address: "?groupBy=family" });

    await waitFor(() =>
      expect(rowOf("Appeal letter").getByText("Campaign")).toBeTruthy(),
    );
    expect(rowOf("News story").getByText("Campaign")).toBeTruthy();
    expect(rowOf("Loose page").getByText("Unfiled")).toBeTruthy();
    await chooseFromMenu("Actions for Appeal letter", "Move to folder");
    await expect(
      screen.findByRole("radio", { name: /Campaign/, checked: true }),
    ).resolves.toBeTruthy();
  });

  it("does not depend on the column Kind", async () => {
    openLibrary(campaignLibrary(), { hiddenColumns: ["family"] });

    await waitFor(() =>
      expect(rowOf("Appeal letter").getByText("Campaign")).toBeTruthy(),
    );
    expect(
      rowOf("Loose page").getByRole("button", {
        name: "Actions for Loose page",
      }),
    ).toBeTruthy();
  });

  it("stays open for pages that the server does not name, and they get no move action", async () => {
    openLibrary(
      createLibraryServer({
        sites: [...sites, { id: YOUTH, label: "Youth" }],
        folders: [campaign],
        pages: [
          pageRow(1, "Appeal letter", CAMPAIGN),
          pageRow(2, "Youth camp", null, { site: YOUTH }),
          pageRow(3, "Worker page", null, { family: "missionary" }),
        ],
      }),
    );

    await waitFor(() =>
      expect(rowOf("Appeal letter").getByText("Campaign")).toBeTruthy(),
    );

    for (const title of ["Youth camp", "Worker page"]) {
      expect(rowOf(title).queryByText("Unfiled")).toBeNull();
      expect(rowOf(title).queryByRole("button")).toBeNull();
    }
  });

  it("is not guessed while the answer is on its way, nor after it failed", async () => {
    const server = campaignLibrary();
    const gate = Promise.withResolvers<null>();

    server.control.intercept = async () => {
      await gate.promise;

      return Response.json({}, { status: 503 });
    };

    openLibrary(server);

    await screen.findByRole("link", { name: "Loose page" });
    expect(rowOf("Loose page").queryByText("Unfiled")).toBeNull();
    expect(rowOf("Loose page").queryByRole("button")).toBeNull();

    gate.resolve(null);
    await screen.findAllByText("Folders are unavailable right now.");
    expect(rowOf("Loose page").queryByText("Unfiled")).toBeNull();
    expect(rowOf("Loose page").queryByRole("button")).toBeNull();
  });

  it("is asked for at most 100 pages at a time and known for all of them", async () => {
    const server = createLibraryServer({
      sites,
      folders: [campaign],
      pages: Array.from({ length: 130 }, (_, index) =>
        pageRow(index + 1, `Letter ${index + 1}`, CAMPAIGN),
      ),
    });

    openLibrary(server, { address: "?limit=150" });

    await waitFor(() =>
      expect(rowOf("Letter 130").getByText("Campaign")).toBeTruthy(),
    );
    expect(server.requests.every(({ pageIds }) => pageIds.length <= 100)).toBe(
      true,
    );
  });
});

describe("the folder column", () => {
  it("is an ordinary nested list, and its buttons say whether a folder is open", async () => {
    openLibrary(campaignLibrary());
    await waitFor(() => folderButton("Campaign"));

    const navigation = within(
      folderColumn().getByRole("navigation", { name: "Content folders" }),
    );

    const toggle = navigation.getByRole("button", { name: "Expand Campaign" });

    expect(navigation.queryByRole("tree")).toBeNull();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(folderButton("Collapse Campaign")).toBe(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");

    const entry = toggle.closest("li");

    assert.isNotNull(entry);

    const below = within(within(entry).getByRole("list"));

    expect(below.getByRole("button", { name: "Spring" })).toBeTruthy();
  });

  it("shows a new folder in every view, also in the picker", async () => {
    openLibrary(campaignLibrary());

    await waitFor(() => folderButton("Campaign"));
    const spoken = resultLine().firstElementChild;

    expect(spoken?.getAttribute("aria-live")).toBe("polite");
    fireEvent.click(folderButton("Campaign"));
    await chooseFromMenu("Folder actions for Campaign", "New subfolder");
    fireEvent.change(await screen.findByLabelText("Name"), {
      target: { value: "Autumn" },
    });
    press("Create folder");
    await waitFor(() =>
      expect(resultLine().textContent).toBe("Created folder “Autumn”."),
    );
    expect(screen.getByText("Created folder “Autumn”.")).toBe(spoken);
    expect(folderButton("Autumn")).toBeTruthy();

    fireEvent.click(folderButton("All content"));
    await waitFor(() =>
      expect(rowOf("Appeal letter").getByText("Campaign")).toBeTruthy(),
    );
    expect(folderButton("Autumn")).toBeTruthy();
    await chooseFromMenu("Actions for Loose page", "Move to folder");
    await expect(
      screen.findByRole("radio", { name: /Autumn/ }),
    ).resolves.toBeTruthy();
  });

  it("marks the page's own entry as old after a change", async () => {
    const { client } = openLibrary(campaignLibrary());
    const entry = ["web-studio", "page-folder", "/api", HOME, "page"];

    client.setQueryData(entry, null);
    await chooseFromMenu("Actions for Loose page", "Move to folder");
    fireEvent.click(await screen.findByRole("radio", { name: /Campaign$/ }));
    press("Move");
    await waitFor(() =>
      expect(resultLine().textContent).toBe("Moved 1 item to “Campaign”."),
    );
    expect(client.getQueryState(entry)?.isInvalidated).toBe(true);
  });

  it("keeps its folders, the pressed button and the name of the open folder while the next answer loads", async () => {
    const server = campaignLibrary();
    openLibrary(server);
    await waitFor(() => folderButton("Campaign"));

    const gate = Promise.withResolvers<null>();

    server.control.intercept = async (_request, answer) => {
      await gate.promise;

      return answer();
    };

    server.folders.push({
      id: folderId(9),
      name: "From a colleague",
      parentId: null,
      revision: 1,
      site: HOME,
    });

    const pressed = folderButton("Campaign");
    pressed.focus();
    fireEvent.click(pressed);

    expect(folderButton("Campaign")).toBe(pressed);
    expect(document.activeElement).toBe(pressed);
    expect(
      screen.getByRole("button", { name: "Folder: Campaign" }),
    ).toBeTruthy();
    gate.resolve(null);
    await waitFor(() => folderButton("From a colleague"));
    expect(folderButton("Campaign")).toBe(pressed);
    expect(document.activeElement).toBe(pressed);
  });

  it("does not say that a folder is gone before a fresh answer says so", async () => {
    const server = campaignLibrary();
    const { address, go } = openLibrary(server);
    await waitFor(() => folderButton("Campaign"));

    server.folders.push({
      id: folderId(9),
      name: "From a colleague",
      parentId: null,
      revision: 1,
      site: HOME,
    });

    const gate = Promise.withResolvers<null>();

    server.control.intercept = async (_request, answer) => {
      await gate.promise;

      return answer();
    };

    go(`?folder=${folderId(9)}`);
    expect(address()).toContain(`folder=${folderId(9)}`);
    expect(resultLine().textContent).toBe("");
    gate.resolve(null);
    await waitFor(() => folderButton("From a colleague"));
    expect(address()).toContain(`folder=${folderId(9)}`);
    expect(resultLine().textContent).toBe("");
  });

  it("starts closed while the website has no folder, and one button opens and closes it", async () => {
    openLibrary(createLibraryServer({ sites, pages: [pageRow(1, "Home")] }));

    const toggle = await screen.findByRole("button", { name: "Folders" });

    await waitFor(() =>
      expect(screen.queryByText("Loading folders")).toBeNull(),
    );
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("complementary", { name: "Folders" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Actions for Home" }),
    ).toBeNull();

    toggle.focus();
    fireEvent.click(toggle);
    expect(folderColumn().getByText(/^No folders yet\./)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Folders" })).toBe(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(toggle);
    fireEvent.click(toggle);
    expect(screen.queryByRole("complementary", { name: "Folders" })).toBeNull();
    expect(document.activeElement).toBe(toggle);
  });

  it("stays closed without folders, also after a link to a folder that is gone", async () => {
    openLibrary(createLibraryServer({ sites, pages: [pageRow(1, "Home")] }), {
      address: `?folder=${SPRING}`,
    });

    await waitFor(() =>
      expect(resultLine().textContent).toBe(
        "That folder is no longer available. Showing all content.",
      ),
    );
    expect(screen.queryByRole("complementary", { name: "Folders" })).toBeNull();
  });

  it("opens by itself where there are folders and remembers when somebody closes it", async () => {
    const server = campaignLibrary();
    const { preferences } = openLibrary(server);

    await waitFor(() => folderButton("Campaign"));
    press("Folders");
    await waitFor(() =>
      expect(preferences.get(CHOICE_KEY)).toEqual({ open: false }),
    );
    cleanup();

    openLibrary(server, { preferences });
    await waitFor(() =>
      expect(rowOf("Appeal letter").getByText("Campaign")).toBeTruthy(),
    );
    expect(screen.queryByRole("complementary", { name: "Folders" })).toBeNull();
    press("Folders");
    expect(folderButton("Campaign")).toBeTruthy();
    await waitFor(() =>
      expect(preferences.get(CHOICE_KEY)).toEqual({ open: true }),
    );
  });

  it("opens the parents of the open folder once, and Collapse closes them", async () => {
    openLibrary(campaignLibrary(), { address: `?folder=${SPRING}` });

    await waitFor(() => folderButton("Spring"));
    fireEvent.click(folderButton("Collapse Campaign"));
    expect(shownFolders()).toEqual(["Campaign"]);
    fireEvent.click(folderButton("Expand Campaign"));
    expect(shownFolders()).toEqual(["Campaign", "Spring"]);
  });

  it("brings the open folder into view on arrival and after a change, not while somebody filters", async () => {
    const shown: (string | null)[] = [];

    vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(
      function show(this: Element) {
        shown.push(this.textContent);
      },
    );
    openLibrary(campaignLibrary(), { address: `?folder=${SPRING}` });
    await waitFor(() => folderButton("Spring"));
    expect(shown).toEqual(["Spring"]);

    const filter = folderColumn().getByRole("searchbox", {
      name: "Filter folders",
    });

    fireEvent.change(filter, { target: { value: "nothing" } });
    expect(folderColumn().getByText("No matching folders.")).toBeTruthy();
    fireEvent.change(filter, { target: { value: "" } });
    expect(folderButton("Spring")).toBeTruthy();
    expect(shown).toEqual(["Spring"]);

    fireEvent.click(folderButton("Campaign"));
    await waitFor(() => expect(shown).toEqual(["Spring", "Campaign"]));
  });

  it("closes a folder also while the folders are filtered", async () => {
    openLibrary(campaignLibrary());

    await waitFor(() => folderButton("Campaign"));
    fireEvent.change(
      folderColumn().getByRole("searchbox", { name: "Filter folders" }),
      { target: { value: "spring" } },
    );
    expect(shownFolders()).toEqual(["Campaign", "Spring"]);
    fireEvent.click(folderButton("Collapse Campaign"));
    expect(shownFolders()).toEqual(["Campaign"]);
  });

  it("shows a new subfolder under a parent that was closed", async () => {
    openLibrary(campaignLibrary());

    await chooseFromMenu("Folder actions for Campaign", "New subfolder");
    fireEvent.change(await screen.findByLabelText("Name"), {
      target: { value: "Autumn" },
    });
    press("Create folder");
    await waitFor(() =>
      expect(shownFolders()).toEqual(["Campaign", "Autumn", "Spring"]),
    );
  });

  it("isolates each name of a path, so names in two scripts keep their order", async () => {
    openLibrary(
      createLibraryServer({
        sites,
        folders: [
          { id: CAMPAIGN, name: "حملة", parentId: null },
          { id: SPRING, name: "Spring", parentId: CAMPAIGN },
          { id: folderId(3), name: "Spring", parentId: null },
        ],
        pages: [pageRow(1, "Appeal letter", SPRING)],
      }),
    );

    await waitFor(() =>
      expect(rowOf("Appeal letter").getByText("حملة").tagName).toBe("BDI"),
    );
    expect(rowOf("Appeal letter").getByText("Spring").tagName).toBe("BDI");
  });
});

describe("the phone's sheet", () => {
  it("closes when somebody opens a folder, and its button names the folder", async () => {
    stubBrowser({ phone: true });

    const { address } = openLibrary(campaignLibrary());

    const button = await screen.findByRole("button", {
      name: "Folder: All content",
    });

    fireEvent.click(button);

    const sheet = within(
      await screen.findByRole("dialog", { name: "Folders" }),
    );

    fireEvent.click(sheet.getByRole("button", { name: "Campaign" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Folders" })).toBeNull(),
    );
    expect(address()).toContain(`folder=${CAMPAIGN}`);
    expect(screen.getByRole("button", { name: "Folder: Campaign" })).toBe(
      button,
    );
    await waitFor(() => expect(document.activeElement).toBe(button));
    expect(screen.getByRole("link", { name: "Appeal letter" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Loose page" })).toBeNull();
  });
});

describe("the folder column's own words", () => {
  it("lets people try again when the folders can't be read", async () => {
    const server = campaignLibrary();

    server.control.intercept = () =>
      Response.json({ message: "Unavailable" }, { status: 503 });
    openLibrary(server);
    await screen.findByText("Folders are unavailable right now.");
    server.control.intercept = null;
    press("Retry");
    await waitFor(() => folderButton("Campaign"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says that the session has ended and does not speak of permission", async () => {
    const server = campaignLibrary();

    server.control.intercept = () =>
      Response.json({ error: "Unauthorized" }, { status: 401 });
    openLibrary(server);
    await screen.findByText(
      "Your session has ended. Sign in again to continue.",
    );
    expect(screen.queryByText(/permission/)).toBeNull();
  });

  it("names only the open folder itself on the phone's button", async () => {
    openLibrary(campaignLibrary(), { address: `?folder=${SPRING}` });

    await expect(
      screen.findByRole("button", { name: "Folder: Spring" }),
    ).resolves.toBeTruthy();
  });

  it("offers a choice of website only where there are several", async () => {
    openLibrary(campaignLibrary());
    await waitFor(() => folderButton("Campaign"));
    expect(screen.queryByRole("combobox", { name: "Website" })).toBeNull();
    cleanup();
    openLibrary(
      createLibraryServer({
        sites: [...sites, { id: YOUTH, label: "Youth" }],
        folders: [campaign],
        pages: [],
      }),
    );
    await waitFor(() => folderButton("Campaign"));
    expect(screen.getByRole("combobox", { name: "Website" })).toBeTruthy();
  });
});

describe("the list beside the folder column", () => {
  const isFolderColumnOpen = () =>
    document.querySelector("[data-folder-rail]") !== null;

  const measured = (list: number, besideFolders = list) => {
    const rect = () =>
      new DOMRect(0, 0, isFolderColumnOpen() ? besideFolders : list, 600);

    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
      rect,
    );
  };

  const headings = () =>
    screen
      .queryAllByRole("columnheader")
      .map((heading) => heading.textContent?.trim());

  it("shows the column Folder where the table has room for it", async () => {
    measured(1000);
    openLibrary(campaignLibrary());

    await waitFor(() => expect(headings()).toContain("Folder"));
  });

  it("stays a table without the column Folder where there is less room", async () => {
    measured(744);
    openLibrary(campaignLibrary());

    await screen.findByRole("button", { name: "Actions for Appeal letter" });
    expect(headings()).toEqual([
      "",
      "Title",
      "Status",
      "Slug",
      "Kind",
      "Updated at",
      "Actions",
    ]);
  });

  const lists = [
    { list: "a plain list", address: "" },
    { list: "a grouped list", address: "?groupBy=family" },
  ];

  it.each(lists)(
    "fits the columns of $list at the moment the folder column opens or closes",
    async ({ address }) => {
      measured(1000, 744);
      openLibrary(campaignLibrary(), { address });
      await screen.findByRole("button", { name: "Actions for Appeal letter" });
      await waitFor(() => folderButton("Campaign"));

      expect(headings()).toContain("Title");
      expect(headings()).not.toContain("Folder");
      press("Folders");
      expect(headings()).toContain("Folder");
      press("Folders");
      expect(headings()).toContain("Title");
      expect(headings()).not.toContain("Folder");
    },
  );

  it.each(lists)(
    "shows $list as cards from the moment the folder column leaves no room for a table",
    async ({ address }) => {
      measured(900, 640);
      openLibrary(campaignLibrary(), { address });
      await screen.findByRole("button", { name: "Actions for Appeal letter" });
      await waitFor(() => folderButton("Campaign"));

      expect(headings()).toEqual([]);
      press("Folders");
      expect(headings()).toContain("Title");
      press("Folders");
      expect(headings()).toEqual([]);
    },
  );

  it("offers only the page's own columns in the menu View", async () => {
    openLibrary(campaignLibrary());
    await waitFor(() => folderButton("Campaign"));
    press("View");

    const menu = within(await screen.findByRole("dialog", { name: "Columns" }));

    expect(menu.getByRole("checkbox", { name: "Title" })).toBeTruthy();
    expect(menu.queryByRole("checkbox", { name: "Actions" })).toBeNull();
    expect(menu.queryByRole("checkbox", { name: "Folder" })).toBeNull();
  });

  it("leaves the column Folder out in an open folder", async () => {
    measured(1000);
    openLibrary(campaignLibrary(), { address: `?folder=${CAMPAIGN}` });

    await screen.findByRole("button", { name: "Actions for Appeal letter" });
    expect(headings()).not.toContain("Folder");
  });

  it("names the folder in one line of a card", async () => {
    stubBrowser({ phone: true });
    openLibrary(campaignLibrary());

    const card = async (title: string) => {
      const item = (await screen.findByRole("link", { name: title })).closest(
        "li",
      );

      assert.isNotNull(item);

      return within(item);
    };

    const filed = await card("Appeal letter");
    await waitFor(() => expect(filed.getByText("Campaign")).toBeTruthy());
    expect(filed.getByText("Folder")).toBeTruthy();
    expect((await card("Loose page")).getByText("Unfiled")).toBeTruthy();
  });
});

describe("words about the list", () => {
  it("offer to clear a filter that finds nothing inside a folder", async () => {
    const { address } = openLibrary(campaignLibrary(), {
      address: `?folder=${CAMPAIGN}&${NO_MATCH}`,
    });

    await expect(screen.findByText("No matching pages")).resolves.toBeTruthy();
    press("Clear filters");
    await waitFor(() => expect(address()).not.toContain("where"));
    expect(address()).toContain(`folder=${CAMPAIGN}`);
  });

  it("go away with the last page of a list, which shows its last page that has rows", async () => {
    const server = createLibraryServer({
      sites,
      folders: [campaign],
      pages: Array.from({ length: 12 }, (_, index) =>
        pageRow(index + 1, `Letter ${index + 1}`),
      ),
    });

    const seen: string[] = [];

    const { address } = openLibrary(server, {
      address: "?folder=unfiled&page=2",
    });

    const observer = new MutationObserver(() => {
      seen.push(document.body.textContent);
    });

    observer.observe(document.body, { childList: true, subtree: true });

    await screen.findByRole("button", { name: "Actions for Letter 11" });
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Letter 11" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Letter 12" }));
    press("Move 2 items");
    fireEvent.click(await screen.findByRole("radio", { name: /Campaign/ }));
    press("Move");

    await expect(
      screen.findByRole("link", { name: "Letter 1" }),
    ).resolves.toBeTruthy();
    observer.disconnect();
    expect(address()).toContain("page=1");
    expect(address()).toContain("folder=unfiled");
    expect(resultLine().textContent).toBe("Moved 2 items to “Campaign”.");
    expect(seen.join(" ")).not.toContain("Everything is organized");
  });

  it("leave with the view they belong to", async () => {
    openLibrary(campaignLibrary());

    await chooseFromMenu("Actions for Loose page", "Move to folder");
    fireEvent.click(await screen.findByRole("radio", { name: /Campaign$/ }));
    press("Move");
    await waitFor(() =>
      expect(resultLine().textContent).toBe("Moved 1 item to “Campaign”."),
    );
    fireEvent.click(folderButton("Unfiled"));
    await waitFor(() => expect(resultLine().textContent).toBe(""));
    fireEvent.click(folderButton("All content"));
    await waitFor(() =>
      expect(rowOf("Loose page").getByText("Campaign")).toBeTruthy(),
    );
    expect(resultLine().textContent).toBe("");
  });

  it("say that a website is gone and show the first one", async () => {
    const { address } = openLibrary(campaignLibrary(), {
      address: `?site=${YOUTH}&folder=${CAMPAIGN}`,
    });

    await waitFor(() => expect(address()).not.toContain("site="));
    expect(resultLine().textContent).toBe(
      "That website isn’t available. Showing all content.",
    );
    await waitFor(() => folderButton("Campaign"));
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it.each([
    {
      status: 401,
      sentence: "Your session has ended. Sign in again to continue.",
    },
    {
      status: 403,
      sentence: "You no longer have permission to organize folders.",
    },
  ])("name an answer $status as what it is", async ({ status, sentence }) => {
    const server = campaignLibrary();
    openLibrary(server);
    await waitFor(() => folderButton("Campaign"));
    server.control.intercept = () => Response.json({}, { status });

    await chooseFromMenu("Folder actions for Campaign", "Rename");
    fireEvent.change(await screen.findByLabelText("Name"), {
      target: { value: "Winter" },
    });
    press("Save name");
    expect((await screen.findByRole("alert")).textContent).toContain(sentence);
  });
});

describe("the page structure", () => {
  it("shows the whole website while a folder is open, and the list returns to that folder", async () => {
    const screenOptions = openLibrary(campaignLibrary(), {
      address: `?folder=${CAMPAIGN}`,
      preferences: new Map([[CHOICE_KEY, { open: true }]]),
    });

    await waitFor(() => expect(folderButton("Campaign")).toBeTruthy());
    expect(screen.queryByRole("link", { name: "Loose page" })).toBeNull();

    press("Structure");
    await screen.findByText("Loose page");
    expect(screen.getByText("Appeal letter")).toBeTruthy();
    expect(screen.queryByRole("complementary", { name: "Folders" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Structure", pressed: true }),
    ).toBeTruthy();
    expect(screenOptions.address()).toContain(`folder=${CAMPAIGN}`);

    press("List");
    await waitFor(() =>
      expect(screen.getByRole("link", { name: "Appeal letter" })).toBeTruthy(),
    );
    expect(folderButton("Campaign").getAttribute("aria-current")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Loose page" })).toBeNull();
    expect(
      screen.getByRole("link", { name: "New article" }).getAttribute("href"),
    ).toContain(`folder=${CAMPAIGN}`);
  });
});
