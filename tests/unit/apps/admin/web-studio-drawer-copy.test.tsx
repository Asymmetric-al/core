// @vitest-environment jsdom

import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  closeStudio,
  connectStudio,
  formStatePace,
  held,
  openStudioEditor,
  PageLink,
  pass,
  payloadForm,
  saved,
  serverFunctions,
  toasts,
} from "./web-studio-payload-editor";

const ORIGINAL = "22222222-2222-4222-8222-222222222222";
const COPY = "22222222-2222-4222-8222-222222222223";

let network: ReturnType<typeof connectStudio>;

beforeEach(() => {
  network = connectStudio();
});

afterEach(closeStudio);

async function openInDrawer(id?: string) {
  await openStudioEditor({
    summaryField: <PageLink id={id} name="Open page" />,
  });
  fireEvent.click(screen.getByRole("button", { name: "Open page" }));
  await pass(500);

  return within(screen.getByRole("dialog"));
}

async function typeInDrawer(title: string) {
  act(() => {
    payloadForm().dispatchFields({
      type: "UPDATE",
      path: "title",
      value: title,
    });
    payloadForm().setModified(true);
  });
  await pass(2500);
}

async function duplicate() {
  await act(async () => {
    payloadForm().setModified(false);
    await payloadForm().onDuplicate?.({ doc: { id: COPY } });
  });
  await pass(500);
  expect(payloadForm().getField("title").value).toBe("The title");
}

const savesOf = (id: string) =>
  network.saves
    .filter(({ url }) => url.includes(`/pages/${id}?`))
    .map(({ body }) => body.title);

describe("a copy that takes the original's place in a drawer", () => {
  it("saves to its own address when the original's save finishes late", async () => {
    await openInDrawer(ORIGINAL);
    const slow = held();
    network.answers.push(slow.answer);
    await typeInDrawer("Original");
    expect(savesOf(ORIGINAL)).toEqual(["Original"]);
    formStatePace.ms = 10_000;
    slow.release(saved);
    await pass(250);
    formStatePace.ms = 0;

    await duplicate();
    await pass(10_000);
    await typeInDrawer("Copy");
    await pass(10_000);

    expect(savesOf(ORIGINAL)).toEqual(["Original"]);
    expect(savesOf(COPY)).toEqual(["Copy"]);
    expect(toasts()).toEqual([]);
  });

  it("keeps its text out of a save that the original had waiting", async () => {
    await openInDrawer(ORIGINAL);
    const slow = held();
    network.answers.push(slow.answer);
    await typeInDrawer("First");
    await typeInDrawer("Second");
    expect(savesOf(ORIGINAL)).toEqual(["First"]);

    await duplicate();
    slow.release(saved);
    await pass(10_000);

    expect(savesOf(ORIGINAL)).toEqual(["First"]);
    expect(savesOf(COPY)).toEqual([]);
  });

  it("takes the keyboard to its own name", async () => {
    const drawer = await openInDrawer(ORIGINAL);
    const before = drawer.getByRole("button", { name: "Save Draft" });
    before.focus();

    await duplicate();

    expect(before.isConnected).toBe(false);
    expect(document.activeElement).toBe(
      drawer.getByRole("heading", { level: 1, name: "The title" }),
    );
  });
});

describe("a new page in a drawer", () => {
  it("stays the same editor, with the keyboard where it was, once it is saved", async () => {
    const drawer = await openInDrawer();
    const title = drawer.getByRole("textbox", { name: /^Title/ });
    title.focus();
    fireEvent.change(title, { target: { value: "The title" } });
    network.answers.push((save) =>
      saved({ ...save, url: `${save.url}/${COPY}` }),
    );
    fireEvent.click(drawer.getByRole("button", { name: "Save Draft" }));
    await pass(1000);

    expect(
      serverFunctions.filter(({ name }) => name === "render-document"),
    ).toMatchObject([{ args: {} }, { args: { docID: COPY } }]);
    expect(document.activeElement).toBe(title);
    expect(toasts()).toEqual(["Updated successfully."]);
  });
});
