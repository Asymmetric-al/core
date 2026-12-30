// @vitest-environment jsdom

import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import {
  asksBeforeUnload,
  closeStudio,
  connectStudio,
  failed,
  field,
  openStudioEditor,
  pass,
  savedTitles,
  sessionDeadlines,
  type,
  typeUntilSaved,
} from "./web-studio-payload-editor";

import type { JSDOM } from "jsdom";

declare const jsdom: JSDOM;

const setCookie = (text: string) =>
  jsdom.cookieJar.setCookieSync(`${text}; path=/`, document.URL);

afterEach(closeStudio);

test("FR-170: wipes the page of an expired session for another person, and nothing of it is sent", async () => {
  const network = connectStudio();

  network.session = (pathname) => {
    if (pathname === "/api/assignment") {
      return Response.json({ isTenantAdmin: false, state: "live" });
    }

    return pathname === "/api/auth/activity"
      ? Response.json(sessionDeadlines())
      : null;
  };

  setCookie("asym-session=session-1");
  await openStudioEditor({ sessionSignal: "session-1" });
  network.answers.push(failed(503));
  await typeUntilSaved(network, "One");
  type("title", "Typed in the wait");
  await pass(1000);

  network.session = () => {
    setCookie(`asym-session-end=expired.session-1.${Date.now()}`);

    return Response.json(
      { code: "SESSION_EXPIRED", error: "Sign in again." },
      { status: 401 },
    );
  };

  await pass(4000);
  expect(asksBeforeUnload()).toBe(true);
  expect(screen.getByRole("link", { name: "Sign in again" })).toBeTruthy();
  expect(field("title").value).toBe("Typed in the wait");

  network.session = () =>
    Response.json(
      { error: "Unauthorized" },
      { headers: { "x-asym-scope-refused": "not_owned" }, status: 401 },
    );
  setCookie("asym-session=session-2");
  act(() => {
    fireEvent.focus(window);
  });
  await pass(2000);
  expect(document.querySelector('input[name="title"]')).toBeNull();
  expect(document.body.innerHTML).not.toContain("Typed in the wait");
  await pass(10 * 60_000);
  expect(savedTitles(network)).toEqual(["One"]);
  expect(
    JSON.stringify([
      Object.entries(window.localStorage),
      Object.entries(window.sessionStorage),
    ]),
  ).not.toContain("Typed in the wait");
});
