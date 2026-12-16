// @vitest-environment jsdom
import type { JSDOM } from "jsdom";
import { act } from "react";
import { hydrateRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

declare const jsdom: JSDOM;

const reloadDocument = vi.fn();

const SIGNAL = "asym-session";
const SERVER_SIGNAL = "session-a-signal-000001";

function page() {
  return <main>the chooser of the first person</main>;
}

let root: Root | null = null;
let container: HTMLDivElement;

beforeEach(() => {
  reloadDocument.mockReset();
  vi.stubGlobal("location", {
    origin: document.location.origin,
    protocol: document.location.protocol,
    host: document.location.host,
    hostname: document.location.hostname,
    search: document.location.search,
    hash: document.location.hash,
    get href() {
      return document.location.href;
    },
    get pathname() {
      return document.location.pathname;
    },
    reload: reloadDocument,
  });
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/choose-organization");
  container = document.createElement("div");
  document.body.append(container);
});

afterEach(() => {
  vi.unstubAllGlobals();
  act(() => root?.unmount());
  root = null;
  container.remove();
  jsdom.cookieJar.setCookieSync(`${SIGNAL}=; max-age=0; path=/`, document.URL);
  window.history.replaceState(null, "", "/");
});

describe("AL-2671 N6 tie-off, item 9: the retirement notice is chosen after hydration", () => {
  it("a tab that hydrates after another tab's sign-out removed the cookie hydrates the server's page, then shows the notice", async () => {
    vi.resetModules();

    const { SessionDocument } =
      await import("../../../../packages/database/document-scope");

    container.innerHTML = renderToString(page());
    jsdom.cookieJar.setCookieSync(
      `${SIGNAL}=; max-age=0; path=/`,
      document.URL,
    );
    const recoverable = vi.fn<() => void>();

    const consoleError = vi.spyOn(console, "error").mockReturnValue(undefined);

    try {
      await act(async () => {
        root = hydrateRoot(
          container,
          <SessionDocument signal={SERVER_SIGNAL}>{page()}</SessionDocument>,
          { onRecoverableError: recoverable },
        );
      });
      expect(recoverable).not.toHaveBeenCalled();
      expect(
        consoleError.mock.calls.filter((call) =>
          /hydrat/i.test(call.map(String).join(" ")),
        ),
      ).toEqual([]);
      expect(container.textContent).not.toContain(
        "the chooser of the first person",
      );
      expect(container.querySelector('[role="status"]')).not.toBeNull();
    } finally {
      consoleError.mockRestore();
    }
  });

  it("a tab whose cookie still names the server's session hydrates and keeps the page", async () => {
    vi.resetModules();

    const { SessionDocument } =
      await import("../../../../packages/database/document-scope");

    container.innerHTML = renderToString(page());
    jsdom.cookieJar.setCookieSync(
      `${SIGNAL}=${SERVER_SIGNAL}; path=/`,
      document.URL,
    );
    const recoverable = vi.fn<() => void>();
    await act(async () => {
      root = hydrateRoot(
        container,
        <SessionDocument signal={SERVER_SIGNAL}>{page()}</SessionDocument>,
        { onRecoverableError: recoverable },
      );
    });
    expect(recoverable).not.toHaveBeenCalled();
    expect(container.textContent).toContain("the chooser of the first person");
    expect(reloadDocument).not.toHaveBeenCalled();
  });
});
