// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { JSDOM } from "jsdom";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { isCallable } from "../../../../packages/ui/lib/guards";

import type { DocumentScope } from "../../../../packages/database/document-scope";

declare const jsdom: JSDOM;

const START = Date.parse("2026-12-05T10:00:00Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const UNTIL_ASKED = MINUTE;
const NOTE = "half a care note";

const at = (minutes: number) =>
  new Date(START + minutes * MINUTE).toISOString();

const SCOPE: DocumentScope = {
  userId: "00000000-0000-4000-8000-0000000000a1",
  tenantId: "00000000-0000-0000-0000-000000000001",
  assignmentId: "00000000-0000-4000-8000-000000000101",
  addressPrefix: "/00000000-0000-0000-0000-000000000001",
  sessionSignal: "signal-a",
};

const reload = vi.fn();

interface Sent {
  path: string;
  method: string;
}

let sent: Sent[] = [];
const answers = new Map<string, () => Response | Promise<Response>>();
let cookieStore: EventTarget | undefined;
let visibility: DocumentVisibilityState = "visible";
let undo: (() => void)[] = [];

const asked = (path: string) => sent.filter((request) => request.path === path);

function setCookie(text: string) {
  jsdom.cookieJar.setCookieSync(text, document.URL);
  cookieStore?.dispatchEvent(new Event("change"));
}

function setMarker(marker: string) {
  const name = marker.startsWith("signed_out") ? "out" : "end";

  setCookie(`asym-session-${name}=${marker}.${Date.now()}; path=/`);
}

function endSession(...markers: (string | null)[]) {
  for (const marker of markers) {
    if (marker !== null) {
      setMarker(marker);
    }
  }

  setCookie("asym-session=; max-age=0; path=/");
}

const sessionExpired =
  (marker: string | null = "expired.signal-a", ...more: string[]) =>
  () => {
    endSession(marker, ...more);

    return Response.json({ code: "SESSION_EXPIRED" }, { status: 401 });
  };

const deadlines = () => {
  const now = Date.now();

  return Response.json({
    idleEndsAt: new Date(now + HOUR).toISOString(),
    endsAt: new Date(now + 12 * HOUR).toISOString(),
    checkedAt: new Date(now).toISOString(),
  });
};

const live =
  (isTenantAdmin = false) =>
  () =>
    Response.json({ state: "live", isTenantAdmin });

const refused = () =>
  Response.json(
    { error: "Unauthorized" },
    { status: 401, headers: { "x-asym-scope-refused": "not_owned" } },
  );

const unavailable = () =>
  Response.json({ code: "SESSION_UNAVAILABLE" }, { status: 503 });

const ACTIVITY = "/api/auth/activity";
const ASSIGNMENT = "/api/assignment";
const RECORD = "/api/admin/crm/person";

function removeWhenDone(target: Window | Document) {
  const spy = vi.spyOn(target, "addEventListener");
  undo.push(() => {
    for (const [type, listener, options] of spy.mock.calls) {
      target.removeEventListener(type, listener, options);
    }
  });

  return spy;
}

let documentListeners: ReturnType<typeof removeWhenDone>;

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(START);
  window.sessionStorage.clear();
  window.localStorage.clear();
  sent = [];
  visibility = "visible";
  answers.clear();
  answers.set(ACTIVITY, sessionExpired());
  answers.set(ASSIGNMENT, live());
  answers.set(RECORD, () => Response.json({ name: "Ada" }));
  cookieStore = new EventTarget();
  Object.defineProperty(window, "cookieStore", {
    configurable: true,
    get: () => cookieStore,
  });
  window.history.replaceState(null, "", `${SCOPE.addressPrefix}/crm?tab=notes`);
  setCookie("asym-session=signal-a; path=/");
  setCookie("asym-session-end=; max-age=0; path=/");
  setCookie("asym-session-out=; max-age=0; path=/");
  reload.mockReset();
  vi.stubGlobal(
    "location",
    Object.assign(new URL(document.location.href), { reload }),
  );
  vi.spyOn(document, "visibilityState", "get").mockImplementation(
    () => visibility,
  );
  removeWhenDone(window);
  documentListeners = removeWhenDone(document);
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const request =
        input instanceof Request
          ? input
          : new Request(new URL(input, document.URL), init);

      const path = new URL(request.url).pathname;
      sent.push({ path, method: request.method });
      const answer = answers.get(path);
      assert.isDefined(answer, `no answer for ${path}`);

      return await answer();
    },
  );
});

afterEach(() => {
  cleanup();

  for (const remove of undo) {
    remove();
  }

  undo = [];
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function elapse(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function Note({
  label = "Note",
  type,
  autoComplete,
}: {
  label?: string;
  type?: string;
  autoComplete?: string;
}) {
  const [text, setText] = useState("");

  return type === undefined ? (
    <textarea
      aria-label={label}
      autoComplete={autoComplete}
      value={text}
      onChange={(event) => setText(event.target.value)}
    />
  ) : (
    <input
      aria-label={label}
      type={type}
      value={text}
      onChange={(event) => setText(event.target.value)}
    />
  );
}

const layout = new EventTarget();

function Layout({ children }: { children: ReactNode }) {
  const [left, setLeft] = useState(false);

  useEffect(() => {
    const leave = () => setLeft(true);
    layout.addEventListener("leave", leave);

    return () => layout.removeEventListener("leave", leave);
  }, []);

  return left ? null : children;
}

async function openPage({
  holds = true,
  scope = SCOPE,
  children = <Note />,
}: {
  holds?: boolean;
  scope?: DocumentScope;
  children?: ReactNode;
} = {}) {
  const documentScope =
    await import("../../../../packages/database/document-scope");

  const ownApi = await import("../../../../packages/database/own-api");

  const { AssignmentWatch } =
    await import("../../../../packages/database/assignment-watch");

  const { StaffIdleLimit } =
    await import("../../../../packages/ui/components/staff-idle-limit");

  const { DocumentScopeProvider, SessionDocument } = documentScope;

  const given = { idleEndsAt: at(6), endsAt: at(720), checkedAt: at(0) };

  const page = (sessionSignal = scope.sessionSignal) => (
    <SessionDocument signal={sessionSignal}>
      <DocumentScopeProvider scope={{ ...scope, sessionSignal }}>
        <AssignmentWatch />
        <Layout>
          <StaffIdleLimit
            appName="Mission Control"
            deadlines={given}
            holdTypedWork={holds}
          />
        </Layout>
        {children}
      </DocumentScopeProvider>
    </SessionDocument>
  );

  const view = render(page());
  await elapse(0);

  return {
    ...documentScope,
    ...ownApi,
    render: (sessionSignal?: string) => view.rerender(page(sessionSignal)),
    leaveLayout: () =>
      act(() => {
        layout.dispatchEvent(new Event("leave"));
      }),
  };
}

function trustInput(field: HTMLElement, type = "input") {
  for (const [name, listener] of documentListeners.mock.calls) {
    if (name === type && isCallable(listener)) {
      // @ts-expect-error AL-2671: A synthetic DOM Event cannot set isTrusted, so the registered listener gets the record a person's input would give it.
      listener({ type, isTrusted: true, target: field });
    }
  }
}

function typeInto(field: HTMLElement, text: string) {
  fireEvent.input(field, { target: { value: text } });
  trustInput(field);
}

const note = () => screen.queryByLabelText<HTMLTextAreaElement>("Note");

function typeNote() {
  const field = note();
  assert.isNotNull(field);
  typeInto(field, NOTE);
  field.focus();

  return field;
}

const covered = () =>
  document.querySelector("[data-staff-session-concealed]") !== null;

const heldDialog = () => screen.queryByRole("link", { name: "Sign in again" });

const HELD = { text: NOTE, covered: true, signIn: true, reloads: 0 };
const WIPED = { text: null, covered: false, signIn: false, reloads: 1 };
const RETURNED = { text: NOTE, covered: false, signIn: false, reloads: 0 };

const pageOf = (field: HTMLTextAreaElement) => ({
  text: field.isConnected ? field.value : null,
  covered: covered(),
  signIn: heldDialog() !== null,
  reloads: reload.mock.calls.length,
});

async function holdNote() {
  const page = await openPage();
  const field = typeNote();
  await elapse(UNTIL_ASKED);
  expect(pageOf(field)).toEqual(HELD);
  sent = [];

  return { page, field };
}

async function signIn(signal: string) {
  setCookie(`asym-session=${signal}; path=/`);
  await elapse(0);
}

const namedAsEnded = () => {
  setMarker("expired.signal-a");

  return Response.json({ code: "SESSION_EXPIRED" }, { status: 401 });
};

describe("a session that expires while a person is typing", () => {
  it("keeps the form on the page, covered, when the answer clears the session cookies and says the session expired", async () => {
    await holdNote();

    expect(
      screen.getByRole("alertdialog", { name: "Your session has ended" }),
    ).toBeTruthy();
  });

  it("keeps the form when the answer only names the session that ended, and gives it back to the same person", async () => {
    answers.set(ACTIVITY, namedAsEnded);
    await openPage();
    const field = typeNote();
    await elapse(UNTIL_ASKED);
    expect(pageOf(field)).toEqual(HELD);
    sent = [];
    await elapse(HOUR);
    expect(sent).toEqual([]);

    answers.set(ACTIVITY, deadlines);
    await signIn("signal-a2");
    expect(pageOf(field)).toEqual(RETURNED);
  });

  it("reloads at once when the answer only names the session that ended and nothing was typed", async () => {
    answers.set(ACTIVITY, namedAsEnded);
    await openPage();
    await elapse(UNTIL_ASKED);

    expect(note()).toBeNull();
    expect(reload).toHaveBeenCalledOnce();
  });

  it("does not take the end of an earlier session for the end of its own", async () => {
    setMarker("expired.signal-0");
    answers.set(ACTIVITY, deadlines);
    const { continuesDocumentSession } = await openPage();
    const field = typeNote();
    await elapse(UNTIL_ASKED);

    expect(pageOf(field)).toEqual(RETURNED);
    expect(continuesDocumentSession("signal-a")).toBe(true);
  });

  it("covers the page in the same task as the answer, before anything can be painted", async () => {
    const page = await openPage();
    typeNote();
    answers.set(RECORD, sessionExpired());

    await act(async () => {
      await page.ownApiFetch(RECORD, { method: "POST" });
      expect(covered()).toBe(true);
    });
  });

  it("says only that what was typed is kept, and when it is discarded", async () => {
    await holdNote();

    const cover = screen.getByRole("alertdialog", {
      name: "Your session has ended",
    });

    expect(
      cover.querySelector("[data-slot=alert-dialog-description]")?.textContent,
    ).toBe(
      "What you were typing is still on this page. Sign in again in a new tab, as yourself, and it comes back here. It is discarded after 12 hours, or if someone else signs in.",
    );
    expect(cover.textContent).not.toMatch(
      /everything|all (?:of )?your|nothing (?:is|was|will be) lost|every/i,
    );
  });

  it("offers sign-in in a new tab, with the reason and the way back", async () => {
    await holdNote();
    const link = heldDialog();

    expect(link?.getAttribute("target")).toBe("_blank");
    expect(link?.getAttribute("href")).toBe(
      `/login?reason=expired&next=${encodeURIComponent(`${SCOPE.addressPrefix}/crm?tab=notes`)}`,
    );
  });

  it.each([
    ["no marker", null],
    ["an explicit sign-out", "signed_out.signal-a"],
    ["another session's marker", "expired.signal-b"],
    ["a marker with an unknown reason", "paused.signal-a"],
  ])("wipes the page and reloads for %s", async (_label, marker) => {
    answers.set(ACTIVITY, sessionExpired(marker));
    await openPage();
    const field = typeNote();
    await elapse(HOUR);

    expect(pageOf(field)).toEqual(WIPED);
  });

  it("wipes the page when an expiry answer lands on top of an explicit sign-out", async () => {
    answers.set(
      ACTIVITY,
      sessionExpired("signed_out.signal-a", "expired.signal-a"),
    );
    await openPage();
    const field = typeNote();
    await elapse(HOUR);

    expect(pageOf(field)).toEqual(WIPED);
  });

  it("holds the page although an earlier session was signed out in this browser", async () => {
    setMarker("signed_out.signal-0");
    await openPage();
    const field = typeNote();
    await elapse(HOUR);

    expect(pageOf(field)).toEqual(HELD);
  });

  it("wipes the page in a layout that does not hold typed work", async () => {
    await openPage({ holds: false });
    const field = typeNote();
    await elapse(HOUR);

    expect(pageOf(field)).toEqual(WIPED);
  });

  it("reloads at once when nothing was typed", async () => {
    await openPage();
    const field = note();
    assert.isNotNull(field);
    await elapse(HOUR);

    expect(pageOf(field)).toEqual(WIPED);
  });

  it("reloads at once when what was typed was taken out again", async () => {
    await openPage();
    const field = typeNote();
    typeInto(field, "  ");
    await elapse(HOUR);

    expect(pageOf(field)).toEqual(WIPED);
  });

  it.each(["password", "search"])(
    "does not count a %s field as unsaved work",
    async (kind) => {
      await openPage({ children: <Note type={kind} label="Field" /> });
      typeInto(screen.getByLabelText("Field"), "typed");
      await elapse(HOUR);

      expect(screen.queryByLabelText("Field")).toBeNull();
      expect(reload).toHaveBeenCalledOnce();
    },
  );

  it.each([
    ["counts text a person typed before the page was ready", NOTE, HELD],
    ["does not count text the server rendered", "", WIPED],
  ])("%s", async (_label, typed, expected) => {
    const field = document.createElement("textarea");
    field.defaultValue = "From the server";
    document.body.append(field);
    undo.push(() => field.remove());

    if (typed) {
      field.value = typed;
    }

    await openPage();
    await elapse(HOUR);

    expect({
      covered: covered(),
      signIn: heldDialog() !== null,
      reloads: reload.mock.calls.length,
    }).toEqual({
      covered: expected.covered,
      signIn: expected.signIn,
      reloads: expected.reloads,
    });
  });

  it("does not keep a page that holds only a choice and a picked file, which no control registered", async () => {
    await openPage({
      children: (
        <>
          <input aria-label="Urgent" type="checkbox" />
          <input aria-label="Letter" type="file" />
        </>
      ),
    });

    const choice = screen.getByLabelText<HTMLInputElement>("Urgent");
    const picker = screen.getByLabelText<HTMLInputElement>("Letter");
    fireEvent.click(choice);
    trustInput(choice);
    Object.defineProperty(picker, "files", {
      configurable: true,
      value: [new File(["a letter"], "letter.pdf")],
    });
    fireEvent.change(picker);
    trustInput(picker);
    expect(choice.checked).toBe(true);
    await elapse(HOUR);

    expect({
      choice: choice.isConnected,
      picker: picker.isConnected,
      covered: covered(),
      signIn: heldDialog() !== null,
      reloads: reload.mock.calls.length,
    }).toEqual({
      choice: false,
      picker: false,
      covered: false,
      signIn: false,
      reloads: 1,
    });
  });

  it("does not count a one-time code", async () => {
    await openPage({ children: <Note autoComplete="one-time-code" /> });
    const field = note();
    assert.isNotNull(field);
    typeInto(field, "123456");
    await elapse(HOUR);

    expect(pageOf(field)).toEqual(WIPED);
  });

  it("does not count what a script put into a field, even through an input event", async () => {
    await openPage();
    const field = note();
    assert.isNotNull(field);
    fireEvent.input(field, { target: { value: NOTE } });
    expect(field.value).toBe(NOTE);
    await elapse(HOUR);

    expect(pageOf(field)).toEqual(WIPED);
  });

  it("does not count what a script puts into a plain field after a key", async () => {
    await openPage();
    const field = note();
    assert.isNotNull(field);
    trustInput(field, "keydown");
    field.textContent = NOTE;
    await elapse(HOUR);

    expect(pageOf(field)).toEqual(WIPED);
  });

  describe("in an editable region", () => {
    async function openEditor(text = "") {
      await openPage({
        children: (
          <div
            aria-label="Note"
            contentEditable
            suppressContentEditableWarning
            role="textbox"
          >
            <p>{text}</p>
          </div>
        ),
      });
      const editor = screen.getByLabelText("Note");
      const paragraph = editor.querySelector("p");
      assert.isNotNull(paragraph);

      return { editor, paragraph };
    }

    const outcomeOf = (editor: HTMLElement) => ({
      text: editor.isConnected ? editor.textContent : null,
      covered: covered(),
      signIn: heldDialog() !== null,
      reloads: reload.mock.calls.length,
    });

    it("counts typed text", async () => {
      const { editor, paragraph } = await openEditor();
      paragraph.textContent = NOTE;
      trustInput(paragraph);
      await elapse(HOUR);

      expect(outcomeOf(editor)).toEqual(HELD);
    });

    it.each([
      "paste",
      "drop",
      "cut",
      "keydown",
      "keypress",
      "beforeinput",
      "compositionend",
    ])(
      "counts a %s the editor handles itself, without an input event",
      async (type) => {
        const { editor, paragraph } = await openEditor("From the server");
        trustInput(paragraph, type);
        paragraph.textContent = NOTE;
        await elapse(HOUR);

        expect(outcomeOf(editor)).toEqual(HELD);
      },
    );

    it("counts a formatting key that leaves the words as they were", async () => {
      const { editor, paragraph } = await openEditor(NOTE);
      trustInput(paragraph, "keydown");
      const bold = document.createElement("strong");
      bold.append(...paragraph.childNodes);
      paragraph.append(bold);
      await elapse(HOUR);

      expect(outcomeOf(editor)).toEqual(HELD);
    });

    it("does not count a key or a paste that changes nothing", async () => {
      const { editor, paragraph } = await openEditor(NOTE);
      trustInput(paragraph, "keydown");
      trustInput(paragraph, "paste");
      await elapse(HOUR);

      expect(outcomeOf(editor)).toEqual(WIPED);
    });

    it("does not count what a script changes, with or without an event of its own, or later than the key", async () => {
      const { editor, paragraph } = await openEditor("From the server");
      fireEvent.paste(paragraph);
      fireEvent.keyDown(paragraph, { key: "Enter" });
      paragraph.textContent = "From a script";
      trustInput(paragraph, "keydown");
      await elapse(10);
      paragraph.textContent = "From a later script";
      await elapse(HOUR);

      expect(outcomeOf(editor)).toEqual(WIPED);
    });
  });

  it("stays through re-renders, whether the server's props name the old session or not", async () => {
    const { page, field } = await holdNote();

    act(() => page.render("signal-a"));
    expect(page.getDocumentScope()).toMatchObject({ userId: SCOPE.userId });
    act(() => page.render());
    await elapse(5000);

    expect(pageOf(field)).toEqual(HELD);
  });

  it("writes nothing that was typed to storage, a cookie, the address or a log", async () => {
    const logs = (["log", "info", "warn", "error", "debug"] as const).map(
      (method) => vi.spyOn(console, method).mockReturnValue(undefined),
    );

    const stored = vi.spyOn(Storage.prototype, "setItem");
    await holdNote();

    const written = JSON.stringify([
      stored.mock.calls,
      logs.map((log) => log.mock.calls),
      Object.entries(window.localStorage),
      Object.entries(window.sessionStorage),
      document.cookie,
      window.location.href,
      heldDialog()?.getAttribute("href"),
      sent,
    ]);

    expect(written).not.toContain("care note");
  });

  it("is wiped after 12 hours", async () => {
    const { field } = await holdNote();
    await elapse(12 * HOUR - 1000);
    expect(pageOf(field)).toEqual(HELD);
    await elapse(1000);

    expect(pageOf(field)).toEqual(WIPED);
  });

  it("is wiped when a device that slept past the 12 hours wakes", async () => {
    const { field } = await holdNote();
    vi.setSystemTime(Date.now() + 13 * HOUR);
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(pageOf(field)).toEqual(WIPED);
  });

  it("is wiped at once by an explicit sign-out in another tab", async () => {
    const { field } = await holdNote();
    setMarker("signed_out.signal-a");
    await elapse(0);

    expect(pageOf(field)).toEqual(WIPED);
  });

  it("is wiped when the layout that covers it goes away", async () => {
    const { page, field } = await holdNote();
    page.leaveLayout();

    expect(pageOf(field)).toEqual(WIPED);
  });

  it("is wiped by Discard this page", async () => {
    const { field } = await holdNote();
    fireEvent.click(screen.getByRole("button", { name: "Discard this page" }));
    await elapse(0);

    expect(pageOf(field)).toEqual(WIPED);
  });

  it("is noticed from another tab's answer, before this page asks anything", async () => {
    await openPage();
    const field = typeNote();
    sent = [];
    endSession("expired.signal-a");
    await elapse(0);

    expect(pageOf(field)).toEqual(HELD);
    expect(asked(ACTIVITY)).toEqual([]);
  });
});

describe("input while a page is covered", () => {
  const PRESSES = [
    "keydown",
    "keypress",
    "keyup",
    "pointerdown",
    "pointerup",
    "mousedown",
    "mouseup",
    "click",
    "dblclick",
    "auxclick",
    "contextmenu",
    "touchstart",
    "touchend",
    "wheel",
    "mousemove",
    "paste",
    "copy",
    "cut",
    "dragover",
    "drop",
    "submit",
  ] as const;

  const FOCUS = ["focusin", "focusout", "blur"] as const;

  function heardByThePage(types: readonly string[]) {
    const heard: string[] = [];

    const hear = (event: Event) => {
      heard.push(event.type);
    };

    for (const type of types) {
      document.addEventListener(type, hear, true);
      undo.push(() => document.removeEventListener(type, hear, true));
    }

    return heard;
  }

  const send = (target: EventTarget, type: string, init: EventInit = {}) =>
    target.dispatchEvent(
      new Event(type, { bubbles: true, cancelable: true, ...init }),
    );

  const cover = () =>
    screen.getByRole("alertdialog", { name: "Your session has ended" });

  const signInLink = () => {
    const link = heldDialog();
    assert.isNotNull(link);

    return link;
  };

  it("reaches nothing on the page: no key, press, paste, drop or submission beside the cover, and no focus change of a hidden field", async () => {
    const { field } = await holdNote();
    const heard = heardByThePage([...PRESSES, ...FOCUS]);

    for (const type of PRESSES) {
      send(document.body, type);
      send(field, type);
    }

    for (const type of FOCUS) {
      send(field, type);
    }

    expect(heard).toEqual([]);
    expect(pageOf(field)).toEqual(HELD);
  });

  it("does not reach the page from a key pressed on the cover either", async () => {
    await holdNote();
    const heard = heardByThePage(["keydown", "keyup", "pointerdown", "click"]);
    fireEvent.keyDown(signInLink(), { key: "Escape" });
    fireEvent.keyUp(signInLink(), { key: "Escape" });
    fireEvent.pointerDown(signInLink());
    fireEvent.click(signInLink());

    expect(heard).toEqual([]);
  });

  it.each(["mousedown", "click", "submit", "paste", "drop", "dragover"])(
    "a %s beside the cover does nothing in the browser either, so the focus stays where it is",
    async (type) => {
      await holdNote();

      expect(send(document.body, type)).toBe(false);
      expect(send(signInLink(), type)).toBe(true);
    },
  );

  it("leaves the browser's own answer to every key, so Tab, Enter and Space work on the cover", async () => {
    await holdNote();

    for (const key of ["Tab", "Enter", " ", "Escape"]) {
      expect(fireEvent.keyDown(signInLink(), { key })).toBe(true);
    }
  });

  it("holds a Tab that lands on the edge of the cover before the focus has moved on", async () => {
    await holdNote();

    const edge = cover().parentElement?.querySelector(
      "[data-base-ui-focus-guard]",
    );

    assert.isDefined(edge);
    assert.isNotNull(edge);

    expect(fireEvent.keyDown(edge, { key: "Tab" })).toBe(false);
  });

  it("leaves the first focus to the cover, also when the pointer moves while it opens", async () => {
    const page = await openPage();
    typeNote();
    answers.set(RECORD, sessionExpired());
    await act(async () => {
      await page.ownApiFetch(RECORD, { method: "POST" });
    });
    expect(covered()).toBe(true);
    send(document.body, "mousemove");
    await elapse(0);
    await elapse(MINUTE);

    expect(document.activeElement).toBe(signInLink());
  });

  it("brings the focus back to the cover when it has drifted to the page", async () => {
    await holdNote();
    const discard = screen.getByRole("button", { name: "Discard this page" });
    discard.focus();
    discard.blur();
    expect(document.activeElement).toBe(document.body);
    send(document.body, "keydown");
    await elapse(0);
    expect(document.activeElement).toBe(discard);
    expect(cover().contains(document.activeElement)).toBe(true);
  });

  it("lets the page see the release of a key or a press that began before the cover", async () => {
    await openPage();
    const field = typeNote();
    fireEvent.keyDown(field, { key: "Shift", code: "ShiftLeft" });
    fireEvent.mouseDown(field);
    await elapse(UNTIL_ASKED);
    expect(pageOf(field)).toEqual(HELD);
    const heard = heardByThePage(["keyup", "mouseup"]);
    fireEvent.keyDown(document.body, { key: "a", code: "KeyA" });
    fireEvent.keyUp(document.body, { key: "a", code: "KeyA" });
    expect(heard).toEqual([]);
    fireEvent.keyUp(document.body, { key: "Shift", code: "ShiftLeft" });
    fireEvent.mouseUp(document.body);
    expect(heard).toEqual(["keyup", "mouseup"]);
  });

  it("puts the page's address back after Back, and a router that listens from the start does not hear of it", async () => {
    const { hearTraversalsFirst } =
      await import("../../../../packages/ui/lib/traversals");

    hearTraversalsFirst();
    const heard: Event[] = [];

    const router = (event: Event) => {
      heard.push(event);
    };

    for (const type of ["popstate", "hashchange"]) {
      window.addEventListener(type, router, true);
      undo.push(() => window.removeEventListener(type, router, true));
    }

    const { href } = window.location;
    window.history.pushState({ page: "earlier" }, "", "?tab=people");
    window.history.pushState({ page: "notes" }, "", href);
    await holdNote();
    window.dispatchEvent(new Event("hashchange"));
    vi.useRealTimers();
    window.history.replaceState({ page: "notes, scrolled" }, "", href);
    window.history.back();
    await vi.waitFor(() =>
      expect(window.history.state).toEqual({ page: "notes" }),
    );

    expect(document.URL).toBe(href);
    expect(heard).toEqual([]);
  });

  it("goes to the page again once the same person is back", async () => {
    const { field } = await holdNote();
    answers.set(ACTIVITY, deadlines);
    await signIn("signal-a2");
    expect(pageOf(field)).toEqual(RETURNED);
    const heard = heardByThePage(["keydown", "click"]);
    fireEvent.keyDown(field, { key: "Escape" });
    fireEvent.click(field);

    expect(heard).toEqual(["keydown", "click"]);
  });

  it("is kept from the page again when the next session expires too", async () => {
    const { field } = await holdNote();
    answers.set(ACTIVITY, deadlines);
    await signIn("signal-a2");
    expect(pageOf(field)).toEqual(RETURNED);
    answers.set(ACTIVITY, sessionExpired("expired.signal-a2"));
    await elapse(HOUR);
    expect(pageOf(field)).toEqual(HELD);
    const heard = heardByThePage(["keydown", "click"]);
    fireEvent.keyDown(field, { key: "Escape" });
    fireEvent.click(document.body);

    expect(heard).toEqual([]);
  });

  it("goes to the page again once a covered page is wiped", async () => {
    const { page } = await holdNote();
    act(() => page.retireDocumentScope());
    const heard = heardByThePage(["keydown"]);
    fireEvent.keyDown(document.body, { key: "Escape" });

    expect(heard).toEqual(["keydown"]);
  });

  it("is kept from the page while the return is still being checked", async () => {
    const { field } = await holdNote();
    answers.set(ACTIVITY, unavailable);
    await signIn("signal-a2");
    await elapse(0);
    expect(covered()).toBe(true);
    expect(heldDialog()).toBeNull();
    const heard = heardByThePage(["keydown", "mousedown"]);
    fireEvent.keyDown(document.body, { key: "Escape" });
    fireEvent.mouseDown(document.body);

    expect(heard).toEqual([]);
    expect(field.isConnected).toBe(true);
  });
});

describe("signing in again while a page is held", () => {
  beforeEach(() => {
    answers.set(ASSIGNMENT, live());
  });

  it("gives the text and the focus back to the same person, once the server has confirmed the assignment", async () => {
    const { field } = await holdNote();
    const answer = Promise.withResolvers<Response>();
    answers.set(ASSIGNMENT, () => answer.promise);
    answers.set(ACTIVITY, deadlines);
    await signIn("signal-a2");

    expect(asked(ASSIGNMENT)).toHaveLength(1);
    expect(pageOf(field)).toEqual(HELD);

    answer.resolve(live()());
    await elapse(0);

    expect(covered()).toBe(false);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(field.isConnected).toBe(true);
    expect(field.value).toBe(NOTE);
    expect(document.activeElement).toBe(field);
    expect(reload).not.toHaveBeenCalled();
  });

  it("stays covered until the new session's deadlines are known", async () => {
    const { field } = await holdNote();
    answers.set(ACTIVITY, unavailable);
    await signIn("signal-a2");
    await elapse(0);

    expect(covered()).toBe(true);
    expect(field.value).toBe(NOTE);

    answers.set(ACTIVITY, deadlines);
    await elapse(10_000);

    expect(covered()).toBe(false);
    expect(field.value).toBe(NOTE);
  });

  it("never shows it to another person, and wipes it", async () => {
    const { field } = await holdNote();
    const shown: boolean[] = [];

    const watch = new MutationObserver(() => {
      shown.push(field.isConnected && !covered());
    });

    watch.observe(document.documentElement, {
      attributes: true,
      childList: true,
      subtree: true,
    });
    answers.set(ACTIVITY, deadlines);
    answers.set(ASSIGNMENT, refused);
    await signIn("signal-b");
    await elapse(5000);
    watch.disconnect();

    expect(shown).not.toContain(true);
    expect(pageOf(field)).toEqual(WIPED);
  });

  it("wipes it when the same person is no longer the tenant administrator", async () => {
    answers.set(ASSIGNMENT, live(true));
    await openPage({ scope: { ...SCOPE, isTenantAdmin: true } });
    const field = typeNote();
    await elapse(HOUR);
    expect(pageOf(field)).toEqual(HELD);
    answers.set(ACTIVITY, deadlines);
    answers.set(ASSIGNMENT, live(false));
    await signIn("signal-a2");

    expect(pageOf(field)).toEqual(WIPED);
  });

  it("wipes it, and never shows it, when the same person no longer has that assignment", async () => {
    const { field } = await holdNote();
    const shown: boolean[] = [];

    const watch = new MutationObserver(() => {
      shown.push(field.isConnected && !covered());
    });

    watch.observe(document.documentElement, {
      attributes: true,
      childList: true,
      subtree: true,
    });
    answers.set(ACTIVITY, deadlines);
    answers.set(ASSIGNMENT, () =>
      Response.json(
        { error: "Unauthorized" },
        {
          status: 401,
          headers: { "x-asym-scope-refused": "not_owned_or_inactive" },
        },
      ),
    );
    await signIn("signal-a2");
    await elapse(5000);
    watch.disconnect();

    expect(asked(ASSIGNMENT).length).toBeGreaterThan(0);
    expect(shown).not.toContain(true);
    expect(pageOf(field)).toEqual(WIPED);
  });

  it("stays covered while the server cannot say, says so, and asks again with a growing wait", async () => {
    const { field } = await holdNote();
    answers.set(ACTIVITY, deadlines);
    answers.set(ASSIGNMENT, unavailable);
    await signIn("signal-a2");

    expect(pageOf(field)).toEqual(HELD);
    expect(
      screen.getByText("Unable to verify your session. Trying again."),
    ).toBeTruthy();
    await elapse(1999);
    expect(asked(ASSIGNMENT)).toHaveLength(1);
    await elapse(1);
    expect(asked(ASSIGNMENT)).toHaveLength(2);
    await elapse(3999);
    expect(asked(ASSIGNMENT)).toHaveLength(2);
    answers.set(ASSIGNMENT, live());
    await elapse(1);

    expect(covered()).toBe(false);
    expect(field.value).toBe(NOTE);
  });

  it("does not take another session for its own while nothing is held", async () => {
    const page = await openPage();
    const field = typeNote();
    jsdom.cookieJar.setCookieSync(
      "asym-session=signal-b; path=/",
      document.URL,
    );

    expect(page.resumeHeldDocument("signal-b")).toBe(false);
    await act(async () => {
      cookieStore?.dispatchEvent(new Event("change"));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(pageOf(field)).toEqual(WIPED);
  });

  it("asks again when somebody else signed in while the server was answering", async () => {
    const { field } = await holdNote();
    const first = Promise.withResolvers<Response>();
    answers.set(ACTIVITY, deadlines);
    answers.set(ASSIGNMENT, () => first.promise);
    await signIn("signal-a2");
    answers.set(ASSIGNMENT, refused);
    jsdom.cookieJar.setCookieSync(
      "asym-session=signal-b; path=/",
      document.URL,
    );
    first.resolve(live()());
    await elapse(0);

    expect(asked(ASSIGNMENT)).toHaveLength(2);
    expect(pageOf(field)).toEqual(WIPED);
  });

  it("asks nothing while nobody is signed in, nor while the page is hidden", async () => {
    await holdNote();
    await elapse(HOUR);
    expect(sent).toEqual([]);

    visibility = "hidden";
    await signIn("signal-a2");
    await elapse(MINUTE);
    expect(sent).toEqual([]);

    answers.set(ACTIVITY, deadlines);
    visibility = "visible";
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(covered()).toBe(false);
  });

  it("notices the sign-in in a browser without the cookie change event", async () => {
    cookieStore = undefined;
    const { field } = await holdNote();
    answers.set(ACTIVITY, deadlines);
    jsdom.cookieJar.setCookieSync(
      "asym-session=signal-a2; path=/",
      document.URL,
    );
    await elapse(1500);

    expect(covered()).toBe(false);
    expect(field.value).toBe(NOTE);
  });

  it("goes on as before afterwards: old and new server props keep the page, the assignment is watched, and a sign-out wipes it", async () => {
    const { page, field } = await holdNote();
    answers.set(ACTIVITY, deadlines);
    await signIn("signal-a2");
    act(() => page.render("signal-a"));
    await elapse(0);
    act(() => page.render("signal-a2"));
    sent = [];
    await elapse(5000);

    expect(field.isConnected).toBe(true);
    expect(covered()).toBe(false);
    expect(asked(ASSIGNMENT).length).toBeGreaterThan(0);

    endSession("signed_out.signal-a2");
    await elapse(0);
    expect(pageOf(field)).toEqual(WIPED);
  });

  it("ignores an activity answer for the ended session that arrives after the return", async () => {
    await openPage();
    const field = typeNote();
    const late = Promise.withResolvers<Response>();
    answers.set(ACTIVITY, () => late.promise);
    await elapse(UNTIL_ASKED);
    expect(asked(ACTIVITY)).toHaveLength(1);
    endSession("expired.signal-a");
    await elapse(0);
    expect(pageOf(field)).toEqual(HELD);
    answers.set(ACTIVITY, deadlines);
    await signIn("signal-a2");
    late.resolve(Response.json({ code: "SESSION_EXPIRED" }, { status: 401 }));
    await elapse(0);

    expect(pageOf(field)).toEqual(RETURNED);
  });

  it("holds again when the new session expires too", async () => {
    const { field } = await holdNote();
    answers.set(ACTIVITY, deadlines);
    await signIn("signal-a2");
    expect(covered()).toBe(false);
    answers.set(ACTIVITY, sessionExpired("expired.signal-a2"));
    await elapse(HOUR);

    expect(pageOf(field)).toEqual(HELD);
  });
});

describe("the page's own requests around an expired session", () => {
  const settled = async (request: Promise<Response>) =>
    await Promise.race([request, Promise.resolve("waiting" as const)]);

  it("sends a read that met the expiry again after the return, and gives its caller only that answer", async () => {
    const page = await openPage();
    typeNote();
    answers.set(RECORD, sessionExpired());
    const read = page.ownApiFetch(RECORD);
    await elapse(0);
    expect(covered()).toBe(true);
    await expect(settled(read)).resolves.toBe("waiting");

    answers.set(RECORD, () => Response.json({ name: "Ada" }));
    answers.set(ACTIVITY, deadlines);
    await signIn("signal-a2");

    const response = await read;
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ name: "Ada" });
    expect(asked(RECORD)).toHaveLength(2);
  });

  it("covers the page for a read that only names the ended session and leaves its cookies, and reads again after the return", async () => {
    const page = await openPage();
    const field = typeNote();
    answers.set(RECORD, namedAsEnded);
    const read = page.ownApiFetch(RECORD);
    await elapse(0);
    expect(pageOf(field)).toEqual(HELD);
    await expect(settled(read)).resolves.toBe("waiting");

    answers.set(RECORD, () => Response.json({ name: "Ada" }));
    answers.set(ACTIVITY, deadlines);
    await signIn("signal-a2");

    await expect(read).resolves.toMatchObject({ status: 200 });
    expect(pageOf(field)).toEqual(RETURNED);
    expect(asked(RECORD)).toHaveLength(2);
  });

  it.each([
    ["nothing else is said", null],
    ["another session is named as ended beside it", "expired.signal-b"],
  ])(
    "wipes the page with what was typed when the scope is refused and %s",
    async (_label, marker) => {
      const page = await openPage();
      const field = typeNote();
      answers.set(RECORD, () => {
        if (marker !== null) {
          setMarker(marker);
        }

        return refused();
      });

      await act(async () => {
        await page.ownApiFetch(RECORD);
      });

      expect(pageOf(field)).toEqual(WIPED);
    },
  );

  it("holds back a read made while the page is held, and forgets it when its caller gives up", async () => {
    const { page } = await holdNote();
    const caller = new AbortController();
    const kept = page.ownApiFetch(RECORD);
    const dropped = page.ownApiFetch(RECORD, { signal: caller.signal });
    const dropping = Promise.allSettled([dropped]);
    await elapse(MINUTE);
    expect(asked(RECORD)).toEqual([]);
    caller.abort(new Error("No longer needed"));
    await expect(dropping).resolves.toMatchObject([
      { status: "rejected", reason: { message: "No longer needed" } },
    ]);

    answers.set(ACTIVITY, deadlines);
    await signIn("signal-a2");
    await expect(kept).resolves.toMatchObject({ status: 200 });
    expect(asked(RECORD)).toHaveLength(1);
  });

  it("never sends a write again: the one that met the expiry fails, and so does one made while held", async () => {
    const page = await openPage();
    typeNote();
    answers.set(RECORD, sessionExpired());
    const met = await page.ownApiFetch(RECORD, { method: "POST" });
    await elapse(0);
    expect(covered()).toBe(true);
    expect(met.status).toBe(401);

    const later = await page.ownApiFetch(RECORD, { method: "PATCH" });
    expect(later.status).toBe(401);
    await expect(later.json()).resolves.toMatchObject({
      code: "SESSION_EXPIRED",
    });

    answers.set(RECORD, () => Response.json({ name: "Ada" }));
    answers.set(ACTIVITY, deadlines);
    await signIn("signal-a2");
    await elapse(MINUTE);
    expect(covered()).toBe(false);
    expect(asked(RECORD)).toEqual([{ path: RECORD, method: "POST" }]);
  });

  describe("a read that gets no answer", () => {
    const noAnswer = new TypeError("Failed to fetch");

    async function readUnderWay(signal?: AbortSignal) {
      const page = await openPage();
      typeNote();
      const late = Promise.withResolvers<Response>();
      answers.set(RECORD, () => late.promise);
      const read = Promise.allSettled([page.ownApiFetch(RECORD, { signal })]);
      await elapse(0);
      expect(asked(RECORD)).toHaveLength(1);

      return {
        read,
        lose: async () => {
          late.reject(noAnswer);
          await elapse(0);
        },
      };
    }

    const readsAgain = async () => {
      answers.set(RECORD, () => Response.json({ name: "Ada" }));
      answers.set(ACTIVITY, deadlines);
      await signIn("signal-a2");
    };

    it("while the page is held waits for the return and is asked again", async () => {
      const { read, lose } = await readUnderWay();
      endSession("expired.signal-a");
      await lose();
      expect(covered()).toBe(true);
      await readsAgain();

      await expect(read).resolves.toMatchObject([{ value: { status: 200 } }]);
      expect(asked(RECORD)).toHaveLength(2);
    });

    it("until after the return is asked again too", async () => {
      const { read, lose } = await readUnderWay();
      endSession("expired.signal-a");
      await readsAgain();
      await lose();

      await expect(read).resolves.toMatchObject([{ value: { status: 200 } }]);
      expect(asked(RECORD)).toHaveLength(2);
    });

    it("fails as before while the session is live", async () => {
      const { read, lose } = await readUnderWay();
      await lose();

      await expect(read).resolves.toEqual([
        { status: "rejected", reason: noAnswer },
      ]);
      expect(asked(RECORD)).toHaveLength(1);
    });

    it("is forgotten when its caller has given up", async () => {
      const caller = new AbortController();
      const { read, lose } = await readUnderWay(caller.signal);
      endSession("expired.signal-a");
      await elapse(0);
      caller.abort(new Error("No longer needed"));
      await lose();
      await expect(read).resolves.toMatchObject([
        { status: "rejected", reason: { message: "No longer needed" } },
      ]);
      await readsAgain();

      expect(asked(RECORD)).toHaveLength(1);
    });
  });

  it("refuses the waiting reads when the page is wiped", async () => {
    const { page } = await holdNote();
    const read = page.ownApiFetch(RECORD);
    answers.set(ASSIGNMENT, refused);
    await signIn("signal-b");

    await expect(read).resolves.toMatchObject({ status: 401 });
    expect(asked(RECORD)).toEqual([]);
  });

  it.each(["GET", "POST"])(
    "does not take a late refusal of a %s sent before the expiry for a lost assignment",
    async (method) => {
      const page = await openPage();
      const field = typeNote();
      const late = Promise.withResolvers<Response>();
      answers.set(RECORD, () => late.promise);
      const request = page.ownApiFetch(RECORD, { method });
      endSession("expired.signal-a");
      await elapse(0);
      late.resolve(refused());
      await elapse(0);
      expect(pageOf(field)).toEqual(HELD);

      answers.set(RECORD, () => Response.json({ name: "Ada" }));
      answers.set(ACTIVITY, deadlines);
      await signIn("signal-a2");
      expect(covered()).toBe(false);
      await expect(request).resolves.toMatchObject({
        status: method === "GET" ? 200 : 401,
      });
    },
  );
});

describe("a save that met the expiry", () => {
  const TOLD = "Your last change may not have been saved";

  beforeEach(() => {
    vi.stubGlobal("matchMedia", () =>
      Object.assign(new EventTarget(), { matches: false }),
    );
  });

  const inTheCover = () =>
    screen
      .getByRole("alertdialog")
      .querySelector('[role="alert"]')
      ?.textContent?.startsWith(TOLD) ?? false;

  const afterTheReturn = () => screen.queryAllByText(TOLD).length;

  async function openWithToasts() {
    const { Toaster } =
      await import("../../../../packages/ui/components/shadcn/sonner");

    const page = await openPage({
      children: (
        <>
          <Note />
          <Toaster />
        </>
      ),
    });

    return { page, field: typeNote() };
  }

  async function comeBack() {
    answers.set(ACTIVITY, deadlines);
    await signIn("signal-a2");
    await elapse(100);
    expect(covered()).toBe(false);
  }

  it("is told in the cover, as part of what a screen reader reads when it opens, and again after the return until it is dismissed", async () => {
    const { page, field } = await openWithToasts();
    answers.set(RECORD, sessionExpired());
    await page.ownApiFetch(RECORD, { method: "POST" });
    await elapse(0);

    expect(pageOf(field)).toEqual(HELD);
    expect(inTheCover()).toBe(true);
    const cover = screen.getByRole("alertdialog");
    const described = cover.getAttribute("aria-describedby");
    assert.isNotNull(described);
    expect(
      document.querySelector(`[id="${described}"]`)?.textContent,
    ).toContain(TOLD);

    await comeBack();
    expect(field.value).toBe(NOTE);
    expect(afterTheReturn()).toBe(1);
    expect(
      screen.getByText(TOLD).closest("[aria-live]")?.getAttribute("aria-live"),
    ).toBe("polite");
    await elapse(5 * MINUTE);
    expect(afterTheReturn()).toBe(1);
    expect(asked(RECORD)).toEqual([{ path: RECORD, method: "POST" }]);

    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await elapse(1000);
    expect(afterTheReturn()).toBe(0);
  });

  it.each([
    ["made while the page is held", "PATCH", null],
    ["answered 401 after the page was covered", "POST", () => refused()],
    ["answered 503 after the page was covered", "POST", () => unavailable()],
    [
      "that lost its connection after the page was covered",
      "DELETE",
      () => Promise.reject(new TypeError("Failed to fetch")),
    ],
  ])("is told for a change %s", async (_label, method, answer) => {
    const { page } = await openWithToasts();
    const late = Promise.withResolvers<null>();

    if (answer) {
      answers.set(RECORD, () => late.promise.then(answer));
    }

    const early = answer
      ? Promise.allSettled([page.ownApiFetch(RECORD, { method })])
      : null;

    endSession("expired.signal-a");
    await elapse(0);
    expect(covered()).toBe(true);
    expect(inTheCover()).toBe(false);

    if (early) {
      late.resolve(null);
      await early;
    } else {
      await page.ownApiFetch(RECORD, { method });
    }

    await elapse(0);
    expect(inTheCover()).toBe(true);
    await comeBack();
    expect(afterTheReturn()).toBe(1);
  });

  it("says nothing when nothing was being saved", async () => {
    await openWithToasts();
    endSession("expired.signal-a");
    await elapse(0);
    expect(covered()).toBe(true);
    expect(inTheCover()).toBe(false);
    await comeBack();

    expect(afterTheReturn()).toBe(0);
  });

  it.each([
    {
      when: "the change was saved after all",
      method: "POST",
      answer: () => Response.json({}),
    },
    {
      when: "the change was refused for a reason of its own",
      method: "POST",
      answer: () => Response.json({ error: "Too long" }, { status: 422 }),
    },
    {
      when: "only a read met the expiry",
      method: "GET",
      answer: () => refused(),
    },
    {
      when: "the page itself gave the change up",
      method: "POST",
      answer: () => Promise.reject(new DOMException("Given up", "AbortError")),
      givenUp: true,
    },
  ])("says nothing when $when", async ({ method, answer, givenUp = false }) => {
    const { page } = await openWithToasts();
    const late = Promise.withResolvers<null>();
    const caller = new AbortController();
    answers.set(RECORD, () => late.promise.then(answer));

    const early = Promise.allSettled([
      page.ownApiFetch(RECORD, { method, signal: caller.signal }),
    ]);

    endSession("expired.signal-a");
    await elapse(0);

    if (givenUp) {
      caller.abort();
    }

    late.resolve(null);
    await elapse(0);
    expect(covered()).toBe(true);
    expect(inTheCover()).toBe(false);
    answers.set(RECORD, () => Response.json({}));
    await comeBack();
    await early;

    expect(afterTheReturn()).toBe(0);
  });

  it("says nothing of a change that fails while the session is live", async () => {
    const { page } = await openWithToasts();
    answers.set(RECORD, unavailable);
    await page.ownApiFetch(RECORD, { method: "POST" });
    await elapse(100);

    expect(covered()).toBe(false);
    expect(afterTheReturn()).toBe(0);
  });

  it("does not count the page's own report that the person is there", async () => {
    const { page } = await openWithToasts();
    await page.ownApiFetch(ACTIVITY, { method: "POST" });
    await elapse(0);

    expect(covered()).toBe(true);
    expect(inTheCover()).toBe(false);
  });

  it("is not told again when a later session expires with nothing being saved", async () => {
    const { page } = await openWithToasts();
    answers.set(RECORD, sessionExpired());
    await page.ownApiFetch(RECORD, { method: "POST" });
    await comeBack();
    endSession("expired.signal-a2");
    await elapse(0);

    expect(covered()).toBe(true);
    expect(inTheCover()).toBe(false);
  });
});

describe("what else follows the session while a page is held", () => {
  const SESSION = "/api/auth/session";
  const person = { id: SCOPE.userId, email: null };

  it("keeps a retained draft that a refused read or save would have cleared, and counts it as unsaved work", async () => {
    const { RetainedDraftProvider, createDraftResource, useRetainedDraft } =
      await import("../../../../packages/ui/hooks/retained-draft");

    const resource = createDraftResource<string>("note");
    const drafts: ReturnType<typeof useRetainedDraft<string>>[] = [];

    function Draft() {
      const draft = useRetainedDraft(resource);
      drafts.push(draft);

      return <p>{draft.value ?? "no draft"}</p>;
    }

    const draft = () => {
      const latest = drafts.at(-1);
      assert.isDefined(latest);

      return latest;
    };

    await openPage({
      children: (
        <RetainedDraftProvider
          owner={{
            userId: SCOPE.userId,
            tenantId: SCOPE.tenantId,
            contextId: "profile",
          }}
        >
          <Draft />
        </RetainedDraftProvider>
      ),
    });
    act(() => draft().update(NOTE));
    await elapse(UNTIL_ASKED);
    expect(covered()).toBe(true);
    act(() => {
      draft().revokeRead();
      draft().revokeWrite();
    });
    answers.set(ACTIVITY, deadlines);
    await signIn("signal-a2");

    expect(covered()).toBe(false);
    expect(screen.getByText(NOTE)).toBeTruthy();
    expect(draft().canWrite).toBe(true);

    act(() => draft().revokeRead());
    expect(screen.getByText("no draft")).toBeTruthy();
  });

  it("does not tell a page its session changed while it is held or after the return, and tells it of another person", async () => {
    const { useDocumentSessionGuard } =
      await import("../../../../packages/database/document-scope");

    const guards: ReturnType<typeof useDocumentSessionGuard>[] = [];

    function Guarded() {
      guards.push(useDocumentSessionGuard());

      return <Note />;
    }

    const changed = () => guards.map((sessionChanged) => sessionChanged());

    await openPage({ children: <Guarded /> });
    typeNote();
    expect(changed()).not.toContain(true);
    await elapse(UNTIL_ASKED);
    expect(covered()).toBe(true);
    expect(changed()).not.toContain(true);

    answers.set(ACTIVITY, deadlines);
    await signIn("signal-a2");
    expect(covered()).toBe(false);
    expect(changed()).not.toContain(true);

    jsdom.cookieJar.setCookieSync(
      "asym-session=signal-b; path=/",
      document.URL,
    );
    expect(changed()).not.toContain(false);
  });

  it.each([
    ["before the session ended", false],
    ["while the page was held", true],
  ])(
    "does not take a person for signed out by a read that began %s and is refused after the return",
    async (_label, whileHeld) => {
      const { subscribeToClientAuthState } =
        await import("../../../../packages/auth/client-session");

      const late = Promise.withResolvers<Response>();
      answers.set(SESSION, () => late.promise);
      const states = vi.fn<Parameters<typeof subscribeToClientAuthState>[0]>();

      const subscribe = () => {
        undo.push(subscribeToClientAuthState(states));
      };

      await openPage();
      const field = typeNote();

      if (!whileHeld) {
        subscribe();
      }

      await elapse(UNTIL_ASKED);
      expect(pageOf(field)).toEqual(HELD);

      if (whileHeld) {
        subscribe();
      }

      await elapse(0);
      expect(asked(SESSION)).toHaveLength(1);
      answers.set(ACTIVITY, deadlines);
      await signIn("signal-a2");
      expect(states).not.toHaveBeenCalled();

      answers.set(SESSION, () =>
        Response.json({ user: person, profile: null }),
      );
      late.resolve(Response.json({ code: "SESSION_EXPIRED" }, { status: 401 }));
      await elapse(0);

      expect(states).toHaveBeenCalledExactlyOnceWith({
        user: person,
        profile: null,
        loading: false,
      });
      expect(asked(SESSION)).toHaveLength(2);
      expect(pageOf(field)).toEqual(RETURNED);
    },
  );

  it("does not read the person again for an ended session, and reads again for the next person", async () => {
    const { subscribeToClientAuthState } =
      await import("../../../../packages/auth/client-session");

    answers.set(SESSION, () => Response.json({ user: person, profile: null }));
    const { page } = await holdNote();
    const states = vi.fn<Parameters<typeof subscribeToClientAuthState>[0]>();
    undo.push(subscribeToClientAuthState(states));
    await elapse(0);
    expect(states).not.toHaveBeenCalled();
    window.dispatchEvent(new Event("focus"));
    await elapse(0);
    expect(asked(SESSION)).toHaveLength(1);

    answers.set(ACTIVITY, deadlines);
    await signIn("signal-a2");
    expect(states).toHaveBeenCalledExactlyOnceWith({
      user: person,
      profile: null,
      loading: false,
    });
    expect(asked(SESSION)).toHaveLength(2);
    window.dispatchEvent(new Event("focus"));
    await elapse(0);
    expect(asked(SESSION)).toHaveLength(2);

    expect(page.continuesDocumentSession("signal-a")).toBe(true);
    jsdom.cookieJar.setCookieSync(
      "asym-session=signal-b; path=/",
      document.URL,
    );
    expect(page.continuesDocumentSession("signal-a")).toBe(false);
    expect(page.continuesDocumentSession("signal-a2")).toBe(false);
    expect(page.continuesDocumentSession("signal-b")).toBe(true);
  });

  it("reads the person again after the return when the last read had failed", async () => {
    const { subscribeToClientAuthState } =
      await import("../../../../packages/auth/client-session");

    answers.set(SESSION, unavailable);
    const readFailed = vi.fn<(failed: boolean) => void>();
    const states = vi.fn<Parameters<typeof subscribeToClientAuthState>[0]>();
    await openPage();
    undo.push(
      subscribeToClientAuthState(states, {
        logger: { warn: vi.fn<Console["warn"]>() },
        onReadFailed: readFailed,
      }),
    );
    await elapse(0);
    expect(readFailed).toHaveBeenLastCalledWith(true);
    window.dispatchEvent(new Event("focus"));
    await elapse(0);
    expect(asked(SESSION)).toHaveLength(1);

    const field = typeNote();
    await elapse(UNTIL_ASKED);
    expect(pageOf(field)).toEqual(HELD);
    answers.set(ACTIVITY, deadlines);
    answers.set(SESSION, () => Response.json({ user: person, profile: null }));
    await signIn("signal-a2");
    window.dispatchEvent(new Event("focus"));
    await elapse(0);

    expect(states).toHaveBeenLastCalledWith({
      user: person,
      profile: null,
      loading: false,
    });
    expect(readFailed).toHaveBeenLastCalledWith(false);
    expect(asked(SESSION)).toHaveLength(2);
    window.dispatchEvent(new Event("focus"));
    await elapse(0);
    expect(asked(SESSION)).toHaveLength(2);
    expect(pageOf(field)).toEqual(RETURNED);
  });
});

describe("Back to a page the browser kept", () => {
  async function turnPage(type: "pagehide" | "pageshow") {
    await act(async () => {
      window.dispatchEvent(Object.assign(new Event(type), { persisted: true }));
      await vi.advanceTimersByTimeAsync(0);
    });
  }

  it("shows the cover of a held page instead of loading it again", async () => {
    await openPage();
    const field = typeNote();
    await turnPage("pagehide");
    jsdom.cookieJar.setCookieSync(
      `asym-session-end=expired.signal-a.${Date.now()}; path=/`,
      document.URL,
    );
    jsdom.cookieJar.setCookieSync(
      "asym-session=; max-age=0; path=/",
      document.URL,
    );
    await turnPage("pageshow");
    await elapse(5000);

    expect(pageOf(field)).toEqual(HELD);
    expect(document.documentElement.style.display).toBe("");
  });
});
