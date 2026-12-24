// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { JSDOM } from "jsdom";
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

const START = Date.parse("2026-12-20T10:00:00Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOTE = "half a message to a supporter";
const ACTIVITY = "/api/auth/activity";
const ASSIGNMENT = "/api/assignment";
const PROFILE = "/api/donor/profile";

const SCOPE: DocumentScope = {
  userId: "00000000-0000-4000-8000-0000000000a1",
  tenantId: "00000000-0000-0000-0000-000000000001",
  assignmentId: "00000000-0000-4000-8000-000000000101",
  addressPrefix: "",
  sessionSignal: "signal-a",
};

type Answer = () => Response | Promise<Response>;

const reload = vi.fn();
const answers = new Map<string, Answer>();
let asked: string[] = [];
let cookieStore: EventTarget;
let trustedInput: ((field: HTMLElement) => void)[] = [];
let undo: (() => void)[] = [];

function writeCookie(text: string) {
  jsdom.cookieJar.setCookieSync(text, document.URL);
}

function setCookie(text: string) {
  writeCookie(text);
  cookieStore.dispatchEvent(new Event("change"));
}

const ended =
  (signal = "signal-a"): Answer =>
  () => {
    setCookie(`asym-session-end=expired.${signal}.${Date.now()}; path=/`);

    return Response.json({ error: "Unauthorized" }, { status: 401 });
  };

const live: Answer = () =>
  Response.json({ state: "live", isTenantAdmin: false });

const refused: Answer = () =>
  Response.json(
    { error: "Unauthorized" },
    { status: 401, headers: { "x-asym-scope-refused": "not_owned" } },
  );

const noLimit: Answer = () => Response.json({ idleEndsAt: null, endsAt: null });

const limitOf = (now: number) => ({
  idleEndsAt: new Date(now + HOUR).toISOString(),
  endsAt: new Date(now + 12 * HOUR).toISOString(),
  checkedAt: new Date(now).toISOString(),
});

const staffLimit: Answer = () => Response.json(limitOf(Date.now()));

const NO_ANSWERS: [string, Answer][] = [
  [
    "the connection dropped",
    () => Promise.reject(new TypeError("Failed to fetch")),
  ],
  [
    "the server could not check the session",
    () => Response.json({ code: "SESSION_UNAVAILABLE" }, { status: 503 }),
  ],
  ["the server failed", () => new Response("", { status: 500 })],
];

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(START);
  window.sessionStorage.clear();
  window.localStorage.clear();
  asked = [];
  trustedInput = [];
  answers.clear();
  answers.set(ACTIVITY, noLimit);
  answers.set(ASSIGNMENT, live);
  cookieStore = new EventTarget();
  Object.defineProperty(window, "cookieStore", {
    configurable: true,
    get: () => cookieStore,
  });
  window.history.replaceState(null, "", "/donor-dashboard/settings");
  setCookie("asym-session=signal-a; path=/");
  setCookie("asym-session-end=; max-age=0; path=/");
  setCookie("asym-session-out=; max-age=0; path=/");
  reload.mockReset();
  vi.stubGlobal(
    "location",
    Object.assign(new URL(document.location.href), { reload }),
  );

  for (const target of [window, document]) {
    const spy = vi.spyOn(target, "addEventListener");
    undo.push(() => {
      for (const [type, listener, options] of spy.mock.calls) {
        target.removeEventListener(type, listener, options);
      }
    });

    if (target === document) {
      trustedInput.push((field) => {
        for (const [type, listener] of spy.mock.calls) {
          if (type === "input" && isCallable(listener)) {
            // @ts-expect-error AL-2671: A synthetic DOM Event cannot set isTrusted, so the registered listener gets the record a person's input would give it.
            listener({ type, isTrusted: true, target: field });
          }
        }
      });
    }
  }

  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const request =
        input instanceof Request
          ? input
          : new Request(new URL(input, document.URL), init);

      const path = new URL(request.url).pathname;
      asked.push(path);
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

async function openPage(limited = false) {
  const { DocumentScopeProvider, SessionDocument } =
    await import("../../../../packages/database/document-scope");

  const { ownApiFetch } = await import("../../../../packages/database/own-api");

  const { StaffIdleLimit } =
    await import("../../../../packages/ui/components/staff-idle-limit");

  render(
    <SessionDocument signal={SCOPE.sessionSignal}>
      <DocumentScopeProvider scope={SCOPE} segment="/donor-dashboard">
        <StaffIdleLimit
          appName="Asymmetric.al"
          deadlines={limited ? limitOf(START) : null}
          holdTypedWork
        />
        <textarea aria-label="Message" />
      </DocumentScopeProvider>
    </SessionDocument>,
  );
  await elapse(0);

  return {
    save: () =>
      act(async () => {
        await ownApiFetch(PROFILE, { method: "POST" }).catch(() => undefined);
      }),
    read: async () => (await ownApiFetch(PROFILE)).status,
  };
}

function typeMessage() {
  const field = screen.getByLabelText<HTMLTextAreaElement>("Message");
  fireEvent.input(field, { target: { value: NOTE } });

  for (const trust of trustedInput) {
    trust(field);
  }

  field.focus();

  return field;
}

const covered = () =>
  document.querySelector("[data-staff-session-concealed]") !== null;

const pageOf = (field: HTMLTextAreaElement) => ({
  text: field.isConnected ? field.value : null,
  covered: covered(),
  reloads: reload.mock.calls.length,
});

const OPEN = { text: NOTE, covered: false, reloads: 0 };
const HELD = { text: NOTE, covered: true, reloads: 0 };
const WIPED = { text: null, covered: false, reloads: 1 };

async function holdMessage(limited = false) {
  const page = await openPage(limited);
  const field = typeMessage();
  answers.set(PROFILE, ended());
  await page.save();
  await elapse(0);
  expect(pageOf(field)).toEqual(HELD);
  asked = [];

  return { ...page, field };
}

async function signIn(signal: string) {
  setCookie(`asym-session=${signal}; path=/`);
  await elapse(0);
}

describe("a page of a login without a staff time limit (AL-2671, FR-155)", () => {
  it("asks nothing and shows nothing of a time limit, however long it stays open", async () => {
    await openPage();
    const field = typeMessage();
    await elapse(24 * HOUR);

    expect(asked).toEqual([]);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(pageOf(field)).toEqual(OPEN);
  });

  it("covers typed text once the server says that the session ended, and offers sign-in in a new tab", async () => {
    await holdMessage();

    const link = screen.getByRole<HTMLAnchorElement>("link", {
      name: "Sign in again",
    });

    expect(link.target).toBe("_blank");
    expect(link.getAttribute("href")).toBe(
      "/login?reason=expired&next=%2Fdonor-dashboard%2Fsettings",
    );
    await elapse(1000);
    expect(document.activeElement).toBe(link);
  });

  it("reloads as before when nothing was typed", async () => {
    const page = await openPage();
    const field = screen.getByLabelText<HTMLTextAreaElement>("Message");
    answers.set(PROFILE, ended());
    await page.save();
    await elapse(0);

    expect(pageOf(field)).toEqual(WIPED);
  });

  it.each(NO_ANSWERS)("is not covered when %s", async (_label, answer) => {
    const page = await openPage();
    const field = typeMessage();
    answers.set(PROFILE, answer);
    await page.save();
    await elapse(HOUR);

    expect(pageOf(field)).toEqual(OPEN);
  });

  it("gives the text and the focus back to the same person, once the server has confirmed the assignment and the session", async () => {
    const { field } = await holdMessage();
    const assignment = Promise.withResolvers<Response>();
    const activity = Promise.withResolvers<Response>();
    answers.set(ASSIGNMENT, () => assignment.promise);
    answers.set(ACTIVITY, () => activity.promise);
    await signIn("signal-a2");
    expect(asked).toEqual([ASSIGNMENT]);
    expect(pageOf(field)).toEqual(HELD);

    assignment.resolve(await live());
    await elapse(0);
    expect(asked).toEqual([ASSIGNMENT, ACTIVITY]);
    expect(pageOf(field)).toEqual(HELD);

    activity.resolve(await noLimit());
    await elapse(0);
    expect(pageOf(field)).toEqual(OPEN);
    expect(document.activeElement).toBe(field);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("covers the text again when the next session ends too", async () => {
    const { field, save } = await holdMessage();
    await signIn("signal-a2");
    expect(pageOf(field)).toEqual(OPEN);
    answers.set(PROFILE, ended("signal-a2"));
    await save();
    await elapse(0);

    expect(pageOf(field)).toEqual(HELD);
  });

  it("starts the time limit of a person who has a staff membership by the time they return", async () => {
    const { field } = await holdMessage();
    answers.set(ACTIVITY, staffLimit);
    await signIn("signal-a2");
    expect(pageOf(field)).toEqual(OPEN);
    await elapse(56 * MINUTE);

    expect(
      screen.getByRole("alertdialog", { name: "Are you still there?" }),
    ).toBeTruthy();
  });
});

describe.each([
  ["without a staff time limit", false, noLimit],
  ["with a staff time limit", true, staffLimit],
])("a covered page %s (AL-2671, FR-155)", (_kind, limited, verified) => {
  it("is wiped when another person signs in", async () => {
    const { field } = await holdMessage(limited);
    answers.set(ASSIGNMENT, refused);
    answers.set(ACTIVITY, verified);
    await signIn("signal-b");

    expect(pageOf(field)).toEqual(WIPED);
  });

  it("is wiped, and never shown, when another person signs in while the return is being checked", async () => {
    const { field } = await holdMessage(limited);
    const activity = Promise.withResolvers<Response>();
    answers.set(ACTIVITY, () => activity.promise);
    await signIn("signal-a2");
    expect(asked).toEqual([ASSIGNMENT, ACTIVITY]);
    const shown: boolean[] = [];

    const watch = new MutationObserver(() => {
      shown.push(field.isConnected && !covered());
    });

    watch.observe(document.body, {
      attributes: true,
      childList: true,
      subtree: true,
    });
    writeCookie("asym-session=signal-b; path=/");
    activity.resolve(await verified());
    await elapse(0);
    watch.disconnect();

    expect(pageOf(field)).toEqual(WIPED);
    expect(shown).not.toContain(true);
  });

  it("sends a waiting read only for the confirmed person, stays covered with its answer, and drops it once another person signs in", async () => {
    const { field, read } = await holdMessage(limited);
    const late = Promise.withResolvers<Response>();
    const assignment = Promise.withResolvers<Response>();
    const profiles = [noLimit, () => late.promise];
    answers.set(PROFILE, () => (profiles.shift() ?? refused)());
    answers.set(ASSIGNMENT, () => assignment.promise);
    answers.set(ACTIVITY, () => new Response("", { status: 500 }));

    const first = read();
    const second = read();
    await signIn("signal-a2");
    expect(asked).toEqual([ASSIGNMENT]);

    assignment.resolve(await live());
    await elapse(0);
    expect(asked.toSorted()).toEqual(
      [ASSIGNMENT, ACTIVITY, PROFILE, PROFILE].toSorted(),
    );
    await expect(first).resolves.toBe(200);
    expect(pageOf(field)).toEqual(HELD);

    await signIn("signal-b");
    late.resolve(Response.json({ name: "Ada" }));

    await expect(second).resolves.toBe(401);
    expect(pageOf(field)).toEqual(WIPED);
  });

  it("is wiped by a sign-out in another tab", async () => {
    const { field } = await holdMessage(limited);
    setCookie(`asym-session-out=signed_out.signal-a.${Date.now()}; path=/`);
    await elapse(0);

    expect(pageOf(field)).toEqual(WIPED);
  });

  describe.each(NO_ANSWERS)("when %s", (_label, noAnswer) => {
    it.each([
      ["the assignment", ASSIGNMENT],
      ["the session", ACTIVITY],
    ])("stays covered until %s is confirmed", async (_what, path) => {
      const { field } = await holdMessage(limited);
      answers.set(ACTIVITY, verified);
      const confirmed = answers.get(path);
      assert.isDefined(confirmed);
      answers.set(path, noAnswer);
      await signIn("signal-a2");
      await elapse(5 * MINUTE);
      expect(pageOf(field)).toEqual(HELD);
      answers.set(path, confirmed);
      await elapse(MINUTE);

      expect(pageOf(field)).toEqual(OPEN);
    });
  });
});
