// @vitest-environment jsdom

import { fireEvent, screen, within } from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  DOCUMENT_GONE,
  EDITING_PATH,
} from "../../../../apps/admin/src/cms/editor-calls";
import { installPopovers } from "./web-studio-browser";
import {
  askToDelete,
  closeDeleteWindow,
  confirmDelete,
  deleteItem,
  deletes,
  deleteWindow,
  endless,
  never,
  serverError,
  typeWords,
  wait,
} from "./web-studio-deletion";
import {
  asksBeforeUnload,
  closeStudio,
  DOC,
  field,
  pass,
  router,
  state,
  toasts,
} from "./web-studio-payload-editor";
import {
  button,
  comeBackToTab,
  connectEditing,
  fieldIn,
  KEPT,
  KIND,
  KINDS,
  ME,
  notices,
  noticeText,
  openDocument,
  openInside,
  OTHER,
  press,
  river,
  save,
  saveButton,
  saves,
  watchReload,
} from "./web-studio-takeover";

import type {
  EditedCollection,
  EditingServer,
} from "./web-studio-editing-server";

const NEWER =
  "A newer version was saved. Compare or copy your changes, then reload.";

let editing: EditingServer;
let network: ReturnType<typeof connectEditing>["network"];

beforeAll(installPopovers);

beforeEach(() => {
  ({ editing, network } = connectEditing());
  router.push.mockClear();
});

afterEach(closeStudio);

const lost = (): Response => {
  throw new TypeError("Failed to fetch");
};

const stored = (collection: EditedCollection) =>
  editing.read(collection, DOC).values[KIND[collection].text];

describe("a Delete the server refuses", () => {
  it.each(KINDS)("leaves my words in the %s unsaved", async (collection) => {
    const { name, text } = KIND[collection];
    await typeWords(collection);
    river(collection).takesOver();
    await askToDelete();
    await confirmDelete();
    await pass(1000);
    expect(deletes(collection)).toHaveLength(1);
    expect(toasts()).toEqual([
      `Someone else is editing this ${name}. Wait until they finish, then try again.`,
    ]);
    expect(field(text).value).toBe("My words");
    expect(noticeText()).toContain(
      `river@example.org is editing this ${name}.`,
    );
    expect(noticeText()).toContain(KEPT);
    expect(button("Compare changes")).toBeTruthy();
    expect(asksBeforeUnload()).toBe(true);
    expect(state().badge).toBe("Not saved");

    await press(button("Take over editing"));
    await pass(4000);
    await save(collection);
    expect(notices()).toEqual([]);
    expect(field(text).value).toBe("My words");
    expect(stored(collection)).toBe("My words");
    expect(asksBeforeUnload()).toBe(false);
  });

  it.each(KINDS)(
    "never lets a newer version replace my words in the %s",
    async (collection) => {
      const { text } = KIND[collection];
      await typeWords(collection);
      river(collection).takesOver();
      river(collection).saves({ [text]: "River wrote this" });
      river(collection).types();
      await askToDelete();
      await confirmDelete();
      await pass(1000);
      expect(noticeText()).toContain(NEWER);
      expect(button("Compare changes")).toBeTruthy();
      expect(field(text).value).toBe("My words");
      const reload = watchReload();
      await press(button("Reload"));
      expect(reload).toHaveReturnedWith(true);
      expect(field(text).value).toBe("My words");
    },
  );
});

describe("a Delete that fails", () => {
  it.each(
    KINDS.flatMap((collection) => [
      { answer: serverError, collection, why: "the server failed" },
      { answer: lost, collection, why: "the connection was lost" },
    ]),
  )(
    "leaves my words in the $collection unsaved because $why",
    async ({ answer, collection }) => {
      const { text } = KIND[collection];
      await typeWords(collection);
      editing.meet("DELETE", `/api/${collection}/`, answer);
      await askToDelete();
      await confirmDelete();
      await pass(500);
      expect(deletes(collection)).toHaveLength(1);
      expect(field(text).value).toBe("My words");
      expect(asksBeforeUnload()).toBe(true);
      expect(state().badge).toBe("Unsaved changes");

      await save(collection);
      expect(stored(collection)).toBe("My words");
      expect(asksBeforeUnload()).toBe(false);
    },
  );

  it.each(KINDS)(
    "never takes my words in the %s for stored meanwhile",
    async (collection) => {
      const { text } = KIND[collection];
      await typeWords(collection);
      editing.meet("DELETE", `/api/${collection}/`, async () => {
        await wait(3000);

        return serverError();
      });
      await askToDelete();
      await confirmDelete();
      router.refresh();
      await pass(2000);
      expect(field(text).value).toBe("My words");
      expect(saves(collection)).toEqual([]);
      await pass(1500);
      expect(asksBeforeUnload()).toBe(true);
      await save(collection);
      expect(stored(collection)).toBe("My words");
    },
  );

  it.each(KINDS)(
    "asks before the drawer with my words in the %s closes",
    async (collection) => {
      const drawer = await openInside("pages", collection);
      const words = fieldIn(drawer, KIND[collection].text);
      fireEvent.change(words, { target: { value: "My words" } });
      await pass(700);
      editing.meet("DELETE", `/api/${collection}/${OTHER}`, serverError);
      await askToDelete(drawer);
      await confirmDelete();
      await pass(500);
      fireEvent.click(
        within(drawer).getByRole("button", { hidden: true, name: "Close" }),
      );
      await pass(300);
      expect(
        screen.getByRole("button", { hidden: true, name: "Leave anyway" }),
      ).toBeTruthy();
      expect(words.value).toBe("My words");
    },
  );
});

describe("a Delete that works", () => {
  it.each(KINDS)(
    "asks about and sends nothing more of the %s",
    async (collection) => {
      await typeWords(collection);
      await askToDelete();
      await confirmDelete();
      await pass(500);
      expect(router.push).toHaveBeenCalledExactlyOnceWith(
        `/web-studio/collections/${collection}`,
      );
      expect(asksBeforeUnload()).toBe(false);
      await pass(8000);
      expect(saves(collection)).toEqual([]);
    },
  );
});

describe("Delete while I can only read", () => {
  it.each(KINDS)("is off in the %s", async (collection) => {
    await openDocument(collection, {
      before: () => river(collection).types(),
    });
    await pass(1000);
    expect(deleteItem().getAttribute("aria-disabled")).toBe("true");
    await askToDelete();
    expect(deleteWindow()).toBeNull();

    await press(button("Take over editing"));
    await pass(2000);
    expect(notices()).toEqual([]);
    expect(deleteItem().hasAttribute("aria-disabled")).toBe(false);
    await askToDelete();
    expect(deleteWindow()).not.toBeNull();
  });

  it.each(KINDS)(
    "closes its window when somebody takes the %s over",
    async (collection) => {
      await typeWords(collection);
      await askToDelete();
      expect(deleteWindow()).not.toBeNull();
      river(collection).takesOver();
      comeBackToTab();
      await pass(1500);
      expect(deleteWindow()).toBeNull();
      expect(noticeText()).toContain(KEPT);
      expect(asksBeforeUnload()).toBe(true);
      expect(deletes(collection)).toEqual([]);
      expect(editing.holder(collection, DOC)).not.toEqual(ME);
    },
  );

  it("stays on in the page above a held one", async () => {
    const drawer = await openInside("pages", "pages", () =>
      river("pages").types(),
    );

    expect(deleteItem(drawer).hasAttribute("aria-disabled")).toBe(false);
    await askToDelete(drawer);
    await confirmDelete();
    await pass(1000);
    expect(deletes("pages").map(({ url }) => url)).toEqual([
      `/web-studio/api/pages/${OTHER}`,
    ]);
  });
});

const imageDelete = () =>
  screen.getByRole("button", { hidden: true, name: "Delete image" });

const imageWindow = () =>
  screen.queryByRole("alertdialog", { name: "Delete this image?" });

const IMAGES = "/web-studio/collections/media";

const imageServer =
  (...removals: Response[]) =>
  (pathname: string) => {
    if (pathname.endsWith("/api/cms/media/delete")) {
      return Response.json({ assetId: DOC, status: "deleted" });
    }

    return pathname.endsWith("/media/remove")
      ? (removals.shift() ?? Response.json({ id: DOC }))
      : null;
  };

describe("the image's own way to delete it", () => {
  it("is off while I can only read, from the first moment", async () => {
    await openDocument("media", { before: () => river("media").types() });
    expect(imageDelete().getAttribute("aria-disabled")).toBe("true");
    await press(imageDelete());
    await pass(1000);
    expect(imageWindow()).toBeNull();
    expect(imageDelete().getAttribute("aria-disabled")).toBe("true");

    await press(button("Take over editing"));
    await pass(2000);
    expect(notices()).toEqual([]);
    expect(imageDelete().getAttribute("aria-disabled")).not.toBe("true");
    await press(imageDelete());
    expect(imageWindow()).not.toBeNull();
  });

  it("closes its window for good when somebody takes the image over", async () => {
    await typeWords("media");
    await press(imageDelete());
    expect(imageWindow()).not.toBeNull();
    river("media").takesOver();
    comeBackToTab();
    await pass(1500);
    expect(imageWindow()).toBeNull();
    expect(noticeText()).toContain(KEPT);

    await press(button("Take over editing"));
    await pass(2000);
    expect(notices()).toEqual([]);
    expect(imageWindow()).toBeNull();
    expect(asksBeforeUnload()).toBe(true);
  });

  const deleteImage = async (answer: () => Promise<Response> | Response) => {
    network.session = (pathname) =>
      pathname.endsWith("/api/cms/media/delete") ? answer() : null;
    await press(imageDelete());
    await press(screen.getByRole("button", { name: "Delete" }));
  };

  it("keeps my words unsaved without an answer, and says so", async () => {
    await typeWords("media");
    await deleteImage(never);
    await pass(1000);
    expect(state().badge).toBe("Unsaved changes");
    expect(asksBeforeUnload()).toBe(true);
    await pass(30_000);
    expect(imageWindow()?.textContent).toContain(
      "We couldn’t confirm the deletionWe don’t know yet whether the image was deleted. Check your connection, then try again.",
    );
    expect(imageWindow()?.textContent).not.toContain("could not finish");
    expect(state().badge).toBe("Unsaved changes");
    expect(asksBeforeUnload()).toBe(true);
    await press(screen.getByRole("button", { name: "Cancel" }));
    await pass(500);
    await save("media");
    expect(stored("media")).toBe("My words");
  });

  it("asks who is editing before it deletes the file", async () => {
    const asked: string[] = [];
    await typeWords("media");
    await press(imageDelete());
    river("media").takesOver();

    network.session = (pathname) => {
      asked.push(pathname);

      return null;
    };

    await press(screen.getByRole("button", { name: "Delete" }));
    await pass(1500);
    expect(asked.filter((path) => path.includes("/media/"))).toEqual([]);
    expect(imageWindow()?.textContent).toContain(
      "Someone else is editing this image. Wait until they finish, then try again.",
    );
    expect(noticeText()).toContain("river@example.org is editing this image.");
    expect(noticeText()).toContain(KEPT);
    expect(asksBeforeUnload()).toBe(true);
    expect(router.push).not.toHaveBeenCalled();
  });

  it("deletes nothing while nobody can say who is editing", async () => {
    const asked: string[] = [];
    await typeWords("media");
    await pass(2000);
    await press(imageDelete());
    editing.meet("GET", EDITING_PATH, serverError);

    network.session = (pathname) => {
      asked.push(pathname);

      return null;
    };

    await press(screen.getByRole("button", { name: "Delete" }));
    await pass(1500);
    expect(asked.filter((path) => path.includes("/media/"))).toEqual([]);
    expect(imageWindow()?.textContent).toContain(
      "Image deletion could not finishWe couldn’t check who is editing this image. Try again.",
    );
    expect(notices()).toEqual([]);
    expect(asksBeforeUnload()).toBe(true);

    network.session = imageServer();
    await press(screen.getByRole("button", { name: "Delete" }));
    await pass(1500);
    expect(router.push).toHaveBeenCalledExactlyOnceWith(IMAGES);
  });

  it.each([
    {
      answer: (serve: () => Response) => serve(),
      save: "refused because somebody else took the image over",
      takesOverAfter: true,
    },
    {
      answer: async () => new Response("<html>", { status: 404 }),
      save: "answered by something that doesn’t know the image",
      takesOverAfter: false,
    },
  ])(
    "deletes nothing on an answer that is older than a save $save",
    async ({ answer, takesOverAfter }) => {
      const asked: string[] = [];
      await typeWords("media");
      await pass(3000);
      editing.meet("PATCH", "/api/media/", async (serve) => {
        await wait(3000);

        return await answer(serve);
      });
      fireEvent.click(saveButton());
      await pass(100);

      if (!takesOverAfter) {
        river("media").takesOver();
      }

      editing.meet("GET", EDITING_PATH, async (serve) => {
        const older = serve();
        await wait(5000);

        return older;
      });

      network.session = (pathname) => {
        asked.push(pathname);

        return null;
      };

      await press(imageDelete());
      await press(screen.getByRole("button", { name: "Delete" }));
      await pass(1000);

      if (takesOverAfter) {
        river("media").takesOver();
      }

      editing.meet("GET", EDITING_PATH, serverError);
      await pass(6000);
      expect(asked.filter((path) => path.includes("/media/"))).toEqual([]);
      expect(imageWindow()?.textContent).toContain(
        "We couldn’t check who is editing this image. Try again.",
      );
      expect(asksBeforeUnload()).toBe(true);
    },
  );

  it("deletes nothing when an earlier question already found somebody else", async () => {
    const asked: string[] = [];
    await typeWords("media");
    await pass(3000);
    await press(imageDelete());
    editing.meet("GET", EDITING_PATH, async (serve) => {
      await wait(2000);

      return serve();
    });
    comeBackToTab();
    await pass(100);
    editing.meet("GET", EDITING_PATH, async (serve) => {
      const older = serve();
      await wait(5000);

      return older;
    });

    network.session = (pathname) => {
      asked.push(pathname);

      return null;
    };

    await press(screen.getByRole("button", { name: "Delete" }));
    await pass(100);
    river("media").takesOver();
    await pass(2500);
    expect(noticeText()).toContain("river@example.org is editing this image.");
    await pass(4000);
    expect(asked.filter((path) => path.includes("/media/"))).toEqual([]);
    expect(asksBeforeUnload()).toBe(true);
    expect(router.push).not.toHaveBeenCalled();
  });

  it("deletes nothing when a newer answer still knows the image", async () => {
    const asked: string[] = [];
    await typeWords("media");
    await pass(3000);
    await press(imageDelete());
    editing.meet("GET", EDITING_PATH, async () => {
      await wait(3000);

      return Response.json(DOCUMENT_GONE, { status: 404 });
    });

    network.session = (pathname) => {
      asked.push(pathname);

      return null;
    };

    await press(screen.getByRole("button", { name: "Delete" }));
    await pass(100);
    comeBackToTab();
    await pass(4000);
    expect(asked.filter((path) => path.includes("/media/"))).toEqual([]);
    expect(imageWindow()?.textContent).toContain(
      "We couldn’t check who is editing this image. Try again.",
    );
    expect(notices()).toEqual([]);
    expect(asksBeforeUnload()).toBe(true);
  });

  const deleteWithLateAnswer = async (
    answer: (serve: () => Response) => Response,
  ) => {
    const asked: string[] = [];

    editing.meet("GET", EDITING_PATH, async (serve) => {
      const older = answer(serve);
      await wait(5000);

      return older;
    });

    network.session = (pathname) => {
      asked.push(pathname);

      return null;
    };

    await press(imageDelete());
    await press(screen.getByRole("button", { name: "Delete" }));

    return () => asked.filter((path) => path.includes("/media/"));
  };

  const EDITED_BY_RIVER = {
    happens: () => river("media").types(),
    says: "river@example.org is editing this image.",
  };

  const DELETED = {
    happens: () => editing.remove("media", DOC),
    says: "This image is no longer here.",
  };

  const leaveAfter = async ({ happens, says }: typeof DELETED) => {
    const editor = await openDocument("media");
    await pass(3000);
    const mediaRequests = await deleteWithLateAnswer((serve) => serve());
    happens();
    comeBackToTab();
    await pass(1000);
    expect(noticeText()).toContain(says);
    await editor.leave();

    return { editor, mediaRequests };
  };

  it("deletes nothing when I leave an image that somebody else edits now", async () => {
    const { mediaRequests } = await leaveAfter(EDITED_BY_RIVER);
    await pass(5000);
    expect(mediaRequests()).toEqual([]);
    expect(router.push).not.toHaveBeenCalled();
  });

  it.each([EDITED_BY_RIVER, DELETED])(
    "deletes nothing and stays read-only when I come back before the late answer ($says)",
    async (change) => {
      const { editor, mediaRequests } = await leaveAfter(change);

      for (let look = 0; look < 3; look += 1) {
        editing.meet("GET", EDITING_PATH, never);
      }

      await editor.returnTo();
      await pass(5000);
      expect(mediaRequests()).toEqual([]);
      expect(noticeText()).toContain(change.says);
      expect(imageDelete().getAttribute("aria-disabled")).toBe("true");
      expect(router.push).not.toHaveBeenCalled();
    },
  );

  it("deletes nothing when somebody is in the image after all", async () => {
    const gone = () => Response.json(DOCUMENT_GONE, { status: 404 });
    await openDocument("media");
    await pass(3000);
    const mediaRequests = await deleteWithLateAnswer(gone);
    editing.meet("GET", EDITING_PATH, gone);
    comeBackToTab();
    await pass(1000);
    expect(noticeText()).toContain("This image is no longer here.");
    river("media").types();
    comeBackToTab();
    await pass(5000);
    expect(mediaRequests()).toEqual([]);
    expect(imageWindow()?.textContent).toContain(
      "Someone else is editing this image. Wait until they finish, then try again.",
    );
    expect(router.push).not.toHaveBeenCalled();
  });

  it("clears up after an image that somebody else deleted meanwhile", async () => {
    await openDocument("media");
    await pass(3000);
    await press(imageDelete());
    editing.remove("media", DOC);
    network.session = imageServer();

    for (const ms of [1000, 2000]) {
      editing.meet("GET", EDITING_PATH, async (serve) => {
        await wait(ms);

        return serve();
      });
    }

    comeBackToTab();
    await pass(100);
    await press(screen.getByRole("button", { name: "Delete" }));
    await pass(1200);
    expect(noticeText()).toContain("This image is no longer here.");
    expect(router.push).not.toHaveBeenCalled();
    await pass(1500);
    expect(router.push).toHaveBeenCalledExactlyOnceWith(IMAGES);
  });

  it("clears up after a deleted image when a newer look hears of it first", async () => {
    await openDocument("media");
    await pass(3000);
    await deleteWithLateAnswer((serve) => serve());
    editing.remove("media", DOC);
    network.session = imageServer();
    comeBackToTab();
    await pass(1000);
    expect(noticeText()).toContain("This image is no longer here.");
    expect(router.push).not.toHaveBeenCalled();
    await pass(5000);
    expect(router.push).toHaveBeenCalledExactlyOnceWith(IMAGES);
  });

  it("lets me try again when clearing up after a deleted image failed", async () => {
    await openDocument("media");
    await pass(3000);
    editing.remove("media", DOC);
    await deleteImage(serverError);
    await pass(1000);
    expect(noticeText()).toContain("This image is no longer here.");
    expect(field("alt").readOnly).toBe(true);
    expect(imageWindow()?.textContent).toContain(
      "Image deletion could not finish",
    );

    await press(screen.getByRole("button", { name: "Cancel" }));
    await pass(500);
    network.session = imageServer();
    await press(imageDelete());
    await press(screen.getByRole("button", { name: "Delete" }));
    await pass(1000);
    expect(router.push).toHaveBeenCalledExactlyOnceWith(IMAGES);
  });

  it.each([
    {
      happens: () => river("media").types(),
      isOff: true,
      says: "Someone else is editing this image. Wait until they finish, then try again.",
      when: "somebody is in the image after all",
    },
    {
      happens: () => editing.meet("GET", EDITING_PATH, serverError),
      isOff: false,
      says: "We couldn’t check who is editing this image. Try again.",
      when: "no answer comes",
    },
  ])(
    "deletes nothing on a second try when $when",
    async ({ happens, isOff, says }) => {
      await openDocument("media");
      await pass(3000);
      editing.meet("GET", EDITING_PATH, () =>
        Response.json(DOCUMENT_GONE, { status: 404 }),
      );
      await deleteImage(serverError);
      await pass(1000);
      expect(noticeText()).toContain("This image is no longer here.");

      const asked: string[] = [];
      network.session = (pathname) => {
        asked.push(pathname);

        return null;
      };

      happens();
      await press(screen.getByRole("button", { name: "Delete" }));
      await pass(1000);
      expect(asked.filter((path) => path.includes("/media/"))).toEqual([]);
      expect(imageWindow()?.textContent).toContain(says);
      expect(imageDelete().getAttribute("aria-disabled") === "true").toBe(
        isOff,
      );
      expect(router.push).not.toHaveBeenCalled();
    },
  );

  it.each([
    {
      says: "We don’t know yet whether the image was deleted. Check your connection, then try again.",
      stalls: "/api/cms/media/delete",
    },
    {
      says: "We could not confirm removal from the library. Try again.",
      stalls: "/media/remove",
    },
  ])(
    "lets me close the window when the answer of $stalls never ends",
    async ({ says, stalls }) => {
      const serve = imageServer();
      await typeWords("media");

      network.session = (pathname) =>
        pathname.endsWith(stalls) ? endless() : serve(pathname);

      await press(imageDelete());
      await press(screen.getByRole("button", { name: "Delete" }));
      await pass(31_000);
      expect(screen.getByRole("alertdialog").textContent).toContain(says);
      await press(screen.getByRole("button", { name: "Cancel" }));
      await pass(500);
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(router.push).not.toHaveBeenCalled();
    },
  );

  it("finishes when only the entry in the library is left", async () => {
    await openDocument("media");
    network.session = imageServer(serverError());
    await press(imageDelete());
    await press(screen.getByRole("button", { name: "Delete" }));
    await pass(1000);
    expect(screen.getByRole("alertdialog").textContent).toContain(
      "We could not confirm removal from the library. Try again.",
    );
    await press(screen.getByRole("button", { name: "Cancel" }));
    await pass(500);
    await press(screen.getByRole("button", { name: "Finish deletion" }));
    await press(screen.getByRole("button", { name: "Delete" }));
    await pass(1000);
    expect(router.push).toHaveBeenCalledExactlyOnceWith(IMAGES);
  });

  it("leaves my words unsaved when it fails", async () => {
    network.session = (pathname) =>
      pathname.endsWith("/api/cms/media/delete") ? serverError() : null;
    await typeWords("media");
    await press(imageDelete());
    await press(screen.getByRole("button", { name: "Delete" }));
    await pass(1000);
    expect(imageWindow()?.textContent).toContain(
      "Image deletion could not finish",
    );
    await press(screen.getByRole("button", { name: "Cancel" }));
    await pass(500);
    expect(asksBeforeUnload()).toBe(true);
    await save("media");
    expect(stored("media")).toBe("My words");
  });
});

describe("the keyboard in a window that closes by itself", () => {
  const moreOptions = () =>
    screen.getByRole("button", {
      hidden: true,
      name: "More options: Document",
    });

  beforeEach(() => {
    const shown = new DOMRect(0, 0, 1, 1);

    vi.spyOn(Element.prototype, "getClientRects").mockReturnValue(
      Object.assign([shown], { item: () => shown }),
    );
  });

  it.each(KINDS)("goes back to the menu of the %s", async (collection) => {
    await typeWords(collection);
    await askToDelete();
    expect(deleteWindow()?.contains(document.activeElement)).toBe(true);
    await closeDeleteWindow();
    expect(document.activeElement).toBe(moreOptions());
  });

  it.each(KINDS)(
    "goes to the notice when somebody takes the %s over",
    async (collection) => {
      await typeWords(collection);
      await askToDelete();
      expect(deleteWindow()?.contains(document.activeElement)).toBe(true);
      river(collection).takesOver();
      comeBackToTab();
      await pass(1500);
      expect(deleteWindow()).toBeNull();
      expect(document.activeElement).toBe(notices()[0]);
      expect(button("Take over editing")).toBeTruthy();
    },
  );

  it.each(KINDS)(
    "goes to the notice when the Delete of the %s is refused",
    async (collection) => {
      await typeWords(collection);
      await askToDelete();
      river(collection).takesOver();
      await confirmDelete();
      await pass(1500);
      expect(deleteWindow()).toBeNull();
      expect(document.activeElement).toBe(notices()[0]);
      expect(button("Take over editing")).toBeTruthy();
    },
  );
});
