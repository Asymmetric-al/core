// @vitest-environment jsdom

import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { WEB_STUDIO_SAVE_KEY_HEADER } from "../../../../apps/admin/src/cms/save-key";
import {
  closeStudio,
  connectStudio,
  disconnected,
  DOC,
  field,
  openStudioEditor,
  PageLink,
  pass,
  saved,
  savedTitles,
  state,
  type,
} from "./web-studio-payload-editor";

const OTHER_PAGE = "00000000-0000-4000-8000-00000000000b";

let network: ReturnType<typeof connectStudio>;

async function press(name: string, place = within(document.body)) {
  fireEvent.click(place.getByRole("button", { name }));
  await pass(1000);
}

function topWindow() {
  const windows = screen.getAllByRole("dialog");
  const top = windows.at(-1);

  if (!top) {
    throw new TypeError("No window is open");
  }

  return within(top);
}

function expectNoSecondEditor(place: ReturnType<typeof topWindow>) {
  expect(place.queryByRole("textbox")).toBeNull();
  expect(place.queryByRole("button", { name: /publish|save/i })).toBeNull();
}

beforeEach(() => {
  network = connectStudio();
});

afterEach(closeStudio);

describe("FR-143: a page is open for editing once in a tab", () => {
  it("names the page that is open already, and leaves its lost save alone", async () => {
    await openStudioEditor({
      summaryField: <PageLink id={DOC} name="A link to this page" />,
    });

    network.answers.push(disconnected);
    type("title", "Newer words");
    await pass(2500);

    expect(savedTitles(network)).toEqual(["Newer words"]);

    const held = state();
    await press("A link to this page");
    const drawer = topWindow();

    expect(
      drawer.getByRole("heading", { name: "“The title” is already open" }),
    ).toBeTruthy();

    expectNoSecondEditor(drawer);
    expect(state()).toEqual(held);
    await pass(60_000);

    expect(new Set(savedTitles(network))).toEqual(new Set(["Newer words"]));

    await press("Close window", drawer);

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(field("title").value).toBe("Newer words");
  });

  it("opens another page, and from there doesn't open the first one again", async () => {
    await openStudioEditor({
      summaryField: <PageLink id={OTHER_PAGE} name="A link to another page" />,
    });

    await press("A link to another page");
    const other = topWindow();

    expect(other.getAllByRole("textbox").length).toBeGreaterThan(0);

    await press("Back to the first page", other);
    const again = topWindow();

    expect(
      again.getByRole("heading", { name: "“The title” is already open" }),
    ).toBeTruthy();

    expectNoSecondEditor(again);
  });

  it("counts a page as open from the answer to its first save", async () => {
    await openStudioEditor({
      isNew: true,
      summaryField: <PageLink id={DOC} name="A link to this page" />,
    });

    type("title", "A new page");
    await press("Save Draft");
    network.answers.push(disconnected);
    type("title", "Newer words");
    await pass(4000);

    expect(savedTitles(network)).toEqual(["A new page", "Newer words"]);

    const held = state();
    await press("A link to this page");
    const drawer = topWindow();

    expect(
      drawer.getByRole("heading", { name: "“The title” is already open" }),
    ).toBeTruthy();

    expectNoSecondEditor(drawer);
    expect(state()).toEqual(held);
  });

  it.each([
    ["the first", DOC],
    ["the second", OTHER_PAGE],
  ])(
    "stays the only editor of a page that was saved as two, for %s of them",
    async (_which, id) => {
      await openStudioEditor({
        dataId: OTHER_PAGE,
        summaryField: <PageLink id={id} name="A link to one of them" />,
      });

      await press("A link to one of them");
      const drawer = topWindow();

      expect(
        drawer.getByRole("heading", { name: "“The title” is already open" }),
      ).toBeTruthy();

      expectNoSecondEditor(drawer);
    },
  );

  it("lets a second new page wait, and keeps the first one's unanswered save", async () => {
    await openStudioEditor({
      isNew: true,
      summaryField: <PageLink name="Add another page" />,
    });

    network.otherwise = disconnected;
    type("title", "The first page");
    await press("Save Draft");
    await pass(25_000);

    const [first] = network.saves;
    const key = first?.headers.get(WEB_STUDIO_SAVE_KEY_HEADER);

    expect(key).toBeTruthy();

    await press("Add another page");
    const drawer = topWindow();

    expect(
      drawer.getByRole("heading", { name: "Save the new page first" }),
    ).toBeTruthy();

    expectNoSecondEditor(drawer);
    await press("Close window", drawer);

    network.otherwise = saved;
    await press("Save Draft");

    const last = network.saves.at(-1);

    expect(last?.method).toBe("POST");
    expect(last?.headers.get(WEB_STUDIO_SAVE_KEY_HEADER)).toBe(key);
  });

  it("takes the unanswered save of a page that didn't load again with it when it goes", async () => {
    await openStudioEditor({
      isNew: true,
      summaryField: <PageLink name="Add another page" />,
    });

    type("title", "The first page");
    await press("Save Draft");
    network.otherwise = disconnected;
    type("title", "The first page, saved again");
    await press("Save Draft");
    await pass(25_000);

    const lost = network.saves.findLast(({ method }) => method === "POST");

    expect(lost?.body.title).toBe("The first page, saved again");

    await press("Add another page");
    const drawer = topWindow();

    expect(
      drawer.getByRole("heading", { name: "The new page hasn’t opened yet" }),
    ).toBeTruthy();

    expect(
      drawer.getByRole("button", {
        name: "Close window",
        description:
          "It was created. Close this window and wait for it to open. If it doesn’t, copy anything you added since, then open it from Pages. Don’t save it here again.",
      }),
    ).toBeTruthy();

    expectNoSecondEditor(drawer);
    cleanup();
    network.otherwise = saved;
    const before = network.saves.length;
    await openStudioEditor({ isNew: true });
    type("title", "The next page");
    await press("Save Draft");
    const [next, ...more] = network.saves.slice(before);

    expect(next?.method).toBe("POST");
    expect(next?.body.title).toBe("The next page");

    expect(next?.headers.get(WEB_STUDIO_SAVE_KEY_HEADER)).not.toBe(
      lost?.headers.get(WEB_STUDIO_SAVE_KEY_HEADER),
    );

    expect(more).toEqual([]);
  });
});
