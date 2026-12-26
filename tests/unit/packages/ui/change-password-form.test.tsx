// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { ChangePasswordForm } from "../../../../packages/ui/components/auth/change-password-form";

const passwordRoute = vi.fn<(body: unknown) => Promise<Response>>();

beforeEach(() => {
  passwordRoute.mockResolvedValue(Response.json({ ok: true }));
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async (
        input: string | URL,
        init?: { method?: string; body?: string | null },
      ) => {
        if (
          String(input).endsWith("/api/auth/password") &&
          init?.method === "POST"
        ) {
          return await passwordRoute(JSON.parse(String(init.body)));
        }

        throw new Error(`Unexpected request from the form: ${String(input)}`);
      },
    ),
  );
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const fill = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

const submit = () =>
  fireEvent.click(screen.getByRole("button", { name: "Change password" }));

const refusal = (status: number, code: string, error: string) =>
  Response.json({ ok: false, code, error }, { status });

function fillChange(current = "old-password") {
  fill("Current password", current);
  fill("New password", "a new long phrase");
  fill("Confirm new password", "a new long phrase");
}

describe("ChangePasswordForm", () => {
  it("describes the minimum length beside the new password", () => {
    render(<ChangePasswordForm />);
    const password = screen.getByLabelText("New password");
    const help = screen.getByText("At least 8 characters.");
    expect(password.getAttribute("aria-describedby")).toBe(help.id);
  });

  it("sends the current and the new password to Core's password route, never to the provider", async () => {
    render(<ChangePasswordForm />);
    fillChange();
    submit();

    expect((await screen.findByRole("status")).textContent).toContain(
      "Your password has been changed.",
    );
    expect(passwordRoute).toHaveBeenCalledWith({
      currentPassword: "old-password",
      newPassword: "a new long phrase",
    });
    const password = screen.getByLabelText("New password");
    assert.instanceOf(password, HTMLInputElement);
    expect(password.value).toBe("");
  });

  it("explains what to fix before calling the server", async () => {
    render(<ChangePasswordForm />);
    fill("Current password", "old-password");
    fill("New password", "short");
    fill("Confirm new password", "different");
    submit();

    await expect(
      screen.findByText("Use at least 8 characters."),
    ).resolves.toBeTruthy();
    expect(screen.getByText("The passwords don’t match.")).toBeTruthy();
    expect(passwordRoute).not.toHaveBeenCalled();
  });

  it("says when Core refuses the current password, beside that field, and moves focus to it", async () => {
    passwordRoute.mockResolvedValue(
      refusal(
        403,
        "CURRENT_PASSWORD_REFUSED",
        "That isn’t your current password.",
      ),
    );
    render(<ChangePasswordForm />);
    fillChange("wrong");
    submit();

    await expect(
      screen.findByText("That isn’t your current password."),
    ).resolves.toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByLabelText("Current password"),
    );
    expect(screen.queryByText("Your password has been changed.")).toBeNull();
  });

  it("shows Core's words for any other refusal, and a general message when the route cannot be reached", async () => {
    passwordRoute.mockResolvedValueOnce(
      refusal(
        429,
        "PASSWORD_CHECK_LIMITED",
        "Too many attempts. Try again in a few minutes, or reset your password.",
      ),
    );
    render(<ChangePasswordForm />);
    fillChange();
    submit();
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Too many attempts. Try again in a few minutes, or reset your password.",
    );

    passwordRoute.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    submit();
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(
        "We couldn’t confirm whether your password changed. Sign in with your new password; if that doesn’t work, use your old one.",
      ),
    );
  });

  it("says the outcome could not be confirmed when the answer cannot be read", async () => {
    passwordRoute.mockResolvedValueOnce(
      new Response("not json", { status: 200 }),
    );
    render(<ChangePasswordForm />);
    fillChange();
    submit();
    expect((await screen.findByRole("alert")).textContent).toBe(
      "We couldn’t confirm whether your password changed. Sign in with your new password; if that doesn’t work, use your old one.",
    );
  });

  describe("the words after a save was sent (N4 closing round, J5)", () => {
    const UNCONFIRMED =
      "We couldn’t confirm whether your password changed. Sign in with your new password; if that doesn’t work, use your old one.";

    const NOT_CHANGED =
      "Your password wasn’t changed. Reload the page and try again.";

    it.each([404, 401, 403])(
      "an answer %s from in front of Core's route is a known failure, never 'couldn't confirm'",
      async (status) => {
        passwordRoute.mockResolvedValueOnce(new Response(null, { status }));
        render(<ChangePasswordForm />);
        fillChange();
        submit();
        expect((await screen.findByRole("alert")).textContent).toBe(
          NOT_CHANGED,
        );
      },
    );

    it.each([502, 504])(
      "an unreadable %s may have saved, so it reads 'couldn't confirm' (twin)",
      async (status) => {
        passwordRoute.mockResolvedValueOnce(
          new Response("Bad Gateway", { status }),
        );
        render(<ChangePasswordForm />);
        fillChange();
        submit();
        expect((await screen.findByRole("alert")).textContent).toBe(
          UNCONFIRMED,
        );
      },
    );

    it("shows Core's own answer that the save is unconfirmed in Core's words (twin)", async () => {
      passwordRoute.mockResolvedValueOnce(
        refusal(502, "PASSWORD_UNCONFIRMED", UNCONFIRMED),
      );
      render(<ChangePasswordForm />);
      fillChange();
      submit();
      expect((await screen.findByRole("alert")).textContent).toBe(UNCONFIRMED);
    });
  });

  it("keeps its own sentence for an ended session in a signed-in area (twin of N4 bounded addition, K1)", async () => {
    passwordRoute.mockResolvedValueOnce(
      refusal(
        401,
        "PASSWORD_SIGNED_OUT",
        "Sign in again, then change your password.",
      ),
    );
    render(<ChangePasswordForm />);
    fillChange();
    submit();
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Sign in again, then change your password.",
    );
  });

  it("says what a change does to the person's other sessions", () => {
    render(<ChangePasswordForm />);
    expect(
      screen.getByText("Changing it signs you out on your other devices."),
    ).toBeTruthy();
  });

  it("refuses reusing the current password", async () => {
    render(<ChangePasswordForm />);
    fill("Current password", "same old phrase");
    fill("New password", "same old phrase");
    fill("Confirm new password", "same old phrase");
    submit();

    await expect(
      screen.findByText("Choose a password you haven’t used here."),
    ).resolves.toBeTruthy();
    expect(passwordRoute).not.toHaveBeenCalled();
  });

  it("keeps focus in the form while saving and returns it to the button", async () => {
    let finish!: (value: Response) => void;
    passwordRoute.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    render(<ChangePasswordForm />);
    fillChange();
    const button = screen.getByRole("button", { name: "Change password" });
    button.focus();
    submit();

    const form = screen.getByRole("form", { name: "Change password" });
    await waitFor(() => expect(document.activeElement).toBe(form));
    finish(Response.json({ ok: true }));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Change password" }),
      ),
    );
  });
});

describe("ISM-06: the change of password form while a save is in flight", () => {
  const holdAnswer = () => {
    let finish: (value: Response) => void = () => undefined;
    passwordRoute.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );

    return (value: Response) => finish(value);
  };

  const formOf = () => screen.getByRole("form", { name: "Change password" });

  const changed = () => screen.findByText("Your password has been changed.");

  it("writes the password once when two submits reach the form before React re-renders", async () => {
    const finish = holdAnswer();
    render(<ChangePasswordForm />);
    fillChange();
    const form = formOf();

    act(() => {
      fireEvent.submit(form);
      fireEvent.submit(form);
    });

    finish(Response.json({ ok: true }));
    await changed();
    expect(passwordRoute).toHaveBeenCalledOnce();
  });

  it("writes the password once for two ordinary submits, and lets a later change through once the first has settled", async () => {
    const finish = holdAnswer();
    render(<ChangePasswordForm />);
    fillChange();
    const form = formOf();

    fireEvent.submit(form);
    fireEvent.submit(form);

    finish(Response.json({ ok: true }));
    await changed();
    expect(passwordRoute).toHaveBeenCalledOnce();

    passwordRoute.mockResolvedValueOnce(Response.json({ ok: true }));
    fillChange("a new long phrase");
    fill("New password", "another long phrase");
    fill("Confirm new password", "another long phrase");
    submit();
    await waitFor(() => expect(passwordRoute).toHaveBeenCalledTimes(2));
  });
});
