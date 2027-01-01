// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, test } from "vitest";

import { NoGiftsHere } from "../../../../apps/donor/app/(public)/(solid)/[[...cmsSlug]]/no-gifts-here";

const PLACE_STILL_MARKED = `
  .hidden { display: none; }
  #support-our-ministry .group-target\\:block { display: block; }
`;

const sentence = () =>
  screen.queryByRole("heading", { name: "Support our ministry" });

let place: HTMLElement;

beforeEach(() => {
  document.head.innerHTML = `<style>${PLACE_STILL_MARKED}</style>`;
  place = document.createElement("div");
  place.id = "support-our-ministry";
  place.innerHTML = renderToString(<NoGiftsHere />);
  place.scrollIntoView = () => undefined;
  document.body.append(place);
});

afterEach(() => {
  cleanup();
  document.head.replaceChildren();
  document.body.replaceChildren();
  window.history.replaceState(null, "", "/");
});

test("AL-1356: the sentence about gifts shows before the page's own code runs and stays for a visitor who asked for it", () => {
  window.history.replaceState(null, "", "/#support-our-ministry");
  expect(sentence()).not.toBeNull();

  render(<NoGiftsHere />, { container: place, hydrate: true });
  expect(sentence()).not.toBeNull();
});

test("AL-1356: the sentence goes once the visitor is back on the plain home page, also in a browser that still marks the place", () => {
  expect(sentence()).not.toBeNull();

  render(<NoGiftsHere />, { container: place, hydrate: true });
  expect(sentence()).toBeNull();
});
