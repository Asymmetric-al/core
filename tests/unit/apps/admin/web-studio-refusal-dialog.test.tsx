// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, assert, expect, test, vi } from "vitest";

/**
 * A Web Studio REST call the server refuses (an ended session, no usable
 * organization, or a page opened for another organization than the one now
 * chosen) reaches the person on every screen, not only where Payload shows
 * its error toast: the Web Studio document's fetch wrapper recognizes the
 * refusal by its header and opens one dialog with a Reload action, once per
 * document (AL-2675, council C2). The response itself reaches Payload as
 * the server sent it.
 */

const reload = vi.fn();
const unexpected: string[] = [];

const SCOPE = {
  userId: "00000000-0000-4000-8000-0000000000c1",
  tenantId: "00000000-0000-0000-0000-000000000001",
  assignmentId: "00000000-0000-4000-8000-0000000000a1",
  addressPrefix: "",
};

const MESSAGE =
  "This page was opened for a different organization, so changes here can't be saved. Reload the page to continue. If you just published something, go back to that organization to check it.";

const saves: { address: string; body: string }[] = [];

const underlyingFetch = vi.fn(
  async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(
      input instanceof Request ? input : new URL(input, window.location.href),
      init,
    );

    const { pathname, search } = new URL(request.url);
    const address = `${pathname}${search}`;

    if (
      [
        "/web-studio/api/pages/7",
        "/web-studio/api/pages/7?autosave=true&depth=0&draft=true",
      ].includes(address) &&
      request.method === "PATCH"
    ) {
      saves.push({ address, body: await request.text() });

      return Response.json(
        { message: MESSAGE, errors: [{ message: MESSAGE }] },
        {
          status: 409,
          headers: { "x-asym-web-studio-refusal": "scope_mismatch" },
        },
      );
    }

    if (
      address === "/web-studio/api/pages?limit=10" &&
      request.method === "GET"
    ) {
      return Response.json({ docs: [] });
    }

    unexpected.push(address);
    throw new Error(address);
  },
);

const originalFetch = window.fetch;

let WebStudioDocument: typeof import("../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-document").WebStudioDocument;

beforeEach(async () => {
  vi.resetModules();
  saves.length = 0;
  reload.mockClear();
  // A Web Studio page: the document's scope, which the fetch wrapper reads,
  // is valid inside `/web-studio` only (slice B's segment, at the join).
  window.history.replaceState(null, "", "/web-studio/collections/pages/7");
  vi.stubGlobal(
    "location",
    Object.assign(new URL(window.location.href), { reload }),
  );
  window.fetch = underlyingFetch;
  ({ WebStudioDocument } =
    await import("../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-document"));
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, Symbol.for("asym.webStudio.documentFetch"));
  window.fetch = originalFetch;
  vi.unstubAllGlobals();

  if (unexpected.length > 0) {
    throw new Error(unexpected.splice(0).join(", "));
  }
});

function openDocument() {
  render(
    <WebStudioDocument
      scope={SCOPE}
      organization={{
        name: "Alpha Mission",
        canSwitch: true,
        missionControlHref: "/",
      }}
    >
      <p>Editing a page</p>
    </WebStudioDocument>,
  );
}

async function save() {
  let response: Response | undefined;
  await act(async () => {
    response = await window.fetch("/web-studio/api/pages/7", {
      method: "PATCH",
      body: "{}",
    });
  });

  assert.isDefined(response);

  return response;
}

test("says nothing while calls succeed", async () => {
  openDocument();
  await act(async () => {
    await window.fetch("/web-studio/api/pages?limit=10");
  });
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

test("opens one dialog with a Reload action when a call is refused, and leaves the response to Payload", async () => {
  openDocument();
  const response = await save();

  expect(response.status).toBe(409);
  await expect(response.json()).resolves.toMatchObject({ message: MESSAGE });
  const dialog = await screen.findByRole("alertdialog");
  expect(dialog.textContent).toContain(MESSAGE);
  expect(screen.getByRole("button", { name: "Not now" })).toBeTruthy();

  // A second refusal, as from a bulk action, opens no second dialog.
  await save();
  expect(saves).toHaveLength(2);
  expect(screen.getAllByRole("alertdialog")).toHaveLength(1);

  fireEvent.click(screen.getByRole("button", { name: "Reload" }));
  expect(reload).toHaveBeenCalledOnce();
});

async function dismissFirstRefusal() {
  openDocument();
  await save();
  fireEvent.click(await screen.findByRole("button", { name: "Not now" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
}

test("opens it only once in a document", async () => {
  await dismissFirstRefusal();
  await save();
  const request = { address: "/web-studio/api/pages/7", body: "{}" };
  expect(saves).toEqual([request, request]);
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

// Council round 2, CR5: once the person has closed the dialog, one notice
// stays, and refused autosaves raise no toast on every pause.

test("keeps one notice with a Reload action once the dialog is closed", async () => {
  await dismissFirstRefusal();
  const notice = screen.getByRole("status");
  expect(notice.textContent).toContain(MESSAGE);
  fireEvent.click(within(notice).getByRole("button", { name: "Reload" }));
  expect(reload).toHaveBeenCalledOnce();
});

test("hands Payload a refused autosave without a message, so it raises no toast per pause; an explicit save keeps it", async () => {
  await dismissFirstRefusal();
  let autosave: Response | undefined;
  await act(async () => {
    autosave = await window.fetch(
      "/web-studio/api/pages/7?autosave=true&depth=0&draft=true",
      { method: "PATCH", body: "{}" },
    );
  });
  assert.isDefined(autosave);
  expect(autosave.status).toBe(409);
  expect(autosave.headers.get("x-asym-web-studio-refusal")).toBe(
    "scope_mismatch",
  );
  await expect(autosave.json()).resolves.toEqual({ errors: [] });

  const explicit = await save();
  await expect(explicit.json()).resolves.toMatchObject({ message: MESSAGE });
  expect(screen.getAllByRole("status")).toHaveLength(1);
});
