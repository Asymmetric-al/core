// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { JSDOM } from "jsdom";
import { useState } from "react";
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

function endSession(marker: string | null) {
  if (marker !== null) {
    setCookie(`asym-session-end=${marker}; path=/`);
  }

  setCookie("asym-session=; max-age=0; path=/");
}

const sessionExpired =
  (marker: string | null = "expired.signal-a") =>
  () => {
    endSession(marker);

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

function Note({ label = "Note", type }: { label?: string; type?: string }) {
  const [text, setText] = useState("");

  return type === undefined ? (
    <textarea
      aria-label={label}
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
        <StaffIdleLimit
          appName="Mission Control"
          deadlines={given}
          holdTypedWork={holds}
        />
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
  };
}

function trustInput(field: HTMLElement) {
  for (const [name, listener] of documentListeners.mock.calls) {
    if (name === "input" && isCallable(listener)) {
      // @ts-expect-error AL-2671: A synthetic DOM Event cannot set isTrusted, so the registered listener gets the record a person's input would give it.
      listener({ type: "input", isTrusted: true, target: field });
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

describe("a session that expires while a person is typing", () => {
  it("keeps the form on the page, covered, when the answer clears the session cookies and says the session expired", async () => {
    await holdNote();

    expect(
      screen.getByRole("alertdialog", { name: "Your session has ended" }),
    ).toBeTruthy();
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

  it("counts text typed into an editable region", async () => {
    await openPage({
      children: (
        <div
          aria-label="Note"
          contentEditable
          suppressContentEditableWarning
          role="textbox"
        />
      ),
    });
    const field = screen.getByLabelText("Note");
    field.textContent = NOTE;
    trustInput(field);
    await elapse(HOUR);

    expect(field.isConnected).toBe(true);
    expect(field.textContent).toBe(NOTE);
    expect(covered()).toBe(true);
    expect(reload).not.toHaveBeenCalled();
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
    setCookie("asym-session-end=signed_out.signal-a; path=/");
    await elapse(0);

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
      "asym-session-end=expired.signal-a; path=/",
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
