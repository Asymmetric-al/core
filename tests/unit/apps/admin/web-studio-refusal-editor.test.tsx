// @vitest-environment jsdom

import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import {
  closeStudio,
  connectStudio,
  failed,
  openStudioEditor,
  pass,
  type,
} from "./web-studio-payload-editor";

afterEach(closeStudio);

const notice = () =>
  screen.queryByText(/This page is for a website that isn't open now/, {
    selector: "[data-slot='alert-title']",
  });

type Network = ReturnType<typeof connectStudio>;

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

test("the notice leaves with its editor and returns with the kept form", async () => {
  const network = connectStudio();

  const { leave, leaveForGood, returnTo } = await openStudioEditor({
    collection: "navigation",
  });

  type("label", "Main");
  await pass(200);
  network.answers.push(
    failed(409, undefined, { "x-asym-web-studio-refusal": "site_mismatch" }),
  );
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
