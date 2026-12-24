// @vitest-environment jsdom

import { fireEvent, screen } from "@testing-library/react";
import { useEffect, useEffectEvent, useReducer, useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useField } from "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js";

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

function RichTextStandIn() {
  const { initialValue, setValue, value } = useField<string>({
    path: "summary",
  });

  const [drawing, drawAnew] = useReducer((count: number) => count + 1, 0);
  const seen = useRef({ initialValue, value });

  const follow = useEffectEvent(() => {
    const isOtherText = seen.current.value !== value;
    seen.current = { initialValue, value };

    if (isOtherText) {
      drawAnew();
    }
  });

  useEffect(() => {
    if (!Object.is(initialValue, seen.current.initialValue)) {
      follow();
    }
  }, [initialValue]);

  return (
    <textarea
      key={drawing}
      aria-label="Rich text"
      defaultValue={value}
      onChange={(event) => {
        const text = event.target.value;

        setTimeout(() => {
          seen.current = { ...seen.current, value: text };
          setValue(text);
        }, 500);
      }}
    />
  );
}

const richText = () =>
  screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Rich text" });

const typeRichText = (text: string) => {
  fireEvent.change(richText(), { target: { value: text } });
};

describe("FR-186: page data that arrives after the person typed", () => {
  it("keeps the typed text and saves it", async () => {
    const { pageDataArrives } = await openStudioEditor();
    type("title", "Mine");
    await pass(100);

    await pageDataArrives({});
    expect(field("title").value).toBe("Mine");
    expect(payloadForm().modified).toBe(true);
    expect(payloadForm().getField("title")).toMatchObject({
      initialValue: "The title",
      value: "Mine",
    });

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

  it("shows the saved rich text too, whose editor draws anew only for another first value", async () => {
    const { leaveForGood, pageDataArrives, returnTo } = await openStudioEditor({
      summaryField: <RichTextStandIn />,
    });

    typeRichText("Mine");
    await pass(4000);
    expect(network.saves.at(-1)?.body).toMatchObject({ summary: "Mine" });

    await leaveForGood();
    await returnTo();
    expect(richText().value).toBe("Mine");

    const shown = richText();
    typeRichText(`${shown.value} and more`);
    await pass(1000);
    await pageDataArrives({
      updatedAt: FIRST_SAVE,
      values: { summary: "Mine" },
    });
    expect(richText()).toBe(shown);
    expect(shown.value).toBe("Mine and more");

    await pass(4000);
    expect(network.saves.at(-1)?.body).toMatchObject({
      summary: "Mine and more",
    });
  });

  it("never draws rich text anew while the person types in it", async () => {
    const { pageDataArrives } = await openStudioEditor({
      summaryField: <RichTextStandIn />,
    });

    const shown = richText();
    typeRichText("Mine");
    await pass(1000);
    typeRichText("Mine and more");
    await pageDataArrives({});
    expect(richText()).toBe(shown);

    await pass(4000);
    expect(shown.value).toBe("Mine and more");
    expect(network.saves.at(-1)?.body).toMatchObject({
      summary: "Mine and more",
    });
  });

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

  it("shows the newer version that arrived before the person left, and saves from it", async () => {
    const { leaveForGood, pageDataArrives, returnTo } =
      await openStudioEditor();

    await pageDataArrives({
      updatedAt: COLLEAGUE,
      values: { title: "Theirs" },
    });
    await leaveForGood();
    await returnTo({});
    expect(field("title").value).toBe("Theirs");

    await typeUntilSaved(network, "Theirs and mine");
    expect(loadedTimes()).toEqual([COLLEAGUE]);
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

  it.each(["as the person comes back", "while the person is away"])(
    "never takes a newer version that arrives %s for the one that text was typed on",
    async (arrives) => {
      const { leave, pageDataArrives, returnTo } = await openStudioEditor();
      const theirs = { updatedAt: COLLEAGUE, values: { title: "Theirs" } };
      const save = held();
      network.answers.push(save.answer);
      await typeUntilSaved(network, "Mine");

      await leave();

      if (arrives === "while the person is away") {
        await pageDataArrives(theirs);
      }

      await returnTo(theirs);
      expect(field("title").value).toBe("Mine");

      save.release(failed(500));
      await pass(1000);
      await typeUntilSaved(network, "Mine again");
      expect(loadedTimes()).toEqual([OPENED, OPENED]);
    },
  );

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

    it("says nothing about the person's own save while it is on its way", async () => {
      const { pageDataArrives } = await openStudioEditor({
        collection: "media",
      });

      const answer = Promise.withResolvers<Response>();
      const isMedia = (pathname: string) => pathname.includes("/api/media/");

      const session = vi.fn((pathname: string) =>
        isMedia(pathname) ? answer.promise : null,
      );

      network.session = session;
      type("alt", "Mine");
      await pass(100);
      const sent = payloadForm().submit();
      await pass(100);
      expect(session.mock.calls.flat().filter(isMedia)).toHaveLength(1);

      await pageDataArrives({
        updatedAt: FIRST_SAVE,
        values: { alt: "Mine" },
      });
      expect(field("alt").value).toBe("Mine");
      expect(reload()).toBeNull();

      answer.resolve(
        Response.json({
          doc: { id: DOC, alt: "Mine", updatedAt: FIRST_SAVE },
          message: "Updated successfully.",
        }),
      );
      await pass(1000);
      await sent;
      expect(reload()).toBeNull();
      expect(payloadForm().modified).toBe(false);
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
