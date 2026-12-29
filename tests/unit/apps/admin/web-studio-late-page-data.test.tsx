// @vitest-environment jsdom

import { act, fireEvent, screen } from "@testing-library/react";
import { useEffect, useEffectEvent, useReducer, useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useField } from "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js";
import { readSaveStatus } from "../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-save-status";

import {
  asksBeforeUnload,
  closeStudio,
  connectStudio,
  disconnected,
  DOC,
  failed,
  field,
  held,
  LEAVE_LINK,
  OPENED,
  openStudioEditor,
  pass,
  payloadForm,
  router,
  saved,
  savedTitles,
  SITE,
  state,
  TENANT,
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

const NOT_SAVED = "Your changes are not being saved";

const staleRefusal = (collection: "media" | "pages") => ({
  errors: [
    {
      message: "Stale",
      data: {
        code: "stale_document",
        collection,
        id: DOC,
        loadedAt: OPENED,
        savedAt: COLLEAGUE,
      },
    },
  ],
});

const loadedTimes = () =>
  network.saves.map(({ headers }) => headers.get(LOADED_AT));

async function leaveAnyway() {
  router.push.mockClear();
  fireEvent.click(screen.getByText("Another page"));
  await pass(300);
  fireEvent.click(
    screen.getByRole("button", { name: "Leave anyway", hidden: true }),
  );
  await pass(300);
  expect(router.push).toHaveBeenCalledWith(
    `${window.location.origin}${LEAVE_LINK}`,
  );
}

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
    network.otherwise = failed(409, staleRefusal("pages"));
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
    expect(document.body.textContent).toContain(NOT_SAVED);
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
      expect(document.body.textContent).not.toContain(NOT_SAVED);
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

  it.each([
    ["retry", "closed"],
    ["retry", "reopened"],
    ["autosave", "closed"],
    ["autosave", "reopened"],
    ["Save Draft", "closed"],
    ["Save Draft", "reopened"],
  ] as const)(
    "discards an abandoned edit queued by %s when the page is %s",
    async (kind, page) => {
      const { leaveForGood, returnTo } = await openStudioEditor();
      const slow = held();
      const sent = kind === "retry" ? ["Mine", "Mine"] : ["Mine"];

      if (kind === "retry") {
        network.answers.push(failed(503));
      }

      network.answers.push(slow.answer);
      await typeUntilSaved(network, "Mine");
      await pass(6500);

      if (kind === "Save Draft") {
        await leaveForGood();
        await returnTo({ updatedAt: FIRST_SAVE, values: { title: "Mine" } });
        type("title", "Left behind");
        await pass(100);
        fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
        await pass(500);
      } else {
        type("title", "Left behind");
        await pass(3000);
      }

      expect(readSaveStatus(`pages/${DOC}`)?.inFlight.size).toBe(
        kind === "retry" ? 2 : 1,
      );
      expect(savedTitles(network)).toEqual(sent);
      await leaveAnyway();
      await leaveForGood();

      const theirs = { updatedAt: COLLEAGUE, values: { title: "Theirs" } };

      if (page === "reopened") {
        await returnTo(theirs);
      }

      slow.release(saved);
      await pass(4000);
      expect(savedTitles(network)).toEqual(sent);

      if (page === "closed") {
        await returnTo(theirs);
      }

      expect(field("title").value).toBe("Theirs");
      await typeUntilSaved(network, "Theirs and mine");
      expect(savedTitles(network)).toEqual([...sent, "Theirs and mine"]);
      expect(loadedTimes().at(-1)).toBe(COLLEAGUE);
    },
  );

  it("keeps saving in a new editor after a late conflict from the previous one", async () => {
    const { leaveForGood, returnTo } = await openStudioEditor();
    const slow = held();
    network.answers.push(slow.answer);
    await typeUntilSaved(network, "Mine");
    await leaveForGood();
    await returnTo({ updatedAt: COLLEAGUE, values: { title: "Theirs" } });

    slow.release(failed(409, staleRefusal("pages")));
    await pass(500);
    expect(document.body.textContent).not.toContain(NOT_SAVED);
    await typeUntilSaved(network, "Theirs and mine");
    expect(savedTitles(network)).toEqual(["Mine", "Theirs and mine"]);
    expect(loadedTimes()).toEqual([OPENED, COLLEAGUE]);
  });

  it.each([
    ["before", "success", "once", saved, [["Newer", FIRST_SAVE]]],
    ["before", "failure", "once", failed(503), [["Mine", OPENED]]],
    ["after", "success", "once", saved, [["Newer", FIRST_SAVE]]],
    ["after", "failure", "once", failed(503), [["Mine", OPENED]]],
    ["before", "success", "twice", saved, [["Newer", FIRST_SAVE]]],
    ["after", "success", "twice", saved, [["Newer", FIRST_SAVE]]],
    ["before", "conflict", "twice", failed(409, staleRefusal("pages")), []],
    ["after", "conflict", "twice", failed(409, staleRefusal("pages")), []],
  ] as const)(
    "keeps queued text when the same editor returns %s a %s after being hidden %s",
    async (when, _reply, times, answer, next) => {
      const { leave, returnTo } = await openStudioEditor();
      const theirs = { updatedAt: COLLEAGUE, values: { title: "Theirs" } };
      const retry = held();
      network.answers.push(failed(503), retry.answer);
      await typeUntilSaved(network, "Mine");
      await pass(6500);
      type("title", "Newer");
      await pass(3000);

      if (times === "twice") {
        await leave();
        await returnTo(theirs);
        await pass(1500);
      }

      expect(field("title").value).toBe("Newer");
      await leave();

      if (when === "after") {
        retry.release(answer);
        await pass(4000);
      }

      expect(savedTitles(network)).toEqual(["Mine", "Mine"]);
      network.otherwise = failed(409, staleRefusal("pages"));
      await returnTo({ ...theirs });
      expect(field("title").value).toBe("Newer");

      if (when === "before") {
        retry.release(answer);
      }

      await pass(10_000);
      expect(savedTitles(network)).toEqual([
        "Mine",
        "Mine",
        ...next.map(([title]) => title),
      ]);
      expect(loadedTimes()).toEqual([
        OPENED,
        OPENED,
        ...next.map(([, loadedAt]) => loadedAt),
      ]);
      expect(field("title").value).toBe("Newer");
      expect(document.body.textContent).toContain(NOT_SAVED);
      expect(asksBeforeUnload()).toBe(true);
    },
  );

  it.each([
    [
      "drops",
      "a newer version took its place",
      { updatedAt: COLLEAGUE, values: { title: "Theirs" } },
      [["Again", COLLEAGUE]],
    ],
    [
      "asks about",
      "the page still shows the version it was sent from",
      {},
      [
        ["Mine", OPENED],
        ["Again", FIRST_SAVE],
      ],
    ],
  ] as const)(
    "%s a save without an answer when the person left it behind, came back, and %s",
    async (_what, _why, pageData, next) => {
      const { leave, returnTo } = await openStudioEditor();
      network.answers.push(disconnected);
      await typeUntilSaved(network, "Mine");
      await leaveAnyway();
      await leave();
      await returnTo(pageData);
      expect(field("title").value).toBe(
        "values" in pageData ? "Theirs" : "Mine",
      );

      await typeUntilSaved(network, "Again");
      await pass(1000);
      expect(savedTitles(network)).toEqual([
        "Mine",
        ...next.map(([title]) => title),
      ]);
      expect(loadedTimes()).toEqual([
        OPENED,
        ...next.map(([, loadedAt]) => loadedAt),
      ]);
      expect(document.body.textContent).not.toContain(NOT_SAVED);
    },
  );

  const SAVE_KEY = "x-asym-web-studio-save-key";

  const saveKeys = () =>
    network.saves.map(({ headers }) => headers.get(SAVE_KEY));

  it.each([
    ["once", 1, {}],
    ["twice", 2, {}],
    ["before new page data arrives", 1, undefined],
  ])(
    "keeps the words of an unanswered save when the person leaves and returns %s, and asks about it only once",
    async (_name, times, pageData) => {
      const { leave, returnTo } = await openStudioEditor({ autosaved: true });
      const retry = held();
      network.answers.push(disconnected, retry.answer);
      await typeUntilSaved(network, "Mine");

      for (let time = 0; time < times; time += 1) {
        await leaveAnyway();
        await leave();
        await returnTo(pageData);
      }

      expect(field("title").value).toBe("Mine");
      expect(payloadForm().modified).toBe(true);
      expect(state().badge).toBe("Not saved");
      expect(asksBeforeUnload()).toBe(true);
      await pass(3000);
      expect(savedTitles(network)).toEqual(["Mine", "Mine"]);
      expect(new Set(saveKeys()).size).toBe(1);
      retry.release(saved);
      await pass(60_000);
      expect(savedTitles(network)).toEqual(["Mine", "Mine"]);
      expect(field("title").value).toBe("Mine");
      expect(state().badge).toBe("Autosaved draft");
      expect(asksBeforeUnload()).toBe(false);
    },
  );

  it.each([
    ["before the person left", "Mine and more", null],
    ["after the return", "Mine", "Mine and more"],
  ] as const)(
    "sends words typed %s only after the unanswered save is confirmed",
    async (_when, left, typedLater) => {
      const { leave, returnTo } = await openStudioEditor();
      network.answers.push(disconnected);
      await typeUntilSaved(network, "Mine");
      type("title", left);
      await pass(100);
      await leaveAnyway();
      await leave();
      await returnTo({});
      expect(field("title").value).toBe(left);

      if (typedLater) {
        type("title", typedLater);
      }

      await pass(10_000);
      expect(savedTitles(network)).toEqual(["Mine", "Mine", "Mine and more"]);
      expect(loadedTimes()).toEqual([OPENED, OPENED, FIRST_SAVE]);
      expect(field("title").value).toBe("Mine and more");
      expect(asksBeforeUnload()).toBe(false);
    },
  );

  it("keeps the words of an unanswered save that followed a confirmed one, also when the page still shows the text from before both", async () => {
    const { leave, returnTo } = await openStudioEditor();
    await typeUntilSaved(network, "First");
    await pass(1000);
    network.answers.push(disconnected);
    await typeUntilSaved(network, "Second");
    await leaveAnyway();
    await leave();
    await returnTo({});
    expect(field("title").value).toBe("Second");
    await pass(60_000);
    expect(savedTitles(network)).toEqual(["First", "Second", "Second"]);
    expect(loadedTimes()).toEqual([OPENED, FIRST_SAVE, FIRST_SAVE]);
    expect(field("title").value).toBe("Second");
    expect(state().badge).toBe("Autosaved draft");
  });

  it.each([
    ["the person's own words", FIRST_SAVE, "Mine"],
    ["a colleague's words", COLLEAGUE, "Theirs"],
  ])(
    "shows %s and sends nothing when the page returns with a newer version",
    async (_whose, updatedAt, title) => {
      const { leave, returnTo } = await openStudioEditor();
      network.answers.push(disconnected);
      await typeUntilSaved(network, "Mine");
      await leaveAnyway();
      await leave();
      await returnTo({ updatedAt, values: { title } });
      expect(field("title").value).toBe(title);
      await pass(60_000);
      expect(savedTitles(network)).toEqual(["Mine"]);
      expect(payloadForm().modified).toBe(false);
      expect(state().badge).toBe("Draft saved");
    },
  );

  it.each([
    ["was lost before", false],
    ["gets lost after", true],
  ])(
    "keeps typed words and the original request when an answer %s a newer version arrives in the open editor",
    async (_when, isLate) => {
      const { pageDataArrives } = await openStudioEditor();
      const first = held();
      network.answers.push(isLate ? first.answer : disconnected);
      await typeUntilSaved(network, "Mine");
      await pageDataArrives({
        updatedAt: COLLEAGUE,
        values: { title: "Theirs" },
      });
      first.release(disconnected);
      expect(field("title").value).toBe("Mine");
      await pass(10_000);
      expect(savedTitles(network)).toEqual(["Mine", "Mine"]);
      expect(loadedTimes()).toEqual([OPENED, OPENED]);
      expect(new Set(saveKeys()).size).toBe(1);
      expect(field("title").value).toBe("Mine");
    },
  );

  it.each([
    ["menu", "navigation", "label"],
    ["media file", "media", "alt"],
  ] as const)(
    "lets the person save a %s again after returning to a save without an answer",
    async (_name, collection, name) => {
      const keys: (string | null)[] = [];
      const { fetch: send } = network;
      network.canPublish = true;
      network.session = (pathname) =>
        pathname.includes("/media/access/")
          ? Response.json({
              create: true,
              fields: true,
              read: true,
              update: true,
            })
          : null;
      window.fetch = async (input, init) => {
        if (
          !(input instanceof Request) ||
          input.method !== "PATCH" ||
          !input.url.includes(`/api/${collection}/${DOC}`)
        ) {
          return await send(input, init);
        }

        keys.push(input.headers.get(SAVE_KEY));

        if (keys.length === 1) {
          throw new TypeError("Failed to fetch");
        }

        return Response.json({
          doc: {
            ...payloadForm().getData(),
            id: DOC,
            site: SITE,
            tenant: TENANT,
            updatedAt: FIRST_SAVE,
          },
          message: "Updated successfully.",
        });
      };

      const { leave, returnTo } = await openStudioEditor({ collection });

      const save = () => {
        fireEvent.click(screen.getByRole("button", { name: "Save" }));
      };

      type(name, "Mine");
      await pass(200);
      save();
      await pass(500);
      await leave();
      await returnTo({});
      expect(field(name).value).toBe("Mine");
      expect(state().badge).toBe("Not saved");
      expect(asksBeforeUnload()).toBe(true);
      await pass(60_000);
      expect(keys).toHaveLength(1);

      save();
      await pass(60_000);
      expect(keys).toHaveLength(2);
      expect(keys[0]).toBeTruthy();
      expect(keys[1]).toBe(keys[0]);
      expect(field(name).value).toBe("Mine");
      expect(state().badge).toBe("Saved");
      expect(asksBeforeUnload()).toBe(false);

      const publish = screen.queryByRole("button", { name: "Publish" });
      expect(publish !== null).toBe(collection === "navigation");

      if (publish) {
        fireEvent.click(publish);
        await pass(500);
      }

      expect(document.body.textContent).not.toMatch(
        /confirm the save before publishing|save your latest draft/i,
      );
    },
  );

  async function queueAfterReturning() {
    const { leave, returnTo } = await openStudioEditor();
    const retry = held();
    network.answers.push(disconnected, retry.answer);
    await typeUntilSaved(network, "One");
    await pass(6500);
    await leaveAnyway();
    await leave();
    await returnTo({});
    type("title", "Two");

    await pass(3500);
    expect(savedTitles(network)).toEqual(["One", "One"]);

    return retry;
  }

  it.each([401, 403, 404, 409, 410, 413, 423])(
    "stops an autosave queued after returning when the earlier save gets a late %i",
    async (code) => {
      const retry = await queueAfterReturning();
      retry.release(failed(code));
      await pass(8000);
      expect(savedTitles(network)).toEqual(["One", "One"]);
      expect(field("title").value).toBe("Two");
    },
  );

  it.each([
    ["a lost answer", disconnected, 3500, 3000],
    [
      "a busy server",
      failed(503, undefined, { "retry-after": "90" }),
      89_500,
      1000,
    ],
  ] as const)(
    "waits after returning when the earlier save encounters %s",
    async (_cause, answer, wait, remaining) => {
      const retry = await queueAfterReturning();
      retry.release(answer);
      await pass(wait);
      expect(savedTitles(network)).toEqual(["One", "One"]);
      await pass(remaining);
      expect(savedTitles(network)).toEqual(["One", "One", "One", "Two"]);
      expect(loadedTimes().at(-1)).toBe(FIRST_SAVE);
    },
  );

  it("lets Save Draft through after returning even when the late answer stops autosave", async () => {
    const retry = await queueAfterReturning();

    await act(async () => {
      const manual = window.fetch(`/web-studio/api/pages/${DOC}?draft=true`, {
        method: "PATCH",
        body: JSON.stringify(payloadForm().getData()),
      });

      retry.release(failed(423));
      expect((await manual).ok).toBe(true);
    });

    expect(savedTitles(network)).toEqual(["One", "One", "Two"]);
  });

  it("uses the late success as the base for an autosave queued after returning", async () => {
    const retry = await queueAfterReturning();
    retry.release(saved);
    await pass(500);
    expect(savedTitles(network)).toEqual(["One", "One", "Two"]);
    expect(loadedTimes().at(-1)).toBe(FIRST_SAVE);
  });

  it("says that a save failed when the answer comes only after the person is back", async () => {
    const { leave, returnTo } = await openStudioEditor();
    const slow = held();
    network.answers.push(slow.answer);
    await typeUntilSaved(network, "Mine");
    await leave();
    await returnTo({});
    slow.release(failed(503));
    await pass(300);
    expect(state().badge).toBe("Not saved");
    await pass(6000);
    expect(savedTitles(network)).toEqual(["Mine", "Mine"]);
    expect(state().badge).toBe("Autosaved draft");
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

  it.each(["before", "after"])(
    "does not resubmit unchanged text when the same editor returns twice and its save finishes %s the second return",
    async (when) => {
      const { leave, returnTo } = await openStudioEditor();
      const save = held();
      network.answers.push(save.answer);
      await typeUntilSaved(network, "Mine");

      await leave();
      await returnTo({});
      await pass(1500);
      await leave();

      if (when === "before") {
        save.release(saved);
        await pass(1000);
      }

      await returnTo({});
      expect(field("title").value).toBe("Mine");

      if (when === "after") {
        save.release(saved);
      }

      await pass(5000);
      expect(savedTitles(network)).toEqual(["Mine"]);
      expect(payloadForm().modified).toBe(false);
      expect(asksBeforeUnload()).toBe(false);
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
      type("title", "Mine again");
      await pass(6000);
      expect(savedTitles(network)).toEqual(["Mine", "Mine", "Mine again"]);
      expect(loadedTimes()).toEqual([OPENED, OPENED, FIRST_SAVE]);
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

  describe("on an image, which has no autosave", () => {
    const isMedia = (pathname: string) => pathname.includes("/api/media/");

    const payloadsReload = () =>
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
    });

    it("says nothing about the person's own save while it is on its way", async () => {
      const { pageDataArrives } = await openStudioEditor({
        collection: "media",
      });

      const answer = Promise.withResolvers<Response>();

      const session = vi.fn((pathname: string) =>
        isMedia(pathname) ? answer.promise : null,
      );

      network.session = session;
      type("alt", "Mine");
      await pass(100);
      const sent = payloadForm().submit();
      await pass(100);
      expect(
        session.mock.calls.filter(([pathname]) => isMedia(pathname)),
      ).toHaveLength(1);

      await pageDataArrives({
        updatedAt: FIRST_SAVE,
        values: { alt: "Mine" },
      });
      expect(field("alt").value).toBe("Mine");
      expect(document.body.textContent).not.toContain(NOT_SAVED);

      answer.resolve(
        Response.json({
          doc: { id: DOC, alt: "Mine", updatedAt: FIRST_SAVE },
          message: "Updated successfully.",
        }),
      );
      await pass(1000);
      await sent;
      expect(document.body.textContent).not.toContain(NOT_SAVED);
      expect(payloadsReload()).toBeNull();
      expect(payloadForm().modified).toBe(false);
    });

    it("keeps the typed text when somebody saved a newer version, and never replaces that version", async () => {
      const { pageDataArrives } = await openStudioEditor({
        collection: "media",
      });

      const savedFrom: (string | null)[] = [];

      network.session = (pathname, headers) => {
        if (!isMedia(pathname)) {
          return null;
        }

        savedFrom.push(headers.get(LOADED_AT));

        return Response.json(staleRefusal("media"), { status: 409 });
      };

      type("alt", "Mine");
      await pass(100);

      await pageDataArrives({
        updatedAt: COLLEAGUE,
        values: { alt: "Theirs" },
      });
      expect(field("alt").value).toBe("Mine");
      expect(payloadsReload()).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await pass(1000);
      expect(savedFrom).toEqual([OPENED]);
      expect(document.body.textContent).toContain(NOT_SAVED);
      expect(field("alt").value).toBe("Mine");
    });
  });
});
