// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, assert, beforeEach, expect, test, vi } from "vitest";

import { observeDocumentLoads } from "../apps/donor/donor-policy-navigation-fixture";

const SELECTOR = "abcdefghijklmnopqrstuvwxyz012345";
const VERIFIER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-abcde";
const SIGNAL = "abcdefghijklmnopqrstuv";
const OTHER_SIGNAL = "vutsrqponmlkjihgfedcba";
const SIGN_OUT = "Sign out and continue";

const AFTER_SIGN_OUT = `/login?reason=signed_out&next=${encodeURIComponent(`/invite/${SELECTOR}`)}`;

const sent: { method: string; path: string; body: string }[] = [];
const answers: (() => Promise<Response>)[] = [];

function setSignal(value: string | null) {
  vi.spyOn(document, "cookie", "get").mockReturnValue(
    value ? `asym-session=${value}` : "",
  );
}

function signedOut() {
  setSignal(null);

  return Response.json({ ok: true });
}

beforeEach(() => {
  sent.length = 0;
  answers.length = 0;
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, "", `/invite/${SELECTOR}#${VERIFIER}`);
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const request = new Request(new URL(input, window.location.href), init);
    sent.push({
      method: request.method,
      path: new URL(request.url).pathname + new URL(request.url).search,
      body: await request.text(),
    });

    const answer = answers.shift();
    assert.isDefined(answer, `unexpected request to ${request.url}`);

    return await answer();
  });
});

afterEach(() => {
  cleanup();
  setSignal(null);
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
  assert.deepEqual(answers.splice(0), []);
});

async function open() {
  vi.resetModules();

  const [{ InvitationDoorway }, { requestDocumentReload }] = await Promise.all([
    import("../../../packages/ui/components/auth/InvitationDoorway"),
    import("../../../packages/database/document-reload-claim"),
  ]);

  render(
    <InvitationDoorway selector={SELECTOR} surfaceName="Mission Control" />,
  );
  await settle();

  return requestDocumentReload;
}

const signOutButton = () => screen.queryByRole("button", { name: SIGN_OUT });

const signInLink = () => screen.queryByRole("link", { name: /sign in/i });

const settle = async () => await act(async () => {});

test("offers a signed-in browser a way out of its account, and asks the server nothing by itself (AL-2671, FR-136)", async () => {
  setSignal(SIGNAL);
  await open();

  expect(signOutButton()).toHaveProperty("disabled", false);
  expect(signInLink()).toBeNull();
  expect(screen.getByText(/different account/i).textContent).toMatch(
    /reopen your full invitation link/i,
  );
  expect(
    screen.getByRole("button", { name: "Accept invitation" }),
  ).toHaveProperty("disabled", false);
  expect(sent).toEqual([]);
});

test("keeps the plain sign-in link for a signed-out browser, and offers it no sign-out", async () => {
  await open();

  expect(signOutButton()).toBeNull();
  expect(signInLink()?.getAttribute("href")).toBe(
    `/login?next=${encodeURIComponent(`/invite/${SELECTOR}`)}`,
  );
});

test("signs out, then opens the sign-in page for this invitation, and sends the invitation's secret nowhere", async () => {
  setSignal(SIGNAL);
  answers.push(async () => signedOut());
  const { loadDocument } = observeDocumentLoads();

  const logged = (["log", "info", "warn", "error", "debug"] as const).map(
    (level) => vi.spyOn(console, level),
  );

  await open();

  fireEvent.click(screen.getByRole("button", { name: SIGN_OUT }));
  await settle();

  expect(loadDocument).toHaveBeenCalledExactlyOnceWith(AFTER_SIGN_OUT, {
    replace: false,
  });
  expect(sent).toEqual([
    { method: "POST", path: "/api/auth/signout", body: "" },
  ]);

  const kept = JSON.stringify([
    Object.entries(window.localStorage),
    Object.entries(window.sessionStorage),
    document.cookie,
    window.location.href,
    window.history.state,
    loadDocument.mock.calls,
    sent,
    logged.map((spy) => spy.mock.calls),
  ]);

  expect(kept).not.toContain(VERIFIER);
});

test("keeps the page while it signs out, and says so with another try when that fails", async () => {
  setSignal(SIGNAL);
  const first = Promise.withResolvers<Response>();
  answers.push(
    () => first.promise,
    async () => signedOut(),
  );
  vi.spyOn(console, "error").mockReturnValue();
  const { loadDocument } = observeDocumentLoads();
  await open();

  const button = screen.getByRole("button", { name: SIGN_OUT });
  fireEvent.click(button);
  fireEvent.click(button);
  await settle();
  expect(button.getAttribute("aria-disabled")).toBe("true");
  expect(
    screen.getByRole("button", { name: "Accept invitation" }),
  ).toHaveProperty("disabled", true);
  expect(sent).toHaveLength(1);

  await act(async () => {
    first.resolve(Response.json({ error: "internal" }, { status: 503 }));
  });

  expect(screen.getByRole("alert").textContent).toBe(
    "We couldn’t sign you out. You may still be signed in. Try again in a few minutes.",
  );
  expect(loadDocument).not.toHaveBeenCalled();
  expect(
    screen.getByRole("button", { name: "Accept invitation" }),
  ).toHaveProperty("disabled", false);

  fireEvent.click(screen.getByRole("button", { name: SIGN_OUT }));
  await settle();
  expect(loadDocument).toHaveBeenCalledExactlyOnceWith(AFTER_SIGN_OUT, {
    replace: false,
  });
});

test("offers the way out after the invitation was refused for the account that is signed in", async () => {
  setSignal(SIGNAL);
  answers.push(async () =>
    Response.json(
      {
        code: "INVITATION_INVALID",
        error: "Invitation is invalid or no longer available",
      },
      { status: 403 },
    ),
  );
  await open();

  fireEvent.click(screen.getByRole("button", { name: "Accept invitation" }));
  await settle();

  expect(screen.getByRole("alert").textContent).toMatch(/no longer available/i);
  expect(signOutButton()).toHaveProperty("disabled", false);
});

test("offers the sign-in link once the server says that the session is over", async () => {
  setSignal(SIGNAL);
  answers.push(async () =>
    Response.json({ code: "UNAUTHENTICATED" }, { status: 401 }),
  );
  await open();

  fireEvent.click(screen.getByRole("button", { name: "Accept invitation" }));
  await settle();

  expect(signOutButton()).toBeNull();
  expect(signInLink()).toHaveProperty("textContent", "Sign in");

  setSignal(OTHER_SIGNAL);
  fireEvent.focus(window);
  expect(signOutButton()).toHaveProperty("disabled", false);
  expect(signInLink()).toBeNull();
});

test("offers the way out to an account that signed in while the server refused the session before it", async () => {
  answers.push(async () => {
    setSignal(OTHER_SIGNAL);

    return Response.json({ code: "UNAUTHENTICATED" }, { status: 401 });
  });
  await open();

  fireEvent.click(screen.getByRole("button", { name: "Accept invitation" }));
  await settle();

  expect(signOutButton()).toHaveProperty("disabled", false);
  expect(signInLink()).toBeNull();
});

test("follows a sign-in or a sign-out in another tab when the person comes back", async () => {
  await open();
  expect(signOutButton()).toBeNull();

  setSignal(SIGNAL);
  fireEvent.focus(window);
  expect(signOutButton()).not.toBeNull();

  setSignal(null);
  fireEvent.focus(window);
  expect(signOutButton()).toBeNull();
  expect(signInLink()).not.toBeNull();
});

test("offers no sign-out on an incomplete link, which has nothing to go on with", async () => {
  setSignal(SIGNAL);
  window.history.replaceState(null, "", `/invite/${SELECTOR}`);
  await open();

  expect(screen.getByRole("alert").textContent).toMatch(/incomplete/i);
  expect(signOutButton()).toBeNull();
  expect(signInLink()).toBeNull();
});

test("opens the sign-in page also when the page's own watch notices the end of the session before the sign-out answers", async () => {
  setSignal(SIGNAL);
  const answer = Promise.withResolvers<Response>();
  answers.push(() => answer.promise);
  const { loadDocument, reload } = observeDocumentLoads();
  const requestDocumentReload = await open();

  fireEvent.click(screen.getByRole("button", { name: SIGN_OUT }));
  await settle();
  expect(loadDocument).not.toHaveBeenCalled();

  const answered = signedOut();
  expect(requestDocumentReload("refused")).toBe(true);
  expect(loadDocument).toHaveBeenCalledExactlyOnceWith(AFTER_SIGN_OUT, {
    replace: false,
  });

  await act(async () => answer.resolve(answered));
  expect(loadDocument).toHaveBeenCalledOnce();
  expect(reload).not.toHaveBeenCalled();
});

test("opens the sign-in page once also when the page's own watch notices the end of the session after the sign-out answered", async () => {
  setSignal(SIGNAL);
  answers.push(async () => signedOut());
  const { loadDocument, reload } = observeDocumentLoads();
  const requestDocumentReload = await open();

  fireEvent.click(screen.getByRole("button", { name: SIGN_OUT }));
  await settle();
  expect(requestDocumentReload("refused")).toBe(true);

  expect(loadDocument).toHaveBeenCalledExactlyOnceWith(AFTER_SIGN_OUT, {
    replace: false,
  });
  expect(reload).not.toHaveBeenCalled();
});

test("reloads this page as before when its session ends after a sign-out that failed", async () => {
  setSignal(SIGNAL);
  vi.spyOn(console, "error").mockReturnValue();
  answers.push(async () =>
    Response.json({ error: "internal" }, { status: 503 }),
  );
  const { loadDocument, reload } = observeDocumentLoads();
  const requestDocumentReload = await open();

  fireEvent.click(screen.getByRole("button", { name: SIGN_OUT }));
  await settle();
  expect(screen.getByRole("alert").textContent).toMatch(/sign you out/i);

  expect(requestDocumentReload("refused")).toBe(true);
  expect(reload).toHaveBeenCalledOnce();
  expect(loadDocument).not.toHaveBeenCalled();
});

test("reloads this page as before when another session took the place of the one that was signed out", async () => {
  setSignal(SIGNAL);
  answers.push(async () => {
    setSignal(OTHER_SIGNAL);

    return Response.json({ ok: true });
  });
  const { loadDocument, reload } = observeDocumentLoads();
  const requestDocumentReload = await open();

  fireEvent.click(screen.getByRole("button", { name: SIGN_OUT }));
  await settle();

  expect(requestDocumentReload("refused")).toBe(true);
  expect(reload).toHaveBeenCalledOnce();
  expect(loadDocument).not.toHaveBeenCalled();
});

test("reloads this page as before when another session takes its place while the sign-out is still under way", async () => {
  setSignal(SIGNAL);
  const answer = Promise.withResolvers<Response>();
  answers.push(() => answer.promise);
  const { loadDocument, reload } = observeDocumentLoads();
  const requestDocumentReload = await open();

  fireEvent.click(screen.getByRole("button", { name: SIGN_OUT }));
  await settle();
  setSignal(OTHER_SIGNAL);
  expect(requestDocumentReload("refused")).toBe(true);

  expect(reload).toHaveBeenCalledOnce();
  await act(async () => answer.resolve(Response.json({ ok: true })));
  expect(loadDocument).not.toHaveBeenCalled();
  expect(reload).toHaveBeenCalledOnce();
});
