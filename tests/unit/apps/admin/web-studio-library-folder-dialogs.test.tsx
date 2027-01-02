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
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

import {
  CAMPAIGN,
  HOME,
  SPRING,
  campaignLibrary,
  chooseFromMenu,
  folderButton,
  folderId,
  idOf,
  openLibrary,
  pageRow,
  press,
  resultLine,
  shownFolders,
  sites,
  stubBrowser,
} from "./web-studio-library-list";
import { createLibraryServer, lostAnswer } from "./web-studio-library-server";
import type { LibraryServer } from "./web-studio-library-server";

configure({ asyncUtilTimeout: 10_000 });

beforeEach(() => {
  stubBrowser();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const folderOn = (server: LibraryServer, id: string) => {
  const folder = server.folders.find((candidate) => candidate.id === id);

  if (!folder) {
    throw new Error("The server has no such folder.");
  }

  return folder;
};

const pageOn = (server: LibraryServer, index: number) => {
  const page = server.pages.find(({ id }) => id === idOf(index));

  if (!page) {
    throw new Error("The server has no such page.");
  }

  return page;
};

const addTopFolder = (server: LibraryServer, name: string) =>
  server.folders.push({
    id: folderId(3),
    name,
    parentId: null,
    revision: 1,
    site: HOME,
  });

const renameCampaign = async (server: LibraryServer) => {
  const response = await server.respond(new URL("http://localhost/folders"), {
    body: JSON.stringify({
      action: "rename",
      siteId: HOME,
      folderId: CAMPAIGN,
      name: "Winter",
      expectedRevision: 1,
      expectedGeneration: server.generation(),
      requestKey: crypto.randomUUID(),
    }),
  });

  expect(response.status).toBe(200);
};

const loseNextAnswer = (server: LibraryServer, isDone: boolean) => {
  server.control.intercept = (_request, answer) => {
    server.control.intercept = null;

    if (isDone) {
      answer();
    }

    return lostAnswer();
  };
};

const NO_ANSWER =
  "Couldn’t reach Web Studio. Check your connection and try again.";

const openDialog = async (menu: string, entry: string) => {
  await chooseFromMenu(menu, entry);

  return within(
    await screen.findByRole(
      entry === "Remove folder" ? "alertdialog" : "dialog",
    ),
  );
};

const typeName = (name: string) =>
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: name } });

const chooseParent = async (name: string) => {
  fireEvent.click(screen.getByRole("combobox", { name: "Inside" }));

  const option = await screen.findByRole("option", { name });

  fireEvent.pointerDown(option, { pointerType: "mouse" });
  fireEvent.click(option);
  await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
};

const refusedThenRefreshed = async (submit: string) => {
  press(submit);
  fireEvent.click(await screen.findByRole("button", { name: "Refresh" }));
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: /^Refresh/ })).toBeNull(),
  );
};

describe("A folder command from an older page", () => {
  const error = "Web Studio was updated. Reload this page and try again.";

  it("keeps the server's removal message when the page only reads the code and error", async () => {
    const server = campaignLibrary();
    openLibrary(server);

    const dialog = await openDialog(
      "Folder actions for Campaign",
      "Remove folder",
    );

    await dialog.findByText(/^1 item will become Unfiled/);

    server.control.intercept = () => {
      server.control.intercept = null;

      return Response.json({ code: "reload_required", error }, { status: 409 });
    };

    press("Remove folder");
    await dialog.findByText(error);
    expect(
      dialog.queryByRole("button", { name: /Refresh|Try again|Reload page/ }),
    ).toBeNull();
    expect(dialog.getByRole("status").textContent).not.toContain(
      "Folders changed",
    );
    expect(server.commands().map(({ action }) => action)).toEqual([
      "previewRemove",
      "remove",
    ]);
    expect(folderOn(server, CAMPAIGN).name).toBe("Campaign");
  });

  it.each([
    { entry: "Rename", submit: "Save name" },
    { entry: "Remove folder", submit: "Remove folder" },
  ])(
    "offers a page reload for $entry when Web Studio was updated",
    async ({ entry, submit }) => {
      const server = campaignLibrary();
      openLibrary(server);

      const dialog = await openDialog("Folder actions for Campaign", entry);

      if (entry === "Rename") {
        typeName("Autumn");
      } else {
        await dialog.findByText(/^1 item will become Unfiled/);
      }

      server.control.intercept = () => {
        server.control.intercept = null;

        return Response.json(
          { code: "reload_required", error, reload: true },
          { status: 409 },
        );
      };

      press(submit);
      await dialog.findByText(error);
      await dialog.findByRole("button", { name: "Reload page" });
      expect(dialog.queryByRole("button", { name: "Refresh" })).toBeNull();
      expect(folderOn(server, CAMPAIGN).name).toBe("Campaign");
    },
  );
});

describe("Refresh after somebody else's change", () => {
  it("tells the new name of a folder, and the next try to rename works", async () => {
    const server = campaignLibrary();
    openLibrary(server);

    const dialog = await openDialog("Folder actions for Campaign", "Rename");
    const spoken = dialog.getByRole("status").firstElementChild;

    expect(spoken?.getAttribute("aria-live")).toBe("polite");
    Object.assign(folderOn(server, CAMPAIGN), { name: "Winter", revision: 2 });
    typeName("Autumn");
    await refusedThenRefreshed("Save name");

    expect(screen.getByText("This folder is now called “Winter”.")).toBe(
      spoken,
    );
    press("Save name");
    await waitFor(() =>
      expect(resultLine().textContent).toBe("Renamed folder to “Autumn”."),
    );
    expect(folderOn(server, CAMPAIGN).name).toBe("Autumn");
  });

  it("says that only a try is missing when nothing looks different", async () => {
    const server = campaignLibrary();
    openLibrary(server);

    await openDialog("Folder actions for Campaign", "Rename");
    folderOn(server, CAMPAIGN).revision = 5;
    typeName("Autumn");
    await refusedThenRefreshed("Save name");

    expect(
      screen.getByText("This is the latest version. Try again."),
    ).toBeTruthy();
    press("Save name");
    await waitFor(() => expect(folderOn(server, CAMPAIGN).name).toBe("Autumn"));
  });

  it("tells the new place of a folder, and the next try to move it works", async () => {
    const server = campaignLibrary();
    addTopFolder(server, "Archive");
    openLibrary(server, { address: `?folder=${SPRING}` });

    await openDialog("Folder actions for Spring", "Move folder");
    Object.assign(folderOn(server, SPRING), { parentId: null, revision: 2 });
    await chooseParent("Archive");
    await refusedThenRefreshed("Move folder");

    expect(
      screen.getByText("This folder is now at the top level."),
    ).toBeTruthy();
    press("Move folder");
    await waitFor(() =>
      expect(resultLine().textContent).toBe(
        "Moved folder “Spring” to “Archive”.",
      ),
    );
    expect(folderOn(server, SPRING).parentId).toBe(folderId(3));
  });

  it.each([
    { entry: "New subfolder", submit: "Create folder", source: "Campaign" },
    { entry: "Move folder", submit: "Move folder", source: "Archive" },
  ])(
    "clears the chosen place after its path changes in $entry",
    async ({ entry, submit, source }) => {
      const server = campaignLibrary();
      addTopFolder(server, "Archive");
      openLibrary(server);

      const dialog = await openDialog(`Folder actions for ${source}`, entry);

      if (entry === "New subfolder") {
        typeName("Summer");
      } else {
        await chooseParent("Campaign / Spring");
      }

      await renameCampaign(server);
      server.control.intercept = ({ command }, answer) =>
        command &&
        command.action !== "previewRemove" &&
        command.expectedGeneration !== server.generation()
          ? Response.json(
              { code: "stale_state", error: "Folders changed." },
              { status: 409 },
            )
          : answer();
      await refusedThenRefreshed(submit);
      expect(dialog.getByRole("status").textContent).toContain(
        "The folder you chose was renamed or moved. Choose a place again.",
      );
      expect(dialog.getByRole("combobox").textContent).toContain(
        "Choose a place",
      );
      expect(
        dialog.getByRole<HTMLButtonElement>("button", { name: submit })
          .disabled,
      ).toBe(true);
      await chooseParent("Winter");
      press(submit);
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      const name = entry === "New subfolder" ? "Summer" : "Archive";
      expect(
        server.folders.find((folder) => folder.name === name)?.parentId,
      ).toBe(CAMPAIGN);
    },
  );

  it("reports the current parent without clearing an untouched Move folder field", async () => {
    const server = campaignLibrary();
    const { client } = openLibrary(server, { address: `?folder=${SPRING}` });
    const dialog = await openDialog("Folder actions for Spring", "Move folder");
    await renameCampaign(server);
    await client.invalidateQueries({
      queryKey: ["web-studio", "folders-workspace"],
    });
    await waitFor(() =>
      expect(dialog.getByRole("combobox").textContent).toContain("Winter"),
    );
    expect(dialog.getByRole("status").textContent).toBe(
      "This folder is now inside “Winter”.",
    );
    expect(
      dialog.getByRole<HTMLButtonElement>("button", { name: "Move folder" })
        .disabled,
    ).toBe(true);
  });

  it("tells the new place of a page, and the next try to move it works", async () => {
    const server = campaignLibrary();
    addTopFolder(server, "Archive");
    openLibrary(server);

    await openDialog("Actions for Appeal letter", "Move to folder");
    pageOn(server, 1).folder = SPRING;
    fireEvent.click(screen.getByRole("radio", { name: "Archive" }));
    await refusedThenRefreshed("Move");

    expect(screen.getByText("This page is now in “Spring”.")).toBeTruthy();
    press("Move");
    await waitFor(() =>
      expect(resultLine().textContent).toBe("Moved 1 item to “Archive”."),
    );
    expect(pageOn(server, 1).folder).toBe(folderId(3));
  });

  it("says that a folder is gone and leaves nothing to save", async () => {
    const server = campaignLibrary();
    openLibrary(server);

    await openDialog("Folder actions for Campaign", "Rename");
    server.folders.splice(0, 2);
    typeName("Autumn");
    await refusedThenRefreshed("Save name");

    expect(screen.getByText("“Campaign” is no longer there.")).toBeTruthy();
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Save name" })
        .disabled,
    ).toBe(true);
  });

  it.each(["Campaign", "Spring"])(
    "clears a destination when its full path changes on refresh (%s)",
    async (name) => {
      const server = campaignLibrary();
      openLibrary(server);

      const dialog = await openDialog(
        "Actions for Loose page",
        "Move to folder",
      );

      const search = dialog.getByLabelText("Search folders");

      if (name === "Campaign") {
        fireEvent.change(search, { target: { value: name } });
      }

      fireEvent.click(dialog.getByRole("radio", { name }));
      await renameCampaign(server);

      server.control.intercept = ({ command }, answer) =>
        command?.action === "moveItems" &&
        command.expectedGeneration !== server.generation()
          ? Response.json(
              { code: "stale_state", error: "Folders changed." },
              { status: 409 },
            )
          : answer();

      await refusedThenRefreshed("Move");
      expect(dialog.getByRole("status").textContent).toContain(
        "The folder you chose was renamed or moved. Choose a place again.",
      );
      expect(dialog.queryByRole("radio", { checked: true })).toBeNull();
      const move = dialog.getByRole("button", { name: "Move" });
      expect(move.getAttribute("aria-disabled")).toBe("true");
      fireEvent.click(move);
      expect(pageOn(server, 2).folder).toBeNull();
      fireEvent.change(search, { target: { value: "" } });
      expect(dialog.queryByRole("radio", { checked: true })).toBeNull();
      fireEvent.click(dialog.getByRole("radio", { name: "Winter" }));
      press("Move");
      await waitFor(() => expect(pageOn(server, 2).folder).toBe(CAMPAIGN));
    },
  );

  it.each(["Campaign", "Unfiled"])(
    "blocks Move while the filter hides the chosen destination (%s)",
    async (name) => {
      const server = campaignLibrary();
      openLibrary(server);

      const dialog = await openDialog(
        name === "Campaign"
          ? "Actions for Loose page"
          : "Actions for Appeal letter",
        "Move to folder",
      );

      fireEvent.click(dialog.getByRole("radio", { name }));
      const search = dialog.getByLabelText("Search folders");
      fireEvent.change(search, { target: { value: "nothing" } });
      expect(dialog.queryByRole("radio", { checked: true })).toBeNull();
      const move = dialog.getByRole("button", { name: "Move" });
      expect(move.getAttribute("aria-disabled")).toBe("true");
      fireEvent.click(move);
      expect(server.commands()).toHaveLength(0);
      fireEvent.change(search, { target: { value: "" } });
      expect(dialog.getByRole("radio", { checked: true, name })).toBeTruthy();
      expect(move.getAttribute("aria-disabled")).not.toBe("true");
    },
  );

  it("asks for another place when the chosen folder is gone", async () => {
    const server = campaignLibrary();
    openLibrary(server);

    await openDialog("Actions for Loose page", "Move to folder");
    fireEvent.click(screen.getByRole("radio", { name: "Spring" }));
    server.folders.splice(1, 1);
    await refusedThenRefreshed("Move");

    expect(
      screen.getByText(
        "The folder you chose is no longer available. Choose another place.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("radio", { checked: true })).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Campaign" }));
    press("Move");
    await waitFor(() => expect(pageOn(server, 2).folder).toBe(CAMPAIGN));
  });

  it("leaves out a page that is gone and moves the others", async () => {
    const server = campaignLibrary();
    openLibrary(server);

    await screen.findByRole("button", { name: "Actions for Loose page" });
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select Loose page" }),
    );
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select Other page" }),
    );
    press("Move 2 items");
    fireEvent.click(await screen.findByRole("radio", { name: "Campaign" }));
    server.pages.splice(2, 1);
    await refusedThenRefreshed("Move");

    expect(
      screen.getByText(
        "1 of 2 items are no longer available here and won’t be moved.",
      ),
    ).toBeTruthy();
    press("Move");
    await waitFor(() =>
      expect(resultLine().textContent).toBe("Moved 1 item to “Campaign”."),
    );
  });
});

describe("another choice after a try without an answer", () => {
  it.each([
    { entry: "New subfolder", submit: "Create folder" },
    { entry: "Rename", submit: "Save name" },
  ])("sends the new name ($entry)", async ({ entry, submit }) => {
    const server = campaignLibrary();
    openLibrary(server);

    await openDialog("Folder actions for Campaign", entry);
    loseNextAnswer(server, false);
    typeName("Autumn");
    press(submit);
    await screen.findByText(NO_ANSWER);
    typeName("Winter");
    press(submit);
    await waitFor(() => expect(resultLine().textContent).toContain("“Winter”"));

    const names = server.folders.map(({ name }) => name);

    expect(names).toContain("Winter");
    expect(names).not.toContain("Autumn");
  });

  it("moves a folder to the new place", async () => {
    const server = campaignLibrary();
    addTopFolder(server, "Archive");
    openLibrary(server, { address: `?folder=${SPRING}` });

    await openDialog("Folder actions for Spring", "Move folder");
    loseNextAnswer(server, false);
    await chooseParent("Archive");
    press("Move folder");
    await screen.findByText(NO_ANSWER);
    await chooseParent("Top level");
    press("Move folder");
    await waitFor(() =>
      expect(resultLine().textContent).toBe(
        "Moved folder “Spring” to the top level.",
      ),
    );
    expect(folderOn(server, SPRING).parentId).toBeNull();
  });

  it("moves a page to the new place", async () => {
    const server = campaignLibrary();
    openLibrary(server);

    await openDialog("Actions for Loose page", "Move to folder");
    loseNextAnswer(server, false);
    fireEvent.click(screen.getByRole("radio", { name: "Campaign" }));
    press("Move");
    await screen.findByText(NO_ANSWER);
    fireEvent.click(screen.getByRole("radio", { name: "Spring" }));
    press("Move");
    await waitFor(() =>
      expect(resultLine().textContent).toBe("Moved 1 item to “Spring”."),
    );
    expect(pageOn(server, 2).folder).toBe(SPRING);
  });
});

describe("removing a folder", () => {
  it.each(["before preview", "during a slow list refresh"])(
    "confirms the name and generation from one removal preview (%s)",
    async (when) => {
      const server = campaignLibrary();
      openLibrary(server);
      const menu = "Folder actions for Campaign";
      await screen.findByRole("button", { name: menu });

      if (when === "before preview") {
        await renameCampaign(server);
      }

      const dialog = await openDialog(menu, "Remove folder");
      await dialog.findByText(/^1 item will become Unfiled/);
      const hold = Promise.withResolvers<boolean>();

      if (when === "during a slow list refresh") {
        await renameCampaign(server);
        server.control.intercept = async ({ command }, answer) => {
          if (!command) {
            server.control.intercept = null;
            await hold.promise;
          }

          return answer();
        };

        press("Remove folder");
        await dialog.findByText(/Folders changed while the dialog was open/);
        await dialog.findByText(/^1 item will become Unfiled/);
      }

      const title = dialog.getByRole("heading").textContent;
      const changes = dialog.getByRole("status").textContent;
      hold.resolve(true);
      expect(title).toBe("Remove “Winter”?");
      expect(changes).toContain("“Campaign” is now called “Winter”.");
      expect(server.folders).toHaveLength(2);
      const expectedGeneration = server.generation();
      press("Remove folder");
      await waitFor(() =>
        expect(resultLine().textContent).toBe("Removed folder “Winter”."),
      );
      expect(server.commands().at(-1)).toMatchObject({
        action: "remove",
        expectedGeneration,
        expectedRevision: 2,
      });
    },
  );

  it("announces each distinct removal preview once in the original live paragraph", async () => {
    const server = campaignLibrary();
    const { client } = openLibrary(server);
    let pending = Promise.withResolvers<boolean>();

    server.control.intercept = async ({ command }, answer) => {
      if (command?.action === "previewRemove") {
        await pending.promise;
      }

      return answer();
    };

    const dialog = await openDialog(
      "Folder actions for Campaign",
      "Remove folder",
    );

    const loading = await dialog.findByText(
      "Checking what is inside this folder…",
    );

    const container = loading.closest('[role="alertdialog"]');
    const region = container?.querySelector('p[aria-live="polite"]');
    expect(region?.textContent).toBe("");
    expect(region?.getAttribute("aria-atomic")).toBe("true");

    if (!region) {
      throw new Error("No live paragraph");
    }

    const announcements: string[] = [];

    const observer = new MutationObserver(() => {
      if (region.textContent) {
        announcements.push(region.textContent);
      }
    });

    observer.observe(region, {
      childList: true,
      characterData: true,
      subtree: true,
    });

    onTestFinished(() => observer.disconnect());
    pending.resolve(true);
    const summary = await dialog.findByText(/^1 item will become Unfiled/);
    const first = `Remove “Campaign”? ${summary.textContent}`;
    await waitFor(() => expect(announcements).toEqual([first]));

    pending = Promise.withResolvers<boolean>();

    const refresh = client.invalidateQueries({
      queryKey: ["web-studio", "folder-remove-preview"],
    });

    await dialog.findByText("Checking what is inside this folder…");
    pending.resolve(true);
    await refresh;
    await dialog.findByText(/^1 item will become Unfiled/);
    expect(announcements).toEqual([first]);
    pageOn(server, 2).folder = CAMPAIGN;
    press("Remove folder");
    const changed = await dialog.findByText(/^2 items will become Unfiled/);

    await waitFor(() =>
      expect(announcements).toEqual([
        first,
        `Remove “Campaign”? ${changed.textContent}`,
      ]),
    );

    expect(region.isConnected).toBe(true);
  });

  it("asks once, and names what happens to its pages", async () => {
    openLibrary(campaignLibrary());

    const dialog = await openDialog(
      "Folder actions for Campaign",
      "Remove folder",
    );

    await expect(
      dialog.findByText(
        "1 item will become Unfiled, and 1 folder will move to the top level. Nothing will be deleted, unpublished or moved on the website.",
      ),
    ).resolves.toBeTruthy();
    expect(
      dialog.getAllByRole("heading", { name: "Remove “Campaign”?" }),
    ).toHaveLength(1);
  });

  it("shows the new contents when they changed, before it removes anything", async () => {
    const server = campaignLibrary();
    openLibrary(server);

    const dialog = await openDialog(
      "Folder actions for Campaign",
      "Remove folder",
    );

    await dialog.findByText(/^1 item will become Unfiled/);
    pageOn(server, 2).folder = CAMPAIGN;
    press("Remove folder");
    await dialog.findByText(/^2 items will become Unfiled/);
    expect(dialog.getByRole("status").textContent).toContain(
      "Folders changed while the dialog was open.",
    );
    expect(server.folders).toHaveLength(2);
    press("Remove folder");
    await waitFor(() => expect(server.folders).toHaveLength(1));
  });

  it("shows the new name and place when somebody else changed the folder, before it removes anything", async () => {
    const server = campaignLibrary();
    openLibrary(server);
    await waitFor(() => folderButton("Expand Campaign"));
    fireEvent.click(folderButton("Expand Campaign"));

    const dialog = await openDialog(
      "Folder actions for Spring",
      "Remove folder",
    );

    await dialog.findByText(/^This folder is empty\./);
    Object.assign(folderOn(server, SPRING), {
      name: "Easter",
      parentId: null,
      revision: 2,
    });
    press("Remove folder");
    await expect(
      dialog.findByRole("heading", { name: "Remove “Easter”?" }),
    ).resolves.toBeTruthy();

    const { textContent } = dialog.getByRole("status");

    expect(textContent).toContain("“Spring” is now called “Easter”.");
    expect(textContent).toContain("This folder is now at the top level.");
    expect(server.folders).toHaveLength(2);
    press("Remove folder");
    await waitFor(() =>
      expect(resultLine().textContent).toBe("Removed folder “Easter”."),
    );
  });

  it("is not possible while a subfolder's name is taken above", async () => {
    const server = campaignLibrary();
    addTopFolder(server, "SPRING");
    openLibrary(server);

    const dialog = await openDialog(
      "Folder actions for Campaign",
      "Remove folder",
    );

    const reason = await dialog.findByRole("alert");

    expect(reason.textContent).toBe(
      "“Spring” conflicts with “SPRING” in the top level. Rename one of them or move it elsewhere first.",
    );
    expect(dialog.queryByRole("button", { name: "Remove folder" })).toBeNull();
    fireEvent.click(dialog.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("repeats the same removal after its answer was lost", async () => {
    const server = campaignLibrary();
    openLibrary(server);

    const dialog = await openDialog(
      "Folder actions for Campaign",
      "Remove folder",
    );

    await dialog.findByText(/^1 item will become Unfiled/);
    loseNextAnswer(server, true);
    press("Remove folder");
    fireEvent.click(await dialog.findByRole("button", { name: "Try again" }));

    await waitFor(() =>
      expect(resultLine().textContent).toBe("Removed folder “Campaign”."),
    );

    const [preview, first, second, ...rest] = server.commands();

    expect(preview?.action).toBe("previewRemove");
    expect(second).toEqual(first);
    expect(rest).toEqual([]);
  });

  it.each([
    { name: "Campaign", id: CAMPAIGN, above: null },
    { name: "Spring", id: SPRING, above: CAMPAIGN },
  ])(
    "leads from the open folder $name to the place above, as a success",
    async ({ name, id, above }) => {
      const server = campaignLibrary();

      const { address, holdNavigation } = openLibrary(server, {
        address: `?folder=${id}`,
      });

      await openDialog(`Folder actions for ${name}`, "Remove folder");

      await screen.findByRole("alertdialog", {
        description: /Nothing will be deleted/,
      });

      const arrive = holdNavigation();
      press("Remove folder");
      await waitFor(() =>
        expect(resultLine().textContent).toBe(`Removed folder “${name}”.`),
      );
      await waitFor(() => expect(shownFolders()).not.toContain(name));
      arrive();
      await waitFor(() => expect(address()).not.toContain(id));
      expect(new URLSearchParams(address()).get("folder")).toBe(above);
      expect(resultLine().textContent).toBe(`Removed folder “${name}”.`);
      expect(document.activeElement).toBe(resultLine());
    },
  );
});

describe("the keyboard", () => {
  it.each([
    { entry: "New subfolder", role: "dialog" },
    { entry: "Rename", role: "dialog" },
    { entry: "Move folder", role: "dialog" },
    { entry: "Remove folder", role: "alertdialog" },
  ])(
    "returns to the folder's menu after $entry is cancelled",
    async ({ entry, role }) => {
      openLibrary(campaignLibrary());

      const dialog = await openDialog("Folder actions for Campaign", entry);

      fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByRole(role)).toBeNull());
      await waitFor(() =>
        expect(document.activeElement).toBe(
          screen.getByRole("button", { name: "Folder actions for Campaign" }),
        ),
      );
    },
  );

  it("returns to the menu after a new name and to the button after a new folder", async () => {
    openLibrary(campaignLibrary());

    await openDialog("Folder actions for Campaign", "Rename");
    typeName("Autumn");
    press("Save name");
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Folder actions for Autumn" }),
      ),
    );

    const add = folderButton("New folder");
    add.focus();
    fireEvent.click(add);
    await screen.findByRole("dialog");
    typeName("Winter");
    press("Create folder");
    await waitFor(() =>
      expect(resultLine().textContent).toBe("Created folder “Winter”."),
    );
    await waitFor(() => expect(document.activeElement).toBe(add));
  });

  it("goes to the result when a folder moved away from its place", async () => {
    openLibrary(campaignLibrary(), { address: `?folder=${SPRING}` });

    await openDialog("Folder actions for Spring", "Move folder");
    await chooseParent("Top level");
    press("Move folder");
    await waitFor(() =>
      expect(resultLine().textContent).toBe(
        "Moved folder “Spring” to the top level.",
      ),
    );
    await waitFor(() => expect(document.activeElement).toBe(resultLine()));
  });

  it("returns to the page's menu in All content and goes to the result where the page left the list", async () => {
    openLibrary(campaignLibrary());

    await openDialog("Actions for Loose page", "Move to folder");
    fireEvent.click(screen.getByRole("radio", { name: "Campaign" }));
    press("Move");
    await waitFor(() =>
      expect(resultLine().textContent).toBe("Moved 1 item to “Campaign”."),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Actions for Loose page" }),
      ),
    );

    fireEvent.click(folderButton("Campaign"));
    await openDialog("Actions for Loose page", "Move to folder");
    fireEvent.click(screen.getByRole("radio", { name: "Unfiled" }));
    press("Move");
    await waitFor(() =>
      expect(resultLine().textContent).toBe("Moved 1 item to Unfiled."),
    );
    expect(screen.queryByRole("link", { name: "Loose page" })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(resultLine()));
  });

  it("clears the selection and goes to the result after several pages moved", async () => {
    openLibrary(campaignLibrary());

    await screen.findByRole("button", { name: "Actions for Loose page" });
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select Loose page" }),
    );
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select Other page" }),
    );
    press("Move 2 items");
    await screen.findByRole("dialog", { name: "Move 2 items" });
    fireEvent.click(screen.getByRole("radio", { name: "Campaign" }));
    press("Move");
    await waitFor(() =>
      expect(resultLine().textContent).toBe("Moved 2 items to “Campaign”."),
    );
    await waitFor(() => expect(document.activeElement).toBe(resultLine()));
    expect(
      screen.queryByRole("button", { name: "Clear selection" }),
    ).toBeNull();

    for (const name of ["Select Loose page", "Select Other page"]) {
      expect(
        screen.getByRole("checkbox", { name, checked: false }),
      ).toBeTruthy();
    }
  });

  it("repeats Move with the same key after a successful but unreadable answer", async () => {
    const server = campaignLibrary();
    openLibrary(server);

    for (const name of ["Select Loose page", "Select Other page"]) {
      fireEvent.click(await screen.findByRole("checkbox", { name }));
    }

    press("Move 2 items");
    fireEvent.click(await screen.findByRole("radio", { name: "Campaign" }));

    server.control.intercept = ({ command }, answer) => {
      const response = answer();

      if (command?.action === "moveItems") {
        server.control.intercept = null;

        return new Response("{", { status: response.status });
      }

      return response;
    };

    press("Move");
    await screen.findByText(
      "Couldn’t confirm which pages moved. Choose Move to check again.",
    );
    press("Move");
    await waitFor(() =>
      expect(resultLine().textContent).toBe("Moved 2 items to “Campaign”."),
    );

    const [first, second, ...rest] = server.commands();

    expect(first?.action).toBe("moveItems");
    expect(second).toEqual(first);
    expect(rest).toEqual([]);
    expect(
      screen.queryByRole("button", { name: "Clear selection" }),
    ).toBeNull();

    for (const name of ["Select Loose page", "Select Other page"]) {
      expect(
        screen.getByRole("checkbox", { name, checked: false }),
      ).toBeTruthy();
    }
  });

  it("keeps only the pages outside the move receipt selected", async () => {
    const server = campaignLibrary();
    openLibrary(server);

    for (const name of ["Select Loose page", "Select Other page"]) {
      fireEvent.click(await screen.findByRole("checkbox", { name }));
    }

    press("Move 2 items");
    fireEvent.click(await screen.findByRole("radio", { name: "Campaign" }));

    server.control.intercept = ({ command }, answer) => {
      if (command?.action === "moveItems") {
        command.items = command.items.filter(
          ({ pageId }) => pageId === idOf(2),
        );
      }

      return answer();
    };

    press("Move");
    await waitFor(() =>
      expect(resultLine().textContent).toBe("Moved 1 item to “Campaign”."),
    );
    await waitFor(() => expect(document.activeElement).toBe(resultLine()));
    expect(
      screen.getByRole("checkbox", {
        name: "Select Loose page",
        checked: false,
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("checkbox", {
        name: "Select Other page",
        checked: true,
      }),
    ).toBeTruthy();
  });

  it("leaves the other ticks alone when moving from the row menu", async () => {
    openLibrary(campaignLibrary());
    fireEvent.click(
      await screen.findByRole("checkbox", { name: "Select Other page" }),
    );
    await openDialog("Actions for Loose page", "Move to folder");
    fireEvent.click(screen.getByRole("radio", { name: "Campaign" }));
    press("Move");
    await waitFor(() =>
      expect(resultLine().textContent).toBe("Moved 1 item to “Campaign”."),
    );
    expect(
      screen.getByRole("checkbox", {
        name: "Select Other page",
        checked: true,
      }),
    ).toBeTruthy();
  });

  it("returns to the phone's folder button, because the sheet closes when a dialog opens", async () => {
    stubBrowser({ phone: true });
    openLibrary(campaignLibrary());

    const button = await screen.findByRole("button", {
      name: "Folder: All content",
    });

    button.focus();
    fireEvent.click(button);
    await screen.findByRole("dialog", { name: "Folders" });
    await chooseFromMenu("Folder actions for Campaign", "Rename");
    await screen.findByRole("dialog", { name: "Rename folder" });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Folders" })).toBeNull(),
    );
    expect(document.activeElement).toBe(screen.getByLabelText("Name"));
    press("Cancel");
    await waitFor(() => expect(document.activeElement).toBe(button));
  });
});

describe("choosing a place", () => {
  it.each([
    ["Camp", "/north/camp"],
    ["Home", "/"],
  ])("shows the whole address of %s when moving it", async (title, path) => {
    const server = createLibraryServer({
      sites,
      folders: [{ id: CAMPAIGN, name: "Campaign", parentId: null }],
      pages: [
        pageRow(1, "North"),
        pageRow(2, "Camp", null, { parentPage: idOf(1) }),
        pageRow(3, "Home"),
      ],
    });

    openLibrary(server, {
      publication: {
        states: { [idOf(1)]: "public" },
        visibility: {},
        paths: { [idOf(1)]: "/north" },
      },
    });
    const dialog = await openDialog(`Actions for ${title}`, "Move to folder");

    expect(dialog.getByText(`Web address: ${path}`)).toBeTruthy();
  });

  it("shows the live address when the draft has a new one", async () => {
    const server = campaignLibrary();
    pageOn(server, 2).slug = "about-us";
    openLibrary(server, {
      publication: {
        states: { [idOf(2)]: "older_version_public" },
        visibility: {},
        paths: { [idOf(2)]: "/about" },
      },
    });

    await screen.findByText("After publishing: /about-us");
    const dialog = await openDialog("Actions for Loose page", "Move to folder");

    expect(dialog.queryByText("Web address: /about")).toBeTruthy();
    expect(dialog.queryByText("Web address: /about-us")).toBeNull();
  });

  it("omits the address when a parent must be published first", async () => {
    const server = campaignLibrary();
    pageOn(server, 2).parentPage = idOf(1);
    openLibrary(server, {
      publication: {
        states: { [idOf(1)]: "editors_only", [idOf(2)]: "editors_only" },
        visibility: {},
      },
    });

    await screen.findByText("Publish “Appeal letter” first");
    const dialog = await openDialog("Actions for Loose page", "Move to folder");

    expect(dialog.queryByText(/^Web address:/)).toBeNull();
  });

  it("says that a move changes neither the address nor what is published", async () => {
    openLibrary(campaignLibrary());

    const dialog = await openDialog("Actions for Loose page", "Move to folder");

    expect(
      dialog.getByText(
        "This won’t change the page address or what is published.",
      ),
    ).toBeTruthy();
  });

  it("names a folder with the folders above it when two have the same name", async () => {
    const server = campaignLibrary();
    addTopFolder(server, "Spring");
    openLibrary(server);

    const dialog = await openDialog("Actions for Loose page", "Move to folder");

    for (const name of ["Campaign", "Campaign / Spring", "Spring"]) {
      expect(dialog.getByRole("radio", { name })).toBeTruthy();
    }
  });

  it("finds a folder by its name and shows where it lies", async () => {
    openLibrary(campaignLibrary());

    const dialog = await openDialog("Actions for Loose page", "Move to folder");

    expect(dialog.getByRole("radio", { name: "Spring" })).toBeTruthy();
    fireEvent.change(
      dialog.getByRole("searchbox", { name: "Search folders" }),
      { target: { value: "spr" } },
    );
    expect(
      dialog.getByRole("radio", { name: "Campaign / Spring" }),
    ).toBeTruthy();
    expect(dialog.queryByRole("radio", { name: /^Unfiled/ })).toBeNull();
  });

  it("starts with nothing chosen for several pages", async () => {
    openLibrary(campaignLibrary());

    await screen.findByRole("button", { name: "Actions for Loose page" });
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select Loose page" }),
    );
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select Other page" }),
    );
    press("Move 2 items");
    await screen.findByRole("dialog", { name: "Move 2 items" });

    const move = screen.getByRole("button", { name: "Move" });

    expect(screen.queryByRole("radio", { checked: true })).toBeNull();
    expect(move.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(screen.getByRole("radio", { name: "Unfiled" }));
    expect(move.getAttribute("aria-disabled")).not.toBe("true");
  });

  it("counts only the ticked pages that can go in a folder", async () => {
    openLibrary(
      createLibraryServer({
        sites,
        folders: [{ id: CAMPAIGN, name: "Campaign", parentId: null }],
        pages: [
          pageRow(1, "Loose page"),
          pageRow(2, "Worker page", null, { family: "missionary" }),
        ],
      }),
    );

    await screen.findByRole("button", { name: "Actions for Loose page" });
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select Worker page" }),
    );
    expect(
      screen.getByText(
        "Only pages and articles of this website can go in a folder.",
      ),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select Loose page" }),
    );
    expect(
      screen.getByRole("button", { name: "Move 1 of 2 items" }),
    ).toBeTruthy();
  });

  it("creates one folder, also when the first answer was lost", async () => {
    const server = campaignLibrary();
    openLibrary(server);

    await openDialog("Folder actions for Campaign", "New subfolder");
    typeName("Bad/Name");
    press("Create folder");
    expect(
      screen.getByText("Folder names can’t contain slashes or angle brackets."),
    ).toBeTruthy();

    loseNextAnswer(server, true);
    typeName("Autumn");
    press("Create folder");
    await screen.findByText(NO_ANSWER);
    press("Create folder");
    await waitFor(() =>
      expect(resultLine().textContent).toBe("Created folder “Autumn”."),
    );
    expect(server.folders).toHaveLength(3);
    expect(server.folders.at(-1)?.parentId).toBe(CAMPAIGN);
  });
});
