/** @vitest-environment jsdom */

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { AuthApiError } from "@supabase/supabase-js";
import { Activity } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({
  resetPasswordForEmail: vi.fn(),
  updateUser: vi.fn(),
}));
const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn() }));

vi.mock("@asym/database/supabase", () => ({
  createBrowserClient: () => ({ auth }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

import { ForgotPasswordScreen } from "../../../../packages/ui/components/auth/ForgotPasswordScreen";
import { FullLoginCard } from "../../../../packages/ui/components/auth/FullLoginCard";
import { ResetPasswordScreen } from "../../../../packages/ui/components/auth/ResetPasswordScreen";

const passwordRoute = vi.fn<(body: unknown) => Promise<Response>>();
const recoveryRoute = vi.fn<(body: unknown) => Promise<Response>>();

beforeEach(() => {
  auth.resetPasswordForEmail.mockResolvedValue({ data: {}, error: null });
  auth.updateUser.mockRejectedValue(
    new Error("The browser called the provider."),
  );
  passwordRoute.mockResolvedValue(Response.json({ ok: true }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (
        String(input).endsWith("/api/auth/password") &&
        init?.method === "POST"
      )
        return passwordRoute(JSON.parse(String(init.body)));
      if (
        String(input).endsWith("/api/auth/recovery") &&
        init?.method === "POST"
      )
        return recoveryRoute(JSON.parse(String(init.body)));
      throw new Error(`Unexpected request from the screen: ${String(input)}`);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe("asking for a reset link", () => {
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
    expect(auth.resetPasswordForEmail).toHaveBeenCalledTimes(1);
    type("Email", "corrected@example.com");
    fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));
    expect((await screen.findByRole("status")).textContent).toContain(
      "corrected@example.com",
    );
  });

  it("sends the link back to the host the page was opened on", async () => {
    render(<ForgotPasswordScreen />);
    type("Email", "  Ada@Example.com ");
    fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));

    await waitFor(() =>
      expect(auth.resetPasswordForEmail).toHaveBeenCalledTimes(1),
    );
    expect(auth.resetPasswordForEmail).toHaveBeenCalledWith("ada@example.com", {
      redirectTo: `${window.location.origin}/forgot-password/callback`,
    });
  });

  it("answers the same way whether or not the address has an account", async () => {
    render(<ForgotPasswordScreen />);
    type("Email", "ada@example.com");
    fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));

    const status = await screen.findByRole("status");
    expect(status.textContent).toContain(
      "If an account uses ada@example.com, we’ve sent it a link",
    );
    expect(status.textContent).toContain("in this browser");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  // Council round 2, B1: Auth answers an unknown address with success, and a
  // known one asked again within the email frequency with a rate limit. Both
  // must read the same, or two requests show who has an account.
  it("answers a rate-limited request exactly as it answers a sent one", async () => {
    render(<ForgotPasswordScreen />);
    type("Email", "ada@example.com");
    fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));
    const sent = (await screen.findByRole("status")).textContent;
    cleanup();

    auth.resetPasswordForEmail.mockResolvedValue({
      data: null,
      error: new AuthApiError(
        "For security purposes, you can only request this after 52 seconds.",
        429,
        "over_email_send_rate_limit",
      ),
    });
    render(<ForgotPasswordScreen />);
    type("Email", "ada@example.com");
    fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));

    expect((await screen.findByRole("status")).textContent).toBe(sent);
    expect(sent).toContain("ask for a new link in a few minutes");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      screen.getByRole("heading", { name: "Check your email" }),
    ).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Email" })).toBeNull();
  });

  it("gives a general message for any other refusal, without Auth's wording", async () => {
    auth.resetPasswordForEmail.mockResolvedValue({
      data: null,
      error: new AuthApiError(
        "Database error querying schema",
        500,
        "unexpected_failure",
      ),
    });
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
    let finish: (value: unknown) => void = () => undefined;
    auth.resetPasswordForEmail.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    render(<ForgotPasswordScreen />);
    type("Email", "ada@example.com");
    const form = screen
      .getByRole("button", { name: "Send reset link" })
      .closest("form") as HTMLFormElement;
    fireEvent.submit(form);
    fireEvent.submit(form);
    // Pending: the submit control is natively disabled and shows progress.
    const pendingButton = screen.getByRole("button", {
      name: "Send reset link",
    });
    expect(pendingButton.hasAttribute("disabled")).toBe(true);
    const back = screen.getByRole("link", { name: "Back to sign in" });
    back.focus();
    finish({ data: {}, error: null });

    await screen.findByRole("status");
    expect(document.activeElement).toBe(back);
    expect(auth.resetPasswordForEmail).toHaveBeenCalledTimes(1);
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
            onEmailChange={vi.fn()}
            onPasswordChange={vi.fn()}
            onSubmit={vi.fn()}
          />
        </div>
        <ForgotPasswordScreen />
      </>,
    );
    const form = screen
      .getByRole("button", { name: "Send reset link" })
      .closest("form") as HTMLFormElement;
    const label = form.querySelector("label") as HTMLLabelElement;
    const input = form.querySelector('input[type="email"]') as HTMLInputElement;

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
    recoveryRoute.mockResolvedValue(Response.json({ ok: true }));
    render(<ForgotPasswordScreen />);
    type("Email", "  Ada@Example.com ");
    fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));
    await waitFor(() =>
      expect(recoveryRoute).toHaveBeenCalledWith({ email: "ada@example.com" }),
    );
    expect(auth.resetPasswordForEmail).not.toHaveBeenCalled();
    expect(
      await screen.findByText(/If an account uses ada@example.com/),
    ).toBeTruthy();
  });

  it("says the link works in whichever browser opens it, never only in this one, since the doorway carries it", async () => {
    recoveryRoute.mockResolvedValue(Response.json({ ok: true }));
    render(<ForgotPasswordScreen />);
    type("Email", "ada@example.com");
    fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));
    const status = await screen.findByRole("status");
    expect(status.textContent).toContain(
      "If an account uses ada@example.com, we’ve sent it a link",
    );
    expect(status.textContent).toContain(
      "It works once, in whichever browser you open it in.",
    );
    expect(status.textContent).not.toContain("in this browser");
  });

  it("says so when the organization cannot send email, in the route's words", async () => {
    const error =
      "This organization can’t send email right now, so we couldn’t send a reset link. Ask the organization for help.";
    recoveryRoute.mockResolvedValue(
      Response.json(
        { ok: false, code: "RECOVERY_MAIL_UNAVAILABLE", error },
        { status: 503 },
      ),
    );
    render(<ForgotPasswordScreen />);
    type("Email", "ada@example.com");
    fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));
    expect(await screen.findByText(error)).toBeTruthy();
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
    expect(
      await screen.findByText(
        "The reset link couldn’t be sent. Try again in a moment.",
      ),
    ).toBeTruthy();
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
      value: { ...original, reload },
    });
    try {
      render(<ResetPasswordScreen appId="donor" recovery="unavailable" />);
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(window, "location", {
        configurable: true,
        value: original,
      });
    }
  });

  it("explains an expired or reused link and offers a new one", () => {
    render(<ResetPasswordScreen appId="donor" recovery={null} />);

    expect(
      screen.getByRole("heading", { name: "This link has expired" }),
    ).toBeTruthy();
    expect(screen.getByText(/opened in a different browser/)).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Send a new link" })
        .getAttribute("href"),
    ).toBe("/forgot-password");
    expect(screen.queryByLabelText("New password")).toBeNull();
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
    expect(auth.updateUser).not.toHaveBeenCalled();
    expect(router.refresh).toHaveBeenCalled();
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
      return screen.findByRole("alert");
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
      await waitFor(() => expect(passwordRoute).toHaveBeenCalledTimes(1));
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
