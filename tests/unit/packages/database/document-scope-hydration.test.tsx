// @vitest-environment jsdom
import { act } from "react";
import { hydrateRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const reloadDocument = vi.hoisted(() => vi.fn());

vi.mock(
  "../../../../packages/database/document-reload",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    reloadDocument,
    loadDocument: vi.fn(),
  }),
);

const SIGNAL = "asym-session";
const SERVER_SIGNAL = "session-a-signal-000001";

function page() {
  return <main>the chooser of the first person</main>;
}

let root: Root | null = null;
let container: HTMLDivElement;

beforeEach(() => {
  reloadDocument.mockReset();
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/choose-organization");
  container = document.createElement("div");
  document.body.append(container);
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  container.remove();
  document.cookie = `${SIGNAL}=; max-age=0; path=/`;
  window.history.replaceState(null, "", "/");
});

describe("AL-2671 N6 tie-off, item 9: the retirement notice is chosen after hydration", () => {
  it("a tab that hydrates after another tab's sign-out removed the cookie hydrates the server's page, then shows the notice", async () => {
    vi.resetModules();

    const { SessionDocument } =
      await import("../../../../packages/database/document-scope");

    container.innerHTML = renderToString(page());
    document.cookie = `${SIGNAL}=; max-age=0; path=/`;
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
    document.cookie = `${SIGNAL}=${SERVER_SIGNAL}; path=/`;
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
