// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { Activity } from "react";
import { afterEach, beforeEach, assert, expect, test, vi } from "vitest";

import type { ReactNode } from "react";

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

let useLoadedSave: typeof import("../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-loaded-save").useLoadedSave;

let useOpenCreate: typeof import("../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-document-create").useOpenCreate;

beforeEach(async () => {
  vi.resetModules();
  saves.length = 0;
  reload.mockClear();
  underlyingFetch.mockReset();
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
  ({ useLoadedSave } =
    await import("../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-loaded-save"));
  ({ useOpenCreate } =
    await import("../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-document-create"));
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  Reflect.deleteProperty(window, Symbol.for("asym.webStudio.documentFetch"));
  window.fetch = originalFetch;
  vi.unstubAllGlobals();

  if (unexpected.length > 0) {
    throw new Error(unexpected.splice(0).join(", "));
  }
});

function openDocument(content: ReactNode = <p>Editing a page</p>) {
  const studio = (children: ReactNode) => (
    <WebStudioDocument
      scope={SCOPE}
      organization={{
        name: "Alpha Mission",
        canSwitch: true,
        missionControlHref: "/",
      }}
    >
      {children}
    </WebStudioDocument>
  );

  const view = render(studio(content));

  return (next: ReactNode) => view.rerender(studio(next));
}

function PageEditor({ id }: { id: string }) {
  useLoadedSave("pages", id, "2026-12-01T08:00:00.000Z");

  return <p>Editing page {id}</p>;
}

function NewMenu() {
  useOpenCreate("/navigation", null);

  return <p>Writing a menu</p>;
}

const sendSave = (id = "7") =>
  window.fetch(`/web-studio/api/pages/${id}`, { method: "PATCH", body: "{}" });

async function save(id = "7") {
  let response: Response | undefined;
  await act(async () => {
    response = await sendSave(id);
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

function changedWebsite() {
  return Response.json(
    { message: "Reload the page to continue." },
    {
      status: 409,
      headers: { "x-asym-web-studio-refusal": "site_mismatch" },
    },
  );
}

function submitMenu(label = "Main") {
  return window.fetch("/web-studio/api/navigation", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ label }),
  });
}

test("a refusal during an unanswered create never offers to discard the request by reloading", async () => {
  openDocument();
  const delivery = Promise.withResolvers<Response>();
  const started = Promise.withResolvers<boolean>();

  underlyingFetch.mockImplementationOnce(() => {
    started.resolve(true);

    return delivery.promise;
  });

  let pending: Promise<Response> | undefined;

  await act(async () => {
    pending = submitMenu();
    await started.promise;
  });

  try {
    underlyingFetch.mockResolvedValueOnce(changedWebsite());
    await act(async () => {
      await window.fetch("/web-studio/api/pages?limit=10");
    });

    expect(screen.getByRole("alertdialog").textContent).toContain(
      "Keep this form open",
    );
    expect(screen.queryByRole("button", { name: "Reload" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Keep form open" }));
  } finally {
    underlyingFetch.mockResolvedValueOnce(changedWebsite());
    await act(async () => {
      delivery.reject(new Error("Lost reply"));
      await pending;
    });
  }

  expect(screen.queryByRole("alertdialog")).toBeNull();
});

test("a kept create waits for an explicit retry before asking again", async () => {
  openDocument();
  underlyingFetch
    .mockRejectedValueOnce(new Error("Lost reply"))
    .mockResolvedValueOnce(changedWebsite());
  await act(async () => {
    await submitMenu();
  });

  fireEvent.click(screen.getByRole("button", { name: "Keep form open" }));
  underlyingFetch.mockResolvedValueOnce(changedWebsite());
  await act(async () => {
    await window.fetch("/web-studio/api/pages?limit=10");
  });

  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.queryByRole("button", { name: "Reload" })).toBeNull();
  underlyingFetch.mockResolvedValueOnce(changedWebsite());
  await act(async () => {
    await submitMenu();
  });

  expect(screen.getByRole("alertdialog").textContent).toContain(
    "original website",
  );
  expect(screen.getByRole("button", { name: "Keep form open" })).toBeTruthy();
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

test("asks the editor to copy unsaved text before signing in without a session hold", async () => {
  const { holdUnsavedForm } =
    await import("../../../../apps/admin/src/cms/web-studio-document-load");

  const release = holdUnsavedForm();

  try {
    openDocument();
    underlyingFetch.mockResolvedValueOnce(
      Response.json(
        {},
        {
          status: 401,
          headers: { "x-asym-web-studio-refusal": "no_session" },
        },
      ),
    );
    await save();

    const dialog = screen.getByRole("alertdialog");
    expect(dialog.textContent).toContain("Copy your text first. Sign in again");
    expect(dialog.textContent).not.toContain("Then save again here");
  } finally {
    act(release);
  }
});

test("a second refusal updates the closed notice with the current reason", async () => {
  await dismissFirstRefusal();
  expect(screen.getByRole("status").textContent).toContain(
    "different organization",
  );
  underlyingFetch.mockResolvedValueOnce(changedWebsite());
  await save();

  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.getByRole("status").textContent).toContain(
    "website that isn't open now",
  );
  expect(screen.getByRole("status").textContent).not.toContain(
    "different organization",
  );
});

const ID = "77777777-7777-4777-8777-777777777777";

function confirmed() {
  return Response.json({
    doc: { id: ID, updatedAt: "2026-12-01T08:01:00.000Z" },
  });
}

async function answerNext(response: Response, call: () => Promise<Response>) {
  underlyingFetch.mockResolvedValueOnce(response);
  await act(async () => {
    await call();
  });
}

function closeDialog() {
  fireEvent.click(screen.getByRole("button", { name: "Not now" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
}

const listPages = () => window.fetch("/web-studio/api/pages?limit=10");

const checkAccount = () =>
  window.fetch("/web-studio/api/principal-links/me?depth=0");

const deletePages = () =>
  window.fetch("/web-studio/api/pages?where[id][in][0]=7", {
    method: "DELETE",
  });

const copyPage = (id: string) =>
  window.fetch(`/web-studio/api/pages/${id}/duplicate`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });

const twoPages = (
  <>
    <PageEditor id="7" />
    <PageEditor id="8" />
  </>
);

test("only a confirmed save of the refused document clears its notice while both are open", async () => {
  openDocument(twoPages);
  await save();
  closeDialog();

  await answerNext(confirmed(), () => save("8"));
  expect(screen.getByRole("status").textContent).toContain(MESSAGE);

  await answerNext(confirmed(), () => save("7"));
  expect(screen.queryByRole("status")).toBeNull();
});

test("remembers a second document refused while the dialog is open", async () => {
  openDocument(twoPages);
  await save();
  await answerNext(changedWebsite(), () => save("8"));
  expect(screen.getAllByRole("alertdialog")).toHaveLength(1);
  closeDialog();
  expect(screen.getByRole("status").textContent).toContain(
    "website that isn't open now",
  );

  await answerNext(confirmed(), () => save("8"));
  expect(screen.getByRole("status").textContent).toContain(MESSAGE);

  await answerNext(confirmed(), () => save("7"));
  expect(screen.queryByRole("status")).toBeNull();
});

test.each([
  ["save", () => save()],
  ["new menu", () => submitMenu()],
  ["deletion from a list", () => deletePages()],
])(
  "a confirmed %s clears a refusal that named no document",
  async (_change, change) => {
    openDocument();
    await answerNext(changedWebsite(), listPages);
    closeDialog();
    expect(screen.getByRole("status")).toBeTruthy();

    await answerNext(confirmed(), change);
    expect(screen.queryByRole("status")).toBeNull();
  },
);

test.each([
  [
    "check of permissions",
    () => window.fetch("/web-studio/api/pages/access/7", { method: "POST" }),
  ],
  ["check of the account", () => checkAccount()],
  [
    "stored choice",
    () => window.fetch("/web-studio/api/payload-preferences/pages-list"),
  ],
])(
  "an answered %s leaves the notice, because anybody gets that answer",
  async (_read, read) => {
    openDocument();
    await answerNext(changedWebsite(), listPages);
    closeDialog();
    await answerNext(Response.json({ user: null }), read);
    expect(screen.getByRole("status")).toBeTruthy();
  },
);

test("a save of any page clears the refused move of a page that isn’t open", async () => {
  openDocument();
  await save("7");
  closeDialog();

  await answerNext(confirmed(), () => save("8"));
  expect(screen.queryByRole("status")).toBeNull();
});

test("a refused document replaces the reason of an earlier call", async () => {
  openDocument(<PageEditor id="7" />);
  await answerNext(
    Response.json(
      {},
      {
        status: 409,
        headers: { "x-asym-web-studio-refusal": "scope_mismatch" },
      },
    ),
    listPages,
  );
  closeDialog();
  expect(screen.getByRole("status").textContent).toContain(
    "different organization",
  );

  await answerNext(changedWebsite(), () => save());
  expect(screen.getByRole("status").textContent).toContain(
    "website that isn't open now",
  );
});

test("a confirmed save clears the refused copy of its document", async () => {
  openDocument(<PageEditor id="7" />);
  await answerNext(changedWebsite(), () => copyPage("7"));
  closeDialog();
  expect(screen.getByRole("status")).toBeTruthy();

  await answerNext(confirmed(), () => save());
  expect(screen.queryByRole("status")).toBeNull();
});

test.each([
  ["a page", <PageEditor key="first" id="7" />, () => save()],
  ["a new menu", <NewMenu key="first" />, () => submitMenu()],
])(
  "the notice ends with %s and doesn’t follow to the next one",
  async (_place, editor, call) => {
    const show = openDocument(editor);
    await answerNext(changedWebsite(), call);
    closeDialog();
    expect(screen.getByRole("status")).toBeTruthy();

    show(<PageEditor key="second" id="8" />);
    expect(screen.queryByRole("status")).toBeNull();

    await answerNext(changedWebsite(), () => save("8"));
    expect(screen.getByRole("alertdialog")).toBeTruthy();
  },
);

const callServerFunction = () =>
  window.fetch(window.location.pathname, {
    method: "POST",
    headers: { "next-action": "form-state" },
  });

const readPicture = () =>
  window.fetch("/web-studio/api/web-studio/media/answers", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ siteId: ID, assetIds: [ID] }),
  });

const askWhetherPublished = () =>
  window.fetch("/web-studio/api/web-studio/publish-result", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ siteId: ID, requestKey: ID }),
  });

test.each([
  ["list", () => listPages()],
  ["form check", () => callServerFunction()],
  ["picture", () => readPicture()],
  ["answer about a publication", () => askWhetherPublished()],
])(
  "the next accepted %s ends a refusal of the whole tab, not the one of a document",
  async (_call, call) => {
    openDocument(<PageEditor id="7" />);
    await answerNext(changedWebsite(), listPages);
    closeDialog();
    expect(screen.getByRole("status")).toBeTruthy();
    await answerNext(Response.json({ docs: [] }), call);
    expect(screen.queryByRole("status")).toBeNull();

    await answerNext(changedWebsite(), () => save());
    closeDialog();
    await answerNext(Response.json({ docs: [] }), call);
    expect(screen.getByRole("status")).toBeTruthy();
    await answerNext(confirmed(), () => save());
    expect(screen.queryByRole("status")).toBeNull();
  },
);

test("a refused read stays true on the next screen until a call is accepted", async () => {
  const show = openDocument(<PageEditor key="first" id="7" />);
  await answerNext(changedWebsite(), listPages);
  closeDialog();
  show(<PageEditor key="second" id="8" />);
  expect(screen.getByRole("status")).toBeTruthy();

  await answerNext(Response.json({ docs: [] }), listPages);
  expect(screen.queryByRole("status")).toBeNull();
});

async function holdNext(call: () => Promise<Response>) {
  const delivery = Promise.withResolvers<Response>();
  const started = Promise.withResolvers<boolean>();
  underlyingFetch.mockImplementationOnce(() => {
    started.resolve(true);

    return delivery.promise;
  });
  const pending = call();
  await started.promise;

  return async (answer: Response) => {
    await act(async () => {
      delivery.resolve(answer);
      await pending;
    });
  };
}

const refusedFormCheck = () =>
  new Response('1:E{"digest":"ASYM_WEB_STUDIO_REFUSAL;site_mismatch"}\n', {
    status: 500,
  });

test.each([
  ["list", listPages, changedWebsite],
  ["form check", callServerFunction, refusedFormCheck],
])(
  "a refused %s that answers late says nothing once a later call was accepted",
  async (_call, call, refusal) => {
    openDocument();
    const answerEarlier = await holdNext(call);
    await answerNext(Response.json({ docs: [] }), readPicture);
    await answerEarlier(refusal());
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();

    const answerLatest = await holdNext(call);
    await answerLatest(refusal());
    await expect(screen.findByRole("alertdialog")).resolves.toBeTruthy();
  },
);

test("a check of the account that finds nobody silences no earlier refusal", async () => {
  openDocument();
  const answerMenus = await holdNext(listPages);
  const answerRelease = await holdNext(listPages);
  await answerNext(Response.json({ user: null }), checkAccount);
  await answerMenus(changedWebsite());
  await answerRelease(changedWebsite());
  expect(screen.getAllByRole("alertdialog")).toHaveLength(1);
});

const hiddenOrShown = (shown: boolean, key: string, editor: ReactNode) => (
  <Activity key={key} mode={shown ? "visible" : "hidden"}>
    {editor}
  </Activity>
);

test.each([
  ["page", <PageEditor key="page" id="7" />, () => save()],
  ["new menu", <NewMenu key="menu" />, () => submitMenu()],
])(
  "two open copies of one %s keep their own refusals",
  async (_name, editor, call) => {
    const both = (first: boolean) => (
      <>
        {hiddenOrShown(first, "first", editor)}
        {hiddenOrShown(!first, "second", editor)}
      </>
    );

    const show = openDocument(both(true));
    await answerNext(changedWebsite(), call);
    closeDialog();
    show(both(false));
    expect(screen.queryByRole("status")).toBeNull();

    await answerNext(changedWebsite(), call);
    closeDialog();
    show(both(true));
    expect(screen.getByRole("status")).toBeTruthy();
  },
);

test.each([
  ["refused", changedWebsite, 1],
  ["confirmed", confirmed, 0],
])(
  "a page that was left remembers its late answer: %s",
  async (_answer, answer, notices) => {
    const places = (page: boolean) => (
      <>
        {hiddenOrShown(page, "page", <PageEditor id="7" />)}
        {hiddenOrShown(!page, "menu", <NewMenu />)}
      </>
    );

    const show = openDocument(places(true));
    await answerNext(changedWebsite(), () => save());
    closeDialog();
    const answerSave = await holdNext(sendSave);
    show(places(false));
    await answerSave(answer());
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();

    show(places(true));
    expect(screen.queryAllByRole("status")).toHaveLength(notices);
  },
);

async function refuseUnconfirmedMenu() {
  underlyingFetch.mockRejectedValueOnce(new Error("Lost reply"));
  await answerNext(changedWebsite(), () => submitMenu());
  expect(screen.getByRole("alertdialog").textContent).toContain(
    "Keep this form open",
  );
}

function keepFormOpen() {
  fireEvent.click(screen.getByRole("button", { name: "Keep form open" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
}

test("keeping an unconfirmed creation open forgets no other document", async () => {
  openDocument(
    <>
      <PageEditor id="7" />
      <NewMenu />
    </>,
  );
  await refuseUnconfirmedMenu();
  await answerNext(changedWebsite(), () => save());
  keepFormOpen();
  expect(screen.queryByRole("button", { name: /^Reload/ })).toBeNull();

  await answerNext(confirmed(), () => submitMenu());
  expect(screen.getByRole("status")).toBeTruthy();
  await answerNext(confirmed(), () => save());
  expect(screen.queryByRole("status")).toBeNull();
});

test("a field error in a kept creation replaces the refusal before it", async () => {
  openDocument(<NewMenu />);
  await refuseUnconfirmedMenu();
  keepFormOpen();
  await answerNext(
    Response.json(
      { errors: [{ message: "The following field is invalid: Label" }] },
      { status: 400, headers: { "x-asym-web-studio-receipt-checked": "1" } },
    ),
    () => submitMenu(),
  );
  expect(screen.queryByRole("status")).toBeNull();
});

const newerVersion = () =>
  Response.json(
    { errors: [{ message: "Reload it." }] },
    { status: 409, headers: { "x-asym-web-studio-receipt-checked": "1" } },
  );

test("a refused correction of a new menu counts as answered once it meets a newer version", async () => {
  openDocument(<NewMenu />);
  await refuseUnconfirmedMenu();
  keepFormOpen();
  underlyingFetch.mockResolvedValueOnce(confirmed());
  await answerNext(changedWebsite(), () => submitMenu("Changed"));
  const notice = screen.getByRole("alertdialog").textContent;
  closeDialog();
  expect(notice).toContain("This was created.");
  expect(screen.getByRole("status").textContent).toContain("This was created.");

  await answerNext(newerVersion(), () => submitMenu("Changed"));
  expect(screen.queryByRole("status")).toBeNull();

  const corrections = underlyingFetch.mock.calls.slice(-2);

  for (const [input, init] of corrections) {
    const { method, url } = new Request(input, init);
    expect(method).toBe("PATCH");
    expect(new URL(url).pathname).toBe(`/web-studio/api/navigation/${ID}`);
  }
});

test.each([
  ["somebody else’s newer change", async () => newerVersion(), 0],
  [
    "no answer",
    async () => {
      throw new Error("Lost reply");
    },
    0,
  ],
  ["another website", async () => changedWebsite(), 1],
])(
  "a creation that was found again no longer counts as refused when its changes meet %s",
  async (_end, answerChange, dialogs) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    openDocument(<NewMenu />);
    await refuseUnconfirmedMenu();
    keepFormOpen();

    const methods: string[] = [];
    underlyingFetch.mockImplementation(async (input, init) => {
      const { method } = new Request(input, init);
      methods.push(method);

      return method === "POST" ? confirmed() : await answerChange();
    });

    await act(async () => {
      const answered = submitMenu("Changed");
      await vi.advanceTimersByTimeAsync(30_000);
      await answered;
    });

    expect(new Set(methods)).toEqual(new Set(["POST", "PATCH"]));
    expect(screen.queryAllByRole("alertdialog")).toHaveLength(dialogs);
    expect(screen.queryByRole("status")).toBeNull();
  },
);

test("a closed notice offers no reload while a creation is unanswered", async () => {
  openDocument(
    <>
      <PageEditor id="7" />
      <NewMenu />
    </>,
  );
  await answerNext(changedWebsite(), () => save());
  closeDialog();
  expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();

  await refuseUnconfirmedMenu();
  expect(screen.queryByRole("button", { name: /^Reload/ })).toBeNull();
  keepFormOpen();
  expect(screen.queryByRole("button", { name: /^Reload/ })).toBeNull();
});

test("the notice returns with the form that was kept, not with a fresh one", async () => {
  const kept = (mode: "hidden" | "visible") => (
    <Activity key="kept" mode={mode}>
      <PageEditor id="7" />
    </Activity>
  );

  const show = openDocument(kept("visible"));
  await save();
  closeDialog();
  show(kept("hidden"));
  expect(screen.queryByRole("status")).toBeNull();
  show(kept("visible"));
  expect(screen.getByRole("status").textContent).toContain(MESSAGE);

  show(<PageEditor key="fresh" id="7" />);
  expect(screen.queryByRole("status")).toBeNull();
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

test.each([
  ["site_mismatch", "original website"],
  ["scope_mismatch", "original organization"],
  ["no_session", "Sign in again"],
  ["no_selection", "original organization and website"],
])(
  "updates the %s notice if the form changes after dismissal",
  async (reason, recovery) => {
    const { holdUnsavedForm } =
      await import("../../../../apps/admin/src/cms/web-studio-document-load");

    openDocument();
    underlyingFetch.mockResolvedValueOnce(
      Response.json(
        {},
        { status: 409, headers: { "x-asym-web-studio-refusal": reason } },
      ),
    );
    await save();
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    let release: (() => void) | undefined;
    act(() => {
      release = holdUnsavedForm();
    });

    const notice = screen.getByRole("status");
    expect(notice.textContent).toContain("Your changes are still here");
    expect(notice.textContent).toContain(recovery);
    expect(
      within(notice).getByRole("button", { name: "Reload without saving" }),
    ).toBeTruthy();
    act(() => release?.());
    expect(within(notice).getByRole("button", { name: "Reload" })).toBeTruthy();
  },
);
