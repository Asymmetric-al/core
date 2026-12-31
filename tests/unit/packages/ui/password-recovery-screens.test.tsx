// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render as renderScreen,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Activity } from "react";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { AccountAddressScreen } from "../../../../packages/ui/components/auth/AccountAddressScreen";
import { ForgotPasswordScreen } from "../../../../packages/ui/components/auth/ForgotPasswordScreen";
import { FullLoginCard } from "../../../../packages/ui/components/auth/FullLoginCard";
import { ResetPasswordScreen } from "../../../../packages/ui/components/auth/ResetPasswordScreen";

import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";

const router = {
  bfcacheId: "auth-screen",
  back: vi.fn(),
  forward: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
  prefetch: vi.fn(),
};

function render(screenElement: React.ReactElement) {
  return renderScreen(screenElement, {
    wrapper: ({ children }) => (
      <AppRouterContext.Provider value={router}>
        {children}
      </AppRouterContext.Provider>
    ),
  });
}

const RECOVERY_WORDS =
  "If an account uses that address, we’ve sent it a link to choose a new password. If nothing arrives, start again from your organization’s website.";

const recoverySent = () => Response.json({ ok: true, message: RECOVERY_WORDS });

const passwordRoute = vi.fn<(body: unknown) => Promise<Response>>();
const recoveryRoute = vi.fn<(body: unknown) => Promise<Response>>();
const accountAddressRoute = vi.fn<(body: unknown) => Promise<Response>>();

const unexpected: string[] = [];

beforeEach(() => {
  unexpected.length = 0;
  passwordRoute.mockResolvedValue(Response.json({ ok: true }));
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async (
        input: string | URL,
        init?: { method?: string; body?: string | null },
      ) => {
        if (input === "/api/auth/password" && init?.method === "POST") {
          return await passwordRoute(JSON.parse(String(init.body)));
        }

        if (input === "/api/auth/recovery" && init?.method === "POST") {
          return await recoveryRoute(JSON.parse(String(init.body)));
        }

        if (input === "/api/auth/account-address" && init?.method === "POST") {
          return await accountAddressRoute(JSON.parse(String(init.body)));
        }

        unexpected.push(String(input));
        throw new Error(`Unexpected request from the screen: ${String(input)}`);
      },
    ),
  );
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();

  if (unexpected.length > 0) {
    throw new Error(`Unexpected auth requests: ${unexpected.join(", ")}`);
  }
});

const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe("asking for the address of a donor account", () => {
  const SEND = { name: "Email me the address of my account" };
  const WORDS = "If that address has a donor account, we’ve sent it an email.";

  it("asks for the email address alone and shows Core's one answer, with no word about a link or a password", async () => {
    accountAddressRoute.mockResolvedValue(
      Response.json({ ok: true, message: WORDS }),
    );
    const view = render(<AccountAddressScreen />);
    expect(screen.getAllByRole("textbox")).toHaveLength(1);
    type("Email", " Ada@Example.com ");
    fireEvent.click(screen.getByRole("button", SEND));

    await screen.findByRole("heading", { name: "Check your email" });
    expect(accountAddressRoute.mock.calls).toEqual([
      [{ email: "ada@example.com" }],
    ]);
    expect(screen.getByRole("status").textContent).toContain(WORDS);
    expect(screen.getByRole("status").textContent).toContain(
      "Any email goes to ada@example.com.",
    );
    expect(view.container.textContent).not.toMatch(/password|link/i);

    fireEvent.click(
      screen.getByRole("button", { name: "Try another email address" }),
    );
    expect(screen.getByLabelText("Email")).toHaveProperty(
      "value",
      "Ada@Example.com",
    );
  });

  it("says so when the email cannot be sent, in Core's words for its own refusal alone", async () => {
    render(<AccountAddressScreen />);
    type("Email", "ada@example.com");

    for (const [code, shown] of [
      ["ACCOUNT_ADDRESS_UNAVAILABLE", "Try again in a few minutes."],
      ["SOMETHING", "The email couldn’t be sent. Try again in a moment."],
    ] as const) {
      accountAddressRoute.mockResolvedValueOnce(
        Response.json(
          { ok: false, code, error: "Try again in a few minutes." },
          { status: 503 },
        ),
      );
      fireEvent.click(screen.getByRole("button", SEND));
      await waitFor(() =>
        expect(screen.getByRole("alert").textContent).toBe(shown),
      );
    }
  });
});

describe("asking for a reset link, with the switch off: Core's route and its mailed link, as with the switch on (AL-2671)", () => {
  beforeEach(() => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
    recoveryRoute.mockImplementation(async () => recoverySent());
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("shows the inbox step and lets the visitor correct the address before requesting again", async () => {
    render(<ForgotPasswordScreen />);
    type("Email", "ada@example.com");
    fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));

    const heading = await screen.findByRole("heading", {
      name: "Check your email",
    });

    expect(document.activeElement).toBe(heading);
    expect(screen.getByRole("status").textContent).toContain("ada@example.com");
    expect(screen.queryByRole("textbox", { name: "Email" })).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Request another link" }),
    );

    const email = screen.getByRole<HTMLInputElement>("textbox", {
      name: "Email",
    });

    expect(document.activeElement).toBe(email);
    expect(email.value).toBe("ada@example.com");
    expect(recoveryRoute).toHaveBeenCalledOnce();
    type("Email", "corrected@example.com");
    fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));
    expect((await screen.findByRole("status")).textContent).toContain(
      "corrected@example.com",
    );
  });

  it("asks Core's recovery route with the address alone, never the provider", async () => {
    render(<ForgotPasswordScreen />);
    type("Email", "  Ada@Example.com ");
    fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));

    await waitFor(() =>
      expect(recoveryRoute).toHaveBeenCalledWith({ email: "ada@example.com" }),
    );
  });

  it("answers the same way whether or not the address has an account, and says the link works in whichever browser opens it", async () => {
    render(<ForgotPasswordScreen />);
    type("Email", "ada@example.com");
    fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));

    const status = await screen.findByRole("status");
    expect(status.textContent).toContain(RECOVERY_WORDS);
    expect(status.textContent).toContain("ada@example.com");
    expect(status.textContent).not.toContain("ask for a new link");
    expect(status.textContent).toContain(
      "It works once, in whichever browser you open it in.",
    );
    expect(status.textContent).not.toContain("in this browser");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("gives a general message for any other refusal, without the route's wording", async () => {
    recoveryRoute.mockResolvedValue(
      Response.json(
        { ok: false, code: "SOMETHING", error: "raw" },
        { status: 500 },
      ),
    );
    render(<ForgotPasswordScreen />);
    type("Email", "ada@example.com");
    const send = screen.getByRole("button", { name: "Send reset link" });
    send.focus();
    fireEvent.click(send);

    const alert = await screen.findByRole("alert");
    expect(document.activeElement).toBe(screen.getByLabelText("Email"));
    expect(screen.getByLabelText("Email").hasAttribute("aria-invalid")).toBe(
      false,
    );
    expect(alert.textContent).toBe(
      "The reset link couldn’t be sent. Try again in a moment.",
    );
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("sends one request for a double submit and preserves a deliberate focus change", async () => {
    let finish: (value: Response) => void = () => undefined;
    recoveryRoute.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    render(<ForgotPasswordScreen />);
    type("Email", "ada@example.com");

    const form = screen
      .getByRole("button", { name: "Send reset link" })
      .closest("form");

    assert.isNotNull(form);

    fireEvent.submit(form);
    fireEvent.submit(form);

    const pendingButton = screen.getByRole("button", {
      name: "Send reset link",
    });

    expect(pendingButton.hasAttribute("disabled")).toBe(true);
    const back = screen.getByRole("link", { name: "Back to sign in" });
    back.focus();
    finish(recoverySent());

    await screen.findByRole("status");
    expect(document.activeElement).toBe(back);
    expect(recoveryRoute).toHaveBeenCalledOnce();
  });

  it("labels its own field while the sign-in screen stays mounted and hidden", () => {
    // Next keeps a visited route mounted (hidden) after a client navigation,
    // so the sign-in card's fields share the document with this form.
    render(
      <>
        <div hidden>
          <FullLoginCard
            title="Sign in"
            email=""
            password=""
            onEmailChange={vi.fn<() => void>()}
            onPasswordChange={vi.fn<() => void>()}
            onSubmit={vi.fn()}
          />
        </div>
        <ForgotPasswordScreen />
      </>,
    );

    const form = screen
      .getByRole("button", { name: "Send reset link" })
      .closest("form");

    assert.isNotNull(form);

    const label = form.querySelector("label");
    assert.isNotNull(label);
    const input = form.querySelector('input[type="email"]');
    assert.instanceOf(input, HTMLInputElement);

    expect(label.htmlFor).toBe(input.id);
    expect(document.querySelectorAll(`[id="${input.id}"]`)).toHaveLength(1);
    expect(label.control).toBe(input);
  });

  it("links back to sign-in", () => {
    render(<ForgotPasswordScreen loginHref="/login" />);
    expect(
      screen
        .getByRole("link", { name: "Back to sign in" })
        .getAttribute("href"),
    ).toBe("/login");
  });
});

describe("asking for a reset link on the organization's name, with the switch on (N4 2a)", () => {
  beforeEach(() => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("asks Core's recovery route, never the provider, and answers every address the same way", async () => {
    recoveryRoute.mockImplementation(async () => recoverySent());
    render(<ForgotPasswordScreen />);
    type("Email", "  Ada@Example.com ");
    fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));
    await waitFor(() =>
      expect(recoveryRoute).toHaveBeenCalledWith({ email: "ada@example.com" }),
    );
    await expect(screen.findByText(RECOVERY_WORDS)).resolves.toBeTruthy();
  });

  it("says the link works in whichever browser opens it, never only in this one, since the doorway carries it", async () => {
    recoveryRoute.mockImplementation(async () => recoverySent());
    render(<ForgotPasswordScreen />);
    type("Email", "ada@example.com");
    fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));
    const status = await screen.findByRole("status");
    expect(status.textContent).toContain(RECOVERY_WORDS);
    expect(status.textContent).toContain("ada@example.com");
    expect(status.textContent).not.toContain("ask for a new link");
    expect(status.textContent).toContain(
      "It works once, in whichever browser you open it in.",
    );
    expect(status.textContent).not.toContain("in this browser");
  });

  it("says the same to every address: only the address the person typed differs (FR-96)", async () => {
    recoveryRoute.mockImplementation(async () => recoverySent());
    const said: string[] = [];

    for (const address of ["unknown@example.com", "member@example.com"]) {
      const view = render(<ForgotPasswordScreen />);
      type("Email", address);
      fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));
      const { textContent } = await screen.findByRole("status");
      assert.isNotNull(textContent);
      said.push(textContent.replaceAll(address, "<address>"));
      view.unmount();
    }

    expect(said[0]).toContain("<address>");
    expect(said[1]).toBe(said[0]);
  });

  it("claims nothing was sent when a 200 does not carry the route's words", async () => {
    recoveryRoute.mockResolvedValue(new Response("<html></html>"));
    render(<ForgotPasswordScreen />);
    type("Email", "ada@example.com");
    fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));
    await expect(
      screen.findByText(
        "The reset link couldn’t be sent. Try again in a moment.",
      ),
    ).resolves.toBeTruthy();
    expect(screen.queryByText("Check your email")).toBeNull();
  });

  it("says in the route's words that no link can be sent now", async () => {
    const error =
      "We can’t send a reset link right now. Try again in a few minutes.";

    recoveryRoute.mockResolvedValue(
      Response.json(
        { ok: false, code: "RECOVERY_UNAVAILABLE", error },
        { status: 503 },
      ),
    );
    render(<ForgotPasswordScreen />);
    type("Email", "ada@example.com");
    fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));
    await expect(screen.findByText(error)).resolves.toBeTruthy();
  });

  it("gives the general message for any other failure", async () => {
    recoveryRoute.mockResolvedValue(
      Response.json(
        { ok: false, code: "SOMETHING", error: "raw" },
        { status: 500 },
      ),
    );
    render(<ForgotPasswordScreen />);
    type("Email", "ada@example.com");
    fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));
    await expect(
      screen.findByText(
        "The reset link couldn’t be sent. Try again in a moment.",
      ),
    ).resolves.toBeTruthy();
    expect(screen.queryByText("raw")).toBeNull();
  });
});

describe("choosing a new password", () => {
  it("says the link cannot be checked right now, never that it expired, when the provider could not be reached, and offers to try again (N4 1b, issue 2877 item 8)", () => {
    render(<ResetPasswordScreen appId="donor" recovery="unavailable" />);

    expect(
      screen.getByRole("heading", {
        name: "We can’t check your link right now",
      }),
    ).toBeTruthy();
    expect(screen.queryByText("This link has expired")).toBeNull();
    expect(screen.queryByRole("link", { name: "Try again" })).toBeNull();
    expect(screen.queryByLabelText("New password")).toBeNull();
  });

  it("tries again by reloading the page, so the link is read again, never by a link to the address it is on (fix round R3; base: a link to /forgot-password/reset)", () => {
    const reload = vi.fn();
    const original = window.location;
    Object.defineProperty(window, "location", {
      configurable: true,
      value: Object.assign(new URL(original.href), { reload }),
    });

    try {
      render(<ResetPasswordScreen appId="donor" recovery="unavailable" />);
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      expect(reload).toHaveBeenCalledOnce();
    } finally {
      Object.defineProperty(window, "location", {
        configurable: true,
        value: original,
      });
    }
  });

  it("guides visitors without a recovery session instead of calling the link expired", () => {
    render(<ResetPasswordScreen appId="donor" recovery={null} />);

    expect(
      screen.getByRole("heading", { name: "Open your reset link" }),
    ).toBeTruthy();
    expect(
      screen.getByText(/check your email for a password reset link/i),
    ).toBeTruthy();
    expect(
      screen.getByText(/if your link has expired or was already used/i),
    ).toBeTruthy();
    expect(screen.queryByText(/this link has expired/i)).toBeNull();
    expect(
      screen
        .getByRole("link", { name: "Request a reset link" })
        .getAttribute("href"),
    ).toBe("/forgot-password");
    expect(
      screen
        .getByRole("link", { name: "Back to sign in" })
        .getAttribute("href"),
    ).toBe("/login");
    expect(screen.queryByLabelText("New password")).toBeNull();
    expect(recoveryRoute).not.toHaveBeenCalled();
    expect(passwordRoute).not.toHaveBeenCalled();
  });

  it("never tells a person whose link failed that it works only in the browser that asked for it, which the sent answer contradicts (UI-007)", async () => {
    recoveryRoute.mockImplementation(async () => recoverySent());
    render(<ForgotPasswordScreen />);
    type("Email", "ada@example.com");
    fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));
    expect((await screen.findByRole("status")).textContent).toContain(
      "in whichever browser you open it in",
    );
    cleanup();

    render(<ResetPasswordScreen appId="donor" recovery={null} />);

    const card = screen
      .getByRole("heading", { name: "Open your reset link" })
      .closest("[data-slot='auth-shell']");

    assert(card);
    expect(card.textContent).not.toMatch(/browser/i);
  });

  it("checks length and confirmation before saving", async () => {
    render(
      <ResetPasswordScreen
        appId="donor"
        recovery={{ email: "ada@example.com", secondsLeft: 3600 }}
      />,
    );
    expect(screen.getByText(/ada@example.com/)).toBeTruthy();

    type("New password", "short");
    type("Confirm new password", "short");
    fireEvent.click(screen.getByRole("button", { name: "Save new password" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "at least 8 characters",
    );

    type("New password", "long enough phrase");
    type("Confirm new password", "long enough phrasf");
    fireEvent.click(screen.getByRole("button", { name: "Save new password" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "don’t match",
    );
    expect(passwordRoute).not.toHaveBeenCalled();
  });

  it("saves the password and continues signed in to the app", async () => {
    render(
      <ResetPasswordScreen
        appId="admin"
        recovery={{ email: "ada@example.com", secondsLeft: 3600 }}
      />,
    );
    type("New password", "long enough phrase");
    type("Confirm new password", "long enough phrase");
    fireEvent.click(screen.getByRole("button", { name: "Save new password" }));

    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/"));
    expect(passwordRoute).toHaveBeenCalledWith({
      newPassword: "long enough phrase",
    });
    expect(router.refresh).toHaveBeenCalledWith();
  });

  it("says the save could not be confirmed when the answer is lost, and what to try", async () => {
    passwordRoute.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    render(
      <ResetPasswordScreen
        appId="donor"
        recovery={{ email: "ada@example.com", secondsLeft: 3600 }}
      />,
    );
    expect(
      screen.getByText(/your other devices will be signed out/),
    ).toBeTruthy();
    type("New password", "long enough phrase");
    type("Confirm new password", "long enough phrase");
    fireEvent.click(screen.getByRole("button", { name: "Save new password" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "We couldn’t confirm whether your new password was saved. Sign in with it; if that doesn’t work, ask for a new link.",
    );
    expect(router.replace).not.toHaveBeenCalled();
  });

  describe("the words after a save was sent (N4 closing round, J5)", () => {
    const UNCONFIRMED =
      "We couldn’t confirm whether your new password was saved. Sign in with it; if that doesn’t work, ask for a new link.";

    const NOT_SAVED =
      "Your new password wasn’t saved. Reload the page and try again.";

    async function saveAnswered(answer: Response) {
      passwordRoute.mockResolvedValueOnce(answer);
      render(
        <ResetPasswordScreen
          appId="donor"
          recovery={{ email: "ada@example.com", secondsLeft: 3600 }}
        />,
      );
      type("New password", "long enough phrase");
      type("Confirm new password", "long enough phrase");
      fireEvent.click(
        screen.getByRole("button", { name: "Save new password" }),
      );

      return await screen.findByRole("alert");
    }

    it("an answer from in front of Core's route (404) is a known failure, never 'couldn't confirm'", async () => {
      const alert = await saveAnswered(new Response(null, { status: 404 }));
      expect(alert.textContent).toBe(NOT_SAVED);
      expect(router.replace).not.toHaveBeenCalled();
    });

    it("an ended recovery window says the link has expired and offers a new one, never 'Enter your current password.'", async () => {
      const alert = await saveAnswered(
        Response.json(
          {
            ok: false,
            code: "CURRENT_PASSWORD_REQUIRED",
            error: "Enter your current password.",
          },
          { status: 403 },
        ),
      );

      expect(alert.textContent).toContain("This link has expired");
      expect(alert.textContent).not.toContain("current password");
      expect(
        within(alert)
          .getByRole("link", { name: "Send a new link" })
          .getAttribute("href"),
      ).toBe("/forgot-password");
    });

    it("a recovery session that ended before the save (signed out, revoked) says the link has expired and offers a new one, never 'Sign in again' (N4 bounded addition, K1)", async () => {
      const alert = await saveAnswered(
        Response.json(
          {
            ok: false,
            code: "PASSWORD_SIGNED_OUT",
            error: "Sign in again, then change your password.",
          },
          { status: 401 },
        ),
      );

      expect(alert.textContent).toContain("This link has expired");
      expect(alert.textContent).not.toContain("Sign in again");
      expect(
        within(alert)
          .getByRole("link", { name: "Send a new link" })
          .getAttribute("href"),
      ).toBe("/forgot-password");
      expect(router.replace).not.toHaveBeenCalled();
    });

    it("a provider that could not be reached reads unavailable, not expired (twin)", async () => {
      const alert = await saveAnswered(
        Response.json(
          {
            ok: false,
            code: "PASSWORD_UNAVAILABLE",
            error:
              "Your password can’t be changed right now. Try again in a few minutes.",
          },
          { status: 503 },
        ),
      );

      expect(alert.textContent).toBe(
        "Your password can’t be changed right now. Try again in a few minutes.",
      );
    });

    it("an unreadable 502 may have saved, so it reads 'couldn't confirm' (twin)", async () => {
      const alert = await saveAnswered(
        new Response("Bad Gateway", { status: 502 }),
      );

      expect(alert.textContent).toBe(UNCONFIRMED);
    });
  });

  it("keeps the person on the form when Core refuses the password, in Core's words", async () => {
    passwordRoute.mockResolvedValue(
      Response.json(
        {
          ok: false,
          code: "PASSWORD_UNCHANGED",
          error: "Choose a password you haven’t used here.",
        },
        { status: 400 },
      ),
    );
    render(
      <ResetPasswordScreen
        appId="donor"
        recovery={{ email: "ada@example.com", secondsLeft: 3600 }}
      />,
    );
    type("New password", "long enough phrase");
    type("Confirm new password", "long enough phrase");
    fireEvent.click(screen.getByRole("button", { name: "Save new password" }));

    expect((await screen.findByRole("alert")).textContent).toContain(
      "Choose a password you haven’t used here.",
    );
    expect(router.replace).not.toHaveBeenCalled();
  });

  // Council round 2, B3: as the change-password form does, an error marks
  // only the field at fault and focus moves to it.
  it("marks only the field at fault and moves focus to it", async () => {
    render(
      <ResetPasswordScreen
        appId="donor"
        recovery={{ email: "ada@example.com", secondsLeft: 3600 }}
      />,
    );
    const password = screen.getByLabelText("New password");
    const confirmation = screen.getByLabelText("Confirm new password");
    const save = screen.getByRole("button", { name: "Save new password" });

    type("New password", "short");
    type("Confirm new password", "short");
    fireEvent.click(save);
    let alert = await screen.findByRole("alert");
    expect(password.getAttribute("aria-invalid")).toBe("true");
    expect(confirmation.hasAttribute("aria-invalid")).toBe(false);
    expect(password.getAttribute("aria-describedby")).toContain(alert.id);
    expect(document.activeElement).toBe(password);

    type("New password", "long enough phrase");
    type("Confirm new password", "long enough phrasf");
    fireEvent.click(save);
    alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("don’t match");
    expect(confirmation.getAttribute("aria-invalid")).toBe("true");
    expect(password.hasAttribute("aria-invalid")).toBe(false);
    expect(confirmation.getAttribute("aria-describedby")).toContain(alert.id);
    expect(document.activeElement).toBe(confirmation);
    expect(passwordRoute).not.toHaveBeenCalled();
  });

  // Council round 2, B2: the server checks the recovery window when the page
  // renders; a form left open past it must not save.
  it("refuses to save once the time to choose a password has run out", async () => {
    const start = 1_800_000_000_000;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(start);

    try {
      render(
        <ResetPasswordScreen
          appId="donor"
          recovery={{ email: "ada@example.com", secondsLeft: 120 }}
        />,
      );
      type("New password", "long enough phrase");
      type("Confirm new password", "long enough phrase");
      vi.setSystemTime(start + 121_000);
      fireEvent.click(
        screen.getByRole("button", { name: "Save new password" }),
      );

      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain("This link has expired");
      expect(
        within(alert)
          .getByRole("link", { name: "Send a new link" })
          .getAttribute("href"),
      ).toBe("/forgot-password");
      expect(passwordRoute).not.toHaveBeenCalled();
      expect(router.replace).not.toHaveBeenCalled();
      expect(
        screen.getByLabelText("New password").hasAttribute("aria-invalid"),
      ).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("still saves within the time left", async () => {
    const start = 1_800_000_000_000;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(start);

    try {
      render(
        <ResetPasswordScreen
          appId="donor"
          recovery={{ email: "ada@example.com", secondsLeft: 120 }}
        />,
      );
      type("New password", "long enough phrase");
      type("Confirm new password", "long enough phrase");
      vi.setSystemTime(start + 119_000);
      fireEvent.click(
        screen.getByRole("button", { name: "Save new password" }),
      );
      await waitFor(() => expect(passwordRoute).toHaveBeenCalledOnce());
    } finally {
      vi.useRealTimers();
    }
  });

  // Council round 3: Next keeps a page it navigated away from mounted and
  // hidden in <Activity>, and React runs its Effects again when it is shown
  // again. The window counts from the time left the server gave, once; coming
  // back to the form must not start it over.
  it("does not start the time over when the form is hidden and shown again", async () => {
    const start = 1_800_000_000_000;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(start);

    try {
      const form = (mode: "visible" | "hidden") => (
        <Activity mode={mode}>
          <ResetPasswordScreen
            appId="donor"
            recovery={{ email: "ada@example.com", secondsLeft: 120 }}
          />
        </Activity>
      );

      const { rerender } = render(form("visible"));
      type("New password", "long enough phrase");
      type("Confirm new password", "long enough phrase");

      vi.setSystemTime(start + 121_000);
      rerender(form("hidden"));
      rerender(form("visible"));
      fireEvent.click(
        screen.getByRole("button", { name: "Save new password" }),
      );

      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain("This link has expired");
      expect(passwordRoute).not.toHaveBeenCalled();
      expect(router.replace).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("counts from the new time left when the server gives one", async () => {
    const start = 1_800_000_000_000;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(start);

    try {
      const form = (secondsLeft: number) => (
        <ResetPasswordScreen
          appId="donor"
          recovery={{ email: "ada@example.com", secondsLeft }}
        />
      );

      const { rerender } = render(form(120));
      type("New password", "long enough phrase");
      type("Confirm new password", "long enough phrase");

      // The page is read again 100 seconds in, and the server reports 20 left.
      vi.setSystemTime(start + 100_000);
      rerender(form(20));
      vi.setSystemTime(start + 121_000);
      fireEvent.click(
        screen.getByRole("button", { name: "Save new password" }),
      );

      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain("This link has expired");
      expect(passwordRoute).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
