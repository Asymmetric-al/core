// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { registerSessionChangeCleanup } from "../../../../packages/auth/client-session";
import { EmailFirstScreen } from "../../../../packages/ui/components/auth/EmailFirstScreen";

import type { EmailFirstScreenProps } from "../../../../packages/ui/components/auth/EmailFirstScreen";

const GIFT = "/checkout?amount=25.00";
const PORTAL = "/donor-dashboard";
const SERVER_WORDS = "Words of the server that no page shows";

const HELP =
  "Nothing in your inbox after a few minutes? Look in your spam folder, send a new email, or use a password. We only send a few emails in 15 minutes.";

const ON_THEIR_WAY =
  "If we can send to ada@example.com, a link and a code are on their way.";

const ON_THEIR_WAY_AFTER_A_RELOAD =
  "If we can send to your address, a link and a code are on their way.";

const SIGN_IN_UNAVAILABLE =
  "Sign-in isn’t available right now. Try again in a few minutes.";

const SIGN_IN_BUSY =
  "Many people are signing in from here right now. Wait a minute, then enter the code again.";

const MAIL_UNAVAILABLE =
  "We can’t send an email right now. Try again in a few minutes, or use a password.";

const CODE_REFUSED = "That code didn’t work. Check it, or send a new email.";

const router = {
  bfcacheId: "email-first",
  back: vi.fn(),
  forward: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
  prefetch: vi.fn(),
};

type Route = (body: unknown) => Promise<Response>;

const linkRoute = vi.fn<Route>();
const codeRoute = vi.fn<Route>();
const passwordRoute = vi.fn<Route>();
const signOutRoute = vi.fn<Route>();

const ROUTES = new Map<string, Route>([
  ["/api/auth/sign-in-link", linkRoute],
  ["/api/auth/sign-in-code", codeRoute],
  ["/api/auth/sign-in", passwordRoute],
  ["/api/auth/signout", signOutRoute],
]);

const refusal = (status: number, code: string) =>
  Response.json({ ok: false, code, error: SERVER_WORDS }, { status });

const mailed = () => Response.json({ ok: true, message: SERVER_WORDS });

const unexpected: string[] = [];
const navigationsAtCleanup: number[] = [];
let unregister = () => {};

beforeEach(() => {
  unexpected.length = 0;
  navigationsAtCleanup.length = 0;
  linkRoute.mockImplementation(async () => mailed());
  unregister = registerSessionChangeCleanup(() => {
    navigationsAtCleanup.push(router.replace.mock.calls.length);
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async (
        input: string | URL,
        init?: { method?: string; body?: string | null },
      ) => {
        const route = ROUTES.get(String(input));

        if (route && init?.method === "POST") {
          return await route(init.body ? JSON.parse(init.body) : null);
        }

        unexpected.push(String(input));
        throw new Error(`Unexpected request from the screen: ${String(input)}`);
      },
    ),
  );
});

afterEach(() => {
  cleanup();
  unregister();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  assert.deepEqual(unexpected, []);
});

function show(props: Partial<EmailFirstScreenProps> = {}) {
  return render(
    <EmailFirstScreen
      organization="Bethel Mission"
      title="Sign in to Bethel Mission"
      subtitle="Access your donor account"
      nextPath={null}
      codeAsked={false}
      {...props}
    />,
    {
      wrapper: ({ children }) => (
        <AppRouterContext value={router}>{children}</AppRouterContext>
      ),
    },
  );
}

const email = () =>
  screen.getByRole<HTMLInputElement>("textbox", { name: "Email" });

const code = () =>
  screen.getByRole<HTMLInputElement>("textbox", {
    name: "Code from the email",
  });

const password = () => screen.getByLabelText<HTMLInputElement>("Password");

const button = (name: string) =>
  screen.getByRole<HTMLButtonElement>("button", { name });

const type = (field: HTMLElement, value: string) =>
  fireEvent.change(field, { target: { value } });

const press = (name: string) => fireEvent.click(button(name));

const secondStep = () =>
  screen.findByRole("heading", { name: "Check your email" });

async function ask(address = "ada@example.com") {
  type(email(), address);
  press("Email me a link");
  await secondStep();
}

function sendCode(value = "12345678") {
  type(code(), value);
  press("Sign in");
}

function sendPassword(address = "ada@example.com") {
  type(email(), address);
  press("Use a password instead");
  type(password(), "fixture-password");
  press("Sign in");
}

function expectAtField(field: HTMLElement, words: string) {
  expect(field.getAttribute("aria-invalid")).toBe("true");
  const ids = (field.getAttribute("aria-describedby") ?? "").split(" ");

  expect(
    ids.map((id) => document.querySelector(`#${CSS.escape(id)}`)?.textContent),
  ).toContain(words);
}

function expectNoServerWords() {
  expect(document.body.textContent).not.toContain(SERVER_WORDS);
}

describe("the first step", () => {
  it("asks for the email address and nothing else, in the organization's name", () => {
    show();
    expect(
      screen.getByRole("heading", { name: "Sign in to Bethel Mission" }),
    ).toBeTruthy();
    expect(screen.getAllByRole("textbox")).toEqual([email()]);
    expect(email().autocomplete).toBe("email");
    expect(screen.queryByLabelText("Password")).toBeNull();
    expect(screen.queryAllByRole("link")).toEqual([]);
    expect(document.body.textContent).not.toMatch(/asym|give hope/i);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ["with the task the person came for", GIFT, { next: GIFT }],
    ["without one", null, {}],
  ])("asks Core for one mail, %s", async (_case, nextPath, extra) => {
    show({ nextPath });
    await ask(" ada@example.com ");
    expect(linkRoute.mock.calls).toEqual([
      [{ email: "ada@example.com", ...extra }],
    ]);
  });

  it("asks once when the button is pressed twice", async () => {
    const answer = Promise.withResolvers<Response>();
    linkRoute.mockReturnValue(answer.promise);
    show();
    type(email(), "ada@example.com");
    press("Email me a link");
    press("Email me a link");
    answer.resolve(mailed());
    await secondStep();
    expect(linkRoute).toHaveBeenCalledOnce();
  });

  it("says at the field that the address cannot be right, and leaves it there", async () => {
    linkRoute.mockResolvedValue(refusal(400, "SIGN_IN_LINK_INVALID"));
    show();
    type(email(), "ada@example.com");
    press("Email me a link");
    await screen.findByText("Enter a valid email address.");
    expectAtField(email(), "Enter a valid email address.");
    expect(email().value).toBe("ada@example.com");
    expect(document.activeElement).toBe(email());
    expectNoServerWords();
  });

  it.each([
    ["says so", async () => refusal(503, "SIGN_IN_LINK_UNAVAILABLE")],
    ["gives an unknown code", async () => refusal(418, "SOMETHING_NEW")],
    [
      "answers a page",
      async () => new Response("<p>Bad gateway</p>", { status: 502 }),
    ],
    [
      "does not answer",
      async () => {
        throw new TypeError("fetch failed");
      },
    ],
  ])(
    "offers the password when Core cannot send: it %s",
    async (_case, answer) => {
      linkRoute.mockImplementation(answer);
      show();
      type(email(), "ada@example.com");
      press("Email me a link");
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toBe(MAIL_UNAVAILABLE);
      expect(button("Use a password instead")).toBeTruthy();
      expectNoServerWords();
    },
  );

  it.each([
    [
      "expired" as const,
      "Your session ended for security. Sign in again to continue.",
    ],
    [
      "signed_out" as const,
      "You signed out in this browser. Unsaved changes on open pages were not kept.",
    ],
  ])("says why a session ended (%s)", (endReason, words) => {
    show({ endReason });
    expect(screen.getByRole("status").textContent).toBe(words);
  });
});

describe("the second step", () => {
  it("says the same whatever Core did, politely, and moves the focus to it", async () => {
    show();
    await ask();

    const announced = screen
      .getAllByRole("status")
      .map((status) => status.textContent)
      .join(" ");

    expect(announced).toContain(ON_THEIR_WAY);
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Check your email" }),
    );
    expect(screen.getByText(HELP)).toBeTruthy();
    expectNoServerWords();
  });

  it("opens again after the phone reloaded the page, without a request and without an address", () => {
    show({ codeAsked: true });
    expect(
      screen.getByRole("heading", { name: "Check your email" }),
    ).toBeTruthy();
    expect(screen.getByText(ON_THEIR_WAY_AFTER_A_RELOAD)).toBeTruthy();
    expect(screen.getByText(HELP)).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("takes the code in one text field that a phone can fill", () => {
    show({ codeAsked: true });
    expect(screen.getAllByRole("textbox")).toEqual([code()]);
    expect(code().type).toBe("text");
    expect(code().inputMode).toBe("numeric");
    expect(code().autocomplete).toBe("one-time-code");
  });

  it.each(["01234567", "0123 4567", " 0123-4567 "])(
    "sends a pasted code whole, zero first (%j)",
    async (pasted) => {
      codeRoute.mockResolvedValue(Response.json({ ok: true, to: PORTAL }));
      show({ codeAsked: true });
      sendCode(pasted);
      await waitFor(() => expect(router.replace).toHaveBeenCalledOnce());
      expect(codeRoute.mock.calls).toEqual([[{ code: "01234567" }]]);
    },
  );

  it("goes where Core says, after the old session's data is cleared", async () => {
    codeRoute.mockResolvedValue(Response.json({ ok: true, to: GIFT }));
    show({ codeAsked: true, nextPath: "/donor-dashboard/settings" });
    sendCode();
    await waitFor(() => expect(router.refresh).toHaveBeenCalledOnce());
    expect(router.replace.mock.calls).toEqual([[GIFT]]);
    expect(navigationsAtCleanup).toEqual([0]);
  });

  it.each([
    ["no destination", undefined],
    ["another site", "https://elsewhere.test/"],
    ["another site without a scheme", "//elsewhere.test/"],
  ])("goes to the portal when the answer names %s", async (_case, to) => {
    codeRoute.mockResolvedValue(Response.json({ ok: true, to }));
    show({ codeAsked: true });
    sendCode();
    await waitFor(() => expect(router.replace).toHaveBeenCalledOnce());
    expect(router.replace.mock.calls).toEqual([[PORTAL]]);
  });

  it.each([
    [400, "SIGN_IN_CODE_INVALID", "1234", "Enter the 8 digits from the email."],
    [401, "SIGN_IN_CODE_REFUSED", "12345678", CODE_REFUSED],
  ])(
    "answers %i %s at the field and keeps the code",
    async (status, answer, typed, words) => {
      codeRoute.mockResolvedValue(refusal(status, answer));
      show({ codeAsked: true });
      sendCode(typed);
      await screen.findByText(words);
      expectAtField(code(), words);
      expect(code().value).toBe(typed);
      expect(document.activeElement).toBe(code());
      expect(screen.getByText(HELP)).toBeTruthy();
      expect(router.replace).not.toHaveBeenCalled();
      expectNoServerWords();
    },
  );

  it("offers to sign the other account out, and keeps the code", async () => {
    codeRoute.mockResolvedValue(refusal(409, "SIGN_IN_OTHER_ACCOUNT"));
    signOutRoute.mockResolvedValue(refusal(500, "SIGN_OUT_FAILED"));
    show({ codeAsked: true });
    sendCode();
    await screen.findByText(
      "You’re signed in with a different account in this browser. Sign out, then enter the code again.",
    );
    expect(code().value).toBe("12345678");
    press("Sign out");
    await waitFor(() => expect(signOutRoute).toHaveBeenCalledOnce());
    expect(router.replace).not.toHaveBeenCalled();
  });

  it.each([
    ["says so", async () => refusal(503, "SIGN_IN_UNAVAILABLE")],
    [
      "does not answer",
      async () => {
        throw new TypeError("fetch failed");
      },
    ],
  ])(
    "keeps the code when Core %s, because it still works",
    async (_case, answer) => {
      codeRoute.mockImplementation(answer);
      show({ codeAsked: true });
      sendCode();
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toBe(SIGN_IN_UNAVAILABLE);
      expect(code().value).toBe("12345678");
    },
  );

  it("asks for a minute when many people sign in from one place, and the same code works then", async () => {
    codeRoute
      .mockResolvedValueOnce(refusal(503, "SIGN_IN_BUSY"))
      .mockResolvedValueOnce(Response.json({ ok: true, to: GIFT }));
    show({ codeAsked: true });
    sendCode();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(SIGN_IN_BUSY);
    expect(code().value).toBe("12345678");
    expect(code().getAttribute("aria-invalid")).not.toBe("true");
    expect(router.replace).not.toHaveBeenCalled();
    expectNoServerWords();

    press("Sign in");
    await waitFor(() => expect(router.replace.mock.calls).toEqual([[GIFT]]));
    expect(codeRoute.mock.calls).toEqual([
      [{ code: "12345678" }],
      [{ code: "12345678" }],
    ]);
    expect(linkRoute).not.toHaveBeenCalled();
  });

  it("starts over with the address kept when the code is used up without a session", async () => {
    codeRoute.mockResolvedValue(refusal(503, "SIGN_IN_UNFINISHED"));
    show();
    await ask();
    sendCode();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      "We couldn’t finish signing you in. Ask for a new email.",
    );
    expect(email().value).toBe("ada@example.com");
    expect(
      screen.queryByRole("textbox", { name: "Code from the email" }),
    ).toBeNull();
  });

  it("sends a new email to the same address and drops the old code", async () => {
    show({ nextPath: GIFT });
    await ask();
    type(code(), "12345678");
    press("Send a new email");
    await waitFor(() => expect(linkRoute).toHaveBeenCalledTimes(2));
    expect(linkRoute.mock.calls[1]).toEqual(linkRoute.mock.calls[0]);
    await waitFor(() => expect(code().value).toBe(""));
    expect(screen.getByText(HELP)).toBeTruthy();
  });

  it("asks for the address again when a reload has lost it", () => {
    show({ codeAsked: true });
    press("Send a new email");
    expect(email().value).toBe("");
    expect(document.activeElement).toBe(email());
    expect(linkRoute).not.toHaveBeenCalled();
  });

  it("lets the person use another address", async () => {
    show();
    await ask();
    press("Use another address");
    expect(email().value).toBe("");
    expect(document.activeElement).toBe(email());
  });
});

describe("a password on the same page", () => {
  it("keeps the address, signs in and goes to the task", async () => {
    passwordRoute.mockResolvedValue(Response.json({ ok: true }));
    show({ nextPath: GIFT });
    sendPassword();
    await waitFor(() => expect(router.refresh).toHaveBeenCalledOnce());
    expect(passwordRoute.mock.calls).toEqual([
      [{ email: "ada@example.com", password: "fixture-password" }],
    ]);
    expect(router.replace.mock.calls).toEqual([[GIFT]]);
    expect(navigationsAtCleanup).toEqual([0]);
    expect(linkRoute).not.toHaveBeenCalled();
  });

  it("goes to the portal without a task", async () => {
    passwordRoute.mockResolvedValue(Response.json({ ok: true }));
    show();
    sendPassword();
    await waitFor(() => expect(router.replace).toHaveBeenCalledOnce());
    expect(router.replace.mock.calls).toEqual([[PORTAL]]);
  });

  it("is there on the second step too, with the address kept", async () => {
    show();
    await ask();
    press("Use a password instead");
    expect(email().value).toBe("ada@example.com");
    expect(password().autocomplete).toBe("current-password");
    expect(document.activeElement).toBe(password());
  });

  it.each([
    [400, "SIGN_IN_INVALID", "Enter your email and password."],
    [
      401,
      "SIGN_IN_REFUSED",
      "We couldn’t sign you in with that email and password. Check them, or ask for an email with a sign-in link.",
    ],
    [503, "SIGN_IN_UNAVAILABLE", SIGN_IN_UNAVAILABLE],
    [418, "SOMETHING_NEW", SIGN_IN_UNAVAILABLE],
  ])(
    "answers %i %s and still offers the mail",
    async (status, answer, words) => {
      passwordRoute.mockResolvedValue(refusal(status, answer));
      show();
      sendPassword();
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toBe(words);
      expect(button("Email me a link")).toBeTruthy();
      expect(router.replace).not.toHaveBeenCalled();
      expectNoServerWords();
    },
  );
});
