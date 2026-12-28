// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render as renderScreen,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LoginScreen } from "../../../../packages/ui/components/auth/LoginScreen";
import type { LoginScreenProps } from "../../../../packages/ui/components/auth/LoginScreen";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../packages/ui/node_modules/@tanstack/react-query/build/modern/index.js";

import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";

const REFUSAL =
  "We couldn’t sign you in with that email and password. Check them and try again, or reset your password.";

const router = {
  bfcacheId: "login-refusal-focus",
  back: vi.fn(),
  forward: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
  prefetch: vi.fn(),
};

const answers: PromiseWithResolvers<Response>[] = [];

function answerNextSignIn(response: Response) {
  const answer = answers.shift();

  if (!answer) {
    throw new Error("No sign-in request is waiting for an answer");
  }

  answer.resolve(response);
}

function refusal() {
  return Response.json(
    { ok: false, code: "SIGN_IN_REFUSED", error: REFUSAL },
    { status: 401 },
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  answers.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL, init?: { method?: string }) => {
      if (input === "/api/auth/sign-in" && init?.method === "POST") {
        const answer = Promise.withResolvers<Response>();
        answers.push(answer);

        return await answer.promise;
      }

      if (input === "/api/auth/session" && init?.method === "GET") {
        return Response.json({ user: null });
      }

      if (input === "/api/auth/demo-account" && init?.method === "GET") {
        return Response.json({ roles: {} });
      }

      throw new Error(`Unexpected auth request: ${String(input)}`);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderLogin(appId: LoginScreenProps["appId"] = "admin") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  renderScreen(
    <AppRouterContext.Provider value={router}>
      <QueryClientProvider client={client}>
        <LoginScreen appId={appId} nextPath="/" demoOnly={false} />
      </QueryClientProvider>
    </AppRouterContext.Provider>,
  );

  fireEvent.change(screen.getByLabelText("Email"), {
    target: { value: "fixture@example.test" },
  });
  fireEvent.change(screen.getByLabelText("Password"), {
    target: { value: "wrong password" },
  });

  return {
    email: screen.getByLabelText("Email"),
    password: screen.getByLabelText("Password"),
    signIn: screen.getByRole("button", { name: "Sign in" }),
    showPassword: screen.getByRole("button", { name: "Show password" }),
  };
}

function submitFromButton(signIn: HTMLElement, focusAfter: "body" | "button") {
  signIn.focus();

  if (focusAfter === "body") {
    signIn.blur();
  }

  act(() => {
    signIn.closest("form")?.requestSubmit(signIn);
  });
  expect(signIn).toHaveProperty("disabled", true);
  expect(document.activeElement).toBe(
    focusAfter === "body" ? document.body : signIn,
  );
}

function expectRefusal(
  { email, password }: ReturnType<typeof renderLogin>,
  invalid: "true" | null,
) {
  const alert = screen.getByRole("alert");
  expect(alert.textContent).toBe(REFUSAL);

  for (const input of [email, password]) {
    expect(input.getAttribute("aria-describedby")).toBe(alert.id);
    expect(input.getAttribute("aria-invalid")).toBe(invalid);
  }
}

describe.each(["admin", "donor", "missionary"] as const)(
  "%s sign-in refusal (UI-076)",
  (appId) => {
    it.each([
      ["email", "edited@example.test"],
      ["password", "edited password"],
    ] as const)(
      "keeps the alert after editing the %s and marks only a refused retry",
      async (field, value) => {
        const form = renderLogin(appId);
        submitFromButton(form.signIn, "body");
        form[field].focus();
        fireEvent.change(form[field], { target: { value } });

        await act(async () => {
          answerNextSignIn(refusal());
        });

        expect(document.activeElement).toBe(form[field]);
        expect(form[field]).toHaveProperty("value", value);
        expectRefusal(form, null);

        submitFromButton(form.signIn, "body");
        expect(screen.queryByRole("alert")).toBeNull();
        await act(async () => {
          answerNextSignIn(refusal());
        });

        expect(document.activeElement).toBe(form.email);
        expectRefusal(form, "true");

        fireEvent.change(form[field], { target: { value: `new-${value}` } });
        expectRefusal(form, null);
      },
    );
  },
);

describe("a refused sign-in returns keyboard focus to the form (KB-13)", () => {
  it.each(["body", "button"] as const)(
    "moves focus to the email field, which names the error, when focus is left on the %s",
    async (focusAfter) => {
      const { email, signIn } = renderLogin();

      submitFromButton(signIn, focusAfter);

      await act(async () => {
        answerNextSignIn(refusal());
      });

      await waitFor(() => expect(signIn).toHaveProperty("disabled", false));
      expect(document.activeElement).toBe(email);
      expect(email.getAttribute("aria-invalid")).toBe("true");

      const describedBy = email.getAttribute("aria-describedby");
      expect(describedBy).toBeTruthy();
      expect(document.querySelector(`[id="${describedBy}"]`)?.textContent).toBe(
        REFUSAL,
      );
    },
  );

  it("does it again for a second refusal with the same message", async () => {
    const { email, signIn } = renderLogin();

    submitFromButton(signIn, "body");
    await act(async () => {
      answerNextSignIn(refusal());
    });
    await waitFor(() => expect(document.activeElement).toBe(email));

    submitFromButton(signIn, "body");
    await act(async () => {
      answerNextSignIn(refusal());
    });

    await waitFor(() => expect(signIn).toHaveProperty("disabled", false));
    expect(document.activeElement).toBe(email);
    expect(
      vi
        .mocked(fetch)
        .mock.calls.filter(([input]) => input === "/api/auth/sign-in"),
    ).toHaveLength(2);
  });

  it("leaves focus where the person moved it while the request was pending", async () => {
    const { signIn, showPassword } = renderLogin();

    submitFromButton(signIn, "body");
    showPassword.focus();

    await act(async () => {
      answerNextSignIn(refusal());
    });

    await waitFor(() => expect(signIn).toHaveProperty("disabled", false));
    expect(screen.getByText(REFUSAL)).toBeTruthy();
    expect(document.activeElement).toBe(showPassword);
  });

  it("keeps focus in the password field after Enter there", async () => {
    const { password, signIn } = renderLogin();

    password.focus();
    act(() => {
      password.closest("form")?.requestSubmit();
    });
    expect(signIn).toHaveProperty("disabled", true);

    await act(async () => {
      answerNextSignIn(refusal());
    });

    await waitFor(() => expect(signIn).toHaveProperty("disabled", false));
    expect(screen.getByText(REFUSAL)).toBeTruthy();
    expect(document.activeElement).toBe(password);
  });

  it("moves no focus when the sign-in succeeds", async () => {
    const { email, signIn } = renderLogin();

    submitFromButton(signIn, "button");
    await act(async () => {
      answerNextSignIn(Response.json({ ok: true }));
    });

    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/"));
    expect(document.activeElement).not.toBe(email);
  });
});
