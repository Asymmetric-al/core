import { fireEvent, within } from "@testing-library/react";

import { pass, type } from "./web-studio-payload-editor";
import { KIND, openDocument, press, sent } from "./web-studio-takeover";

import type { EditedCollection } from "./web-studio-editing-server";

export const wait = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

export const never = () => Promise.withResolvers<Response>().promise;

export const endless = () => new Response(new ReadableStream());

export const serverError = () => new Response(null, { status: 500 });

export const deletes = (collection: EditedCollection) =>
  sent("DELETE", `/api/${collection}/`);

export const deleteItem = (place: HTMLElement = document.body) =>
  within(place).getByRole("menuitem", { hidden: true, name: "Delete" });

export const deleteWindow = () =>
  document.querySelector<HTMLElement>('dialog[open][role="alertdialog"]');

export async function askToDelete(place: HTMLElement = document.body) {
  await press(
    within(place).getByRole("button", {
      hidden: true,
      name: "More options: Document",
    }),
  );
  await press(deleteItem(place));
  await pass(500);
}

export async function confirmDelete() {
  const open = deleteWindow();

  if (!open) {
    throw new Error("No window asks before deleting");
  }

  await press(
    within(open).getByRole("button", { hidden: true, name: "Confirm" }),
  );
}

export async function closeDeleteWindow() {
  fireEvent.keyDown(document.activeElement ?? document.body, {
    code: "Escape",
    key: "Escape",
    keyCode: 27,
  });
  await pass(300);

  if (deleteWindow()) {
    throw new Error("The window that asks before deleting stays open");
  }
}

export async function typeWords(collection: EditedCollection) {
  await openDocument(collection);
  type(KIND[collection].text, "My words");
  await pass(700);
}
