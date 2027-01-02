// @vitest-environment jsdom

import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { observeAnnouncements } from "../../../e2e/helpers/web-studio-announcements";
import {
  closeStudio,
  connectStudio,
  disconnected,
  DOC,
  failed,
  held,
  OPENED,
  openStudioEditor,
  pass,
  saved,
  type,
} from "./web-studio-payload-editor";

afterEach(closeStudio);

const notice = () =>
  screen.queryByText(/This page is for a website that isn't open now/, {
    selector: "[data-slot='alert-title']",
  });

type Network = ReturnType<typeof connectStudio>;

const refused = failed(409, undefined, {
  "x-asym-web-studio-refusal": "site_mismatch",
});

async function refuseSave(network: Network) {
  network.answers.push(refused);
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await pass(1500);
}

async function refuseFormCheck(network: Network) {
  network.session = (_pathname, headers) =>
    headers.has("next-action")
      ? new Response(
          '1:E{"digest":"ASYM_WEB_STUDIO_REFUSAL;site_mismatch"}\n',
          { status: 500 },
        )
      : null;

  await act(async () => {
    await window.fetch(window.location.pathname, {
      method: "POST",
      headers: { "next-action": "form-state" },
    });
  });
  await pass(100);
  network.session = () => null;
}

async function keepForm() {
  fireEvent.click(screen.getByRole("button", { name: "Keep form open" }));
  await pass(100);
  expect(notice()).toBeTruthy();
}

test("an overlapping form check cancels menu advice even though the failed save has no refusal", async () => {
  const network = connectStudio();
  await openStudioEditor({ collection: "navigation" });
  type("label", "Main");
  network.answers.push(disconnected);
  const heard = observeAnnouncements();
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await pass(40);
  expect(network.saves).toHaveLength(1);
  await refuseFormCheck(network);
  await pass(1500);
  heard.disconnect();
  expect(heard.messages).toEqual([
    expect.stringContaining("a website that isn't open now"),
  ]);
  await keepForm();
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await pass(1500);
  expect(notice()).toBeNull();
});

test.each([
  { collection: "pages", name: "title", save: "Save Draft" },
  { collection: "navigation", name: "label", save: "Save" },
  { collection: "navigation", name: "label", save: "Save", isNew: true },
  { collection: "forms", name: "title", save: "Save", isNew: true },
] as const)(
  "a confirmed save clears a refused form check: $collection, new: $isNew",
  async ({ collection, name, save, ...options }) => {
    const network = connectStudio();
    await openStudioEditor({ collection, ...options });
    type(name, "Main");
    await pass(200);
    await refuseFormCheck(network);
    await keepForm();

    fireEvent.click(screen.getByRole("button", { name: save }));
    await pass(3000);
    expect(network.saves.map(({ body }) => body[name])).toEqual(["Main"]);
    expect(notice()).toBeNull();
    expect(screen.queryByRole("button", { name: /^Reload/ })).toBeNull();
  },
);

test.each([
  ["a form check", "on screen", refuseFormCheck],
  ["a form check", "left", refuseFormCheck],
  ["its own save", "on screen", refuseSave],
  ["its own save", "left", refuseSave],
])(
  "a confirmed save ends the refusal of %s while the menu is %s",
  async (_refused, place, refuse) => {
    const network = connectStudio();

    const { leave, returnTo } = await openStudioEditor({
      collection: "navigation",
    });

    type("label", "Main");
    await pass(200);
    await refuse(network);
    await keepForm();

    const { answer, release } = held();
    network.answers.push(answer);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await pass(500);

    if (place === "left") {
      await leave();
    }

    release(saved);
    await pass(1500);
    await returnTo();
    expect(network.saves.at(-1)?.body.label).toBe("Main");
    expect(notice()).toBeNull();
  },
);

test.each([
  {
    outcome: "invalid",
    notices: 0,
    error: {
      message: "The following field is invalid: Label",
      name: "ValidationError",
      data: { errors: [{ message: "Choose another label.", path: "label" }] },
    },
    status: 400,
  },
  {
    outcome: "overtaken",
    notices: 1,
    error: {
      message: "Somebody else saved this menu.",
      data: {
        code: "stale_document",
        collection: "navigation",
        id: DOC,
        loadedAt: OPENED,
        savedAt: "2026-12-01T08:05:00.000Z",
      },
    },
    status: 409,
  },
])(
  "a save answered as $outcome replaces the refusal of the one before",
  async ({ error, notices, status }) => {
    const network = connectStudio();
    await openStudioEditor({ collection: "navigation" });
    type("label", "Main");
    await pass(200);
    await refuseSave(network);
    await keepForm();

    network.answers.push(failed(status, { errors: [error] }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await pass(1500);
    expect(notice()).toBeNull();
    expect(
      screen.queryAllByText("Your changes are not being saved"),
    ).toHaveLength(notices);
  },
);

test("a save refused after the menu was left is told on its return", async () => {
  const network = connectStudio();

  const { leave, returnTo } = await openStudioEditor({
    collection: "navigation",
  });

  const { answer, release } = held();
  type("label", "Main");
  await pass(200);
  network.answers.push(answer);
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await pass(500);
  await leave();
  release(refused);
  await pass(1500);
  expect(notice()).toBeNull();

  await returnTo();
  expect(notice()).toBeTruthy();
});

test("the notice leaves with its editor and returns with the kept form", async () => {
  const network = connectStudio();

  const { leave, leaveForGood, returnTo } = await openStudioEditor({
    collection: "navigation",
  });

  type("label", "Main");
  await pass(200);
  network.answers.push(refused);
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await pass(1500);
  await keepForm();

  await leave();
  expect(notice()).toBeNull();
  await returnTo();
  expect(notice()).toBeTruthy();
  await leaveForGood();
  expect(notice()).toBeNull();
  await returnTo();
  expect(notice()).toBeNull();
});
