// @vitest-environment jsdom

import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  closeStudio,
  connectStudio,
  DOC,
  failed,
  field,
  held,
  OPENED,
  openStudioEditor,
  pass,
  payloadForm,
  saved,
  savedTitles,
  type,
  typeUntilSaved,
} from "./web-studio-payload-editor";

const LOADED_AT = "x-asym-web-studio-loaded-at";
const FIRST_SAVE = "2026-12-01T08:01:00.000Z";
const COLLEAGUE = "2026-12-01T09:00:00.000Z";

let network: ReturnType<typeof connectStudio>;

beforeEach(() => {
  network = connectStudio();
});

afterEach(closeStudio);

const loadedTimes = () =>
  network.saves.map(({ headers }) => headers.get(LOADED_AT));

describe("FR-186: page data that arrives after the person typed", () => {
  it("keeps the typed text and saves it", async () => {
    const { pageDataArrives } = await openStudioEditor();
    type("title", "Mine");
    await pass(100);

    await pageDataArrives({});
    expect(field("title").value).toBe("Mine");
    expect(payloadForm().modified).toBe(true);

    await pass(4000);
    expect(savedTitles(network)).toEqual(["Mine"]);
    expect(loadedTimes()).toEqual([OPENED]);
    expect(payloadForm().modified).toBe(false);
  });

  it("keeps the typed text of a menu, which has no autosave", async () => {
    const { pageDataArrives } = await openStudioEditor({
      collection: "navigation",
    });

    type("label", "Mine");
    await pass(100);

    await pageDataArrives({});
    expect(field("label").value).toBe("Mine");
    expect(payloadForm().modified).toBe(true);
  });

  it("keeps the typed text when somebody saved a newer version, and never replaces that version", async () => {
    const { pageDataArrives } = await openStudioEditor();
    network.otherwise = failed(409, {
      errors: [
        {
          message: "Stale",
          data: {
            code: "stale_document",
            collection: "pages",
            id: DOC,
            loadedAt: OPENED,
            savedAt: COLLEAGUE,
          },
        },
      ],
    });
    type("title", "Mine");
    await pass(100);

    await pageDataArrives({
      updatedAt: COLLEAGUE,
      values: { title: "Theirs" },
    });
    expect(field("title").value).toBe("Mine");

    await pass(4000);
    expect(savedTitles(network)).toEqual(["Mine"]);
    expect(loadedTimes()).toEqual([OPENED]);
    expect(document.body.textContent).toContain(
      "Your changes are not being saved",
    );
    expect(field("title").value).toBe("Mine");
  });

  it("shows a newer version when nothing was typed, and saves from it", async () => {
    const { pageDataArrives } = await openStudioEditor();

    await pageDataArrives({
      updatedAt: COLLEAGUE,
      values: { title: "Theirs" },
    });
    expect(field("title").value).toBe("Theirs");

    await typeUntilSaved(network, "Theirs and mine");
    expect(loadedTimes()).toEqual([COLLEAGUE]);
  });

  it("keeps a save that is newer than the page data", async () => {
    const { pageDataArrives } = await openStudioEditor();
    await typeUntilSaved(network, "Mine");
    await pass(1000);
    expect(payloadForm().modified).toBe(false);

    await pageDataArrives({});
    expect(field("title").value).toBe("Mine");

    type("summary", "More");
    await pass(4000);
    expect(network.saves.at(-1)?.body).toMatchObject({
      summary: "More",
      title: "Mine",
    });
    expect(loadedTimes()).toEqual([OPENED, FIRST_SAVE]);
  });

  it.each([
    ["was only hidden", "leave"],
    ["was taken out and is built anew", "leaveForGood"],
  ] as const)(
    "shows the saved text when the person comes back, before new page data arrives, when the form %s",
    async (_name, leaving) => {
      const { pageDataArrives, returnTo, ...studio } = await openStudioEditor();
      await typeUntilSaved(network, "Mine");
      await pass(1000);

      await studio[leaving]();
      await returnTo();
      expect(field("title").value).toBe("Mine");
      expect(payloadForm().modified).toBe(false);

      type("summary", "More");
      await pass(100);
      await pageDataArrives({
        updatedAt: FIRST_SAVE,
        values: { title: "Mine" },
      });
      expect(field("summary").value).toBe("More");

      await pass(4000);
      expect(network.saves.at(-1)?.body).toMatchObject({
        summary: "More",
        title: "Mine",
      });
      expect(loadedTimes()).toEqual([OPENED, FIRST_SAVE]);
      expect(document.body.textContent).not.toContain(
        "Your changes are not being saved",
      );
    },
  );

  it("shows a newer version, not the text saved here, when somebody saved in between", async () => {
    const { leaveForGood, returnTo } = await openStudioEditor();
    await typeUntilSaved(network, "Mine");
    await pass(1000);

    await leaveForGood();
    await returnTo({ updatedAt: COLLEAGUE, values: { title: "Theirs" } });
    expect(field("title").value).toBe("Theirs");

    await typeUntilSaved(network, "Theirs and mine");
    expect(loadedTimes()).toEqual([OPENED, COLLEAGUE]);
  });

  it("takes the newer version once the person has undone the typed text", async () => {
    const { pageDataArrives } = await openStudioEditor();
    const theirs = { updatedAt: COLLEAGUE, values: { title: "Theirs" } };
    type("title", "Mine");
    await pass(100);
    await pageDataArrives(theirs);
    type("title", "The title");
    await pass(1500);
    expect(payloadForm().modified).toBe(false);

    await pageDataArrives({ ...theirs });
    expect(field("title").value).toBe("Theirs");

    await typeUntilSaved(network, "Theirs and mine");
    expect(loadedTimes()).toEqual([COLLEAGUE]);
  });

  it.each([
    ["without new page data", "leave", undefined],
    ["with new page data", "leave", {}],
    ["in a form built anew", "leaveForGood", undefined],
  ] as const)(
    "does not bring back text the person chose to leave, %s",
    async (_name, leaving, pageData) => {
      const { returnTo, ...studio } = await openStudioEditor();
      type("title", "Given up");
      await pass(100);

      await studio[leaving]();
      await returnTo(pageData);
      expect(field("title").value).toBe("The title");
      expect(payloadForm().modified).toBe(false);

      await pass(4000);
      expect(network.saves).toHaveLength(0);
    },
  );

  it("keeps the text of a save that was still being sent when the person left", async () => {
    const { leave, returnTo } = await openStudioEditor();
    const save = held();
    network.answers.push(save.answer);
    await typeUntilSaved(network, "Mine");

    await leave();
    await returnTo({});
    expect(field("title").value).toBe("Mine");

    save.release(saved);
    await pass(1000);
    expect(payloadForm().modified).toBe(false);

    type("summary", "More");
    await pass(4000);
    expect(network.saves.at(-1)?.body).toMatchObject({
      summary: "More",
      title: "Mine",
    });
    expect(loadedTimes()).toEqual([OPENED, FIRST_SAVE]);
  });

  it("does not save again only because page data arrived during a save", async () => {
    const { pageDataArrives } = await openStudioEditor();
    const save = held();
    network.answers.push(save.answer);
    await typeUntilSaved(network, "Mine");

    await pageDataArrives({ updatedAt: FIRST_SAVE, values: { title: "Mine" } });
    save.release(saved);
    await pass(6000);
    expect(savedTitles(network)).toEqual(["Mine"]);
    expect(payloadForm().modified).toBe(false);

    type("summary", "More");
    await pass(4000);
    expect(loadedTimes()).toEqual([OPENED, FIRST_SAVE]);
  });

  describe("on an image, whose saves are not checked by Core", () => {
    const reload = () =>
      screen.queryByRole("button", { name: "Reload document", hidden: true });

    it("keeps the typed text", async () => {
      const { pageDataArrives } = await openStudioEditor({
        collection: "media",
      });

      type("alt", "Mine");
      await pass(100);

      await pageDataArrives({});
      expect(field("alt").value).toBe("Mine");
      expect(payloadForm().modified).toBe(true);
      expect(reload()).toBeNull();
    });

    it("says that somebody saved a newer version, and shows it after Reload", async () => {
      const { pageDataArrives } = await openStudioEditor({
        collection: "media",
      });

      const theirs = { updatedAt: COLLEAGUE, values: { alt: "Theirs" } };
      type("alt", "Mine");
      await pass(100);

      await pageDataArrives(theirs);
      expect(field("alt").value).toBe("Mine");
      const button = reload();
      expect(button).not.toBeNull();

      if (button) {
        fireEvent.click(button);
      }

      await pass(100);
      await pageDataArrives({ ...theirs });
      expect(field("alt").value).toBe("Theirs");
      expect(payloadForm().modified).toBe(false);
      expect(reload()).toBeNull();
    });
  });
});
