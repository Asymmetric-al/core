// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render as renderScreen,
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

import { FullLoginCard } from "../../../../packages/ui/components/auth/FullLoginCard";
import { LoginScreen } from "../../../../packages/ui/components/auth/LoginScreen";
import { RegisterScreen } from "../../../../packages/ui/components/auth/RegisterScreen";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../packages/ui/node_modules/@tanstack/react-query/build/modern/index.js";

import { z } from "zod";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";

function clearClipboardReset() {
  const {
    jsdom: { cookieJar },
  } = z
    .object({
      jsdom: z.object({ cookieJar: z.unknown() }),
    })
    .parse(globalThis);

  const { setCookieSync } = z
    .object({
      setCookieSync: z.function({
        input: [
          z.string(),
          z.string(),
          z.strictObject({ http: z.literal(false) }),
        ],
      }),
    })
    .parse(cookieJar);

  setCookieSync.call(
    cookieJar,
    "asym_clipboard_reset=; Path=/; Max-Age=0",
    document.URL,
    { http: false },
  );
}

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

function deferred<T>() {
  return Promise.withResolvers<T>();
}

function fillCredentials() {
  fireEvent.change(screen.getByLabelText("Email"), {
    target: { value: "fixture@example.test" },
  });
  fireEvent.change(screen.getByLabelText("Password"), {
    target: { value: "fixture-password" },
  });
}

function renderRegistration() {
  const view = render(<RegisterScreen appId="donor" enabled />);
  fireEvent.change(screen.getByLabelText("Email"), {
    target: { value: "fixture@example.test" },
  });

  return view;
}

const unexpected: string[] = [];

function refuseRequest(input: RequestInfo | URL): never {
  const path = input instanceof Request ? input.url : String(input);
  unexpected.push(path);

  throw new Error(`Unexpected auth request: ${path}`);
}

function answerRegistration(answer: () => Promise<Response>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (input !== "/api/auth/registration" || init?.method !== "POST") {
        return refuseRequest(input);
      }

      return await answer();
    }),
  );
}

const registrationSent = () =>
  Response.json({
    ok: true,
    message: "If that address can register, we’ve sent it a link",
  });

beforeEach(() => {
  vi.resetAllMocks();
  unexpected.length = 0;
  answerRegistration(async () => Response.json({ roles: {} }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();

  if (unexpected.length > 0) {
    throw new Error(`Unexpected auth requests: ${unexpected.join(", ")}`);
  }
});

describe("auth form pending submissions", () => {
  it("keeps registration labels attached to the visible fields after leaving sign-in", () => {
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
        <RegisterScreen appId="donor" enabled />
      </>,
    );

    const form = screen
      .getByRole("button", { name: "Create account" })
      .closest("form");

    assert.isNotNull(form);

    for (const label of form.querySelectorAll("label")) {
      expect(form.contains(label.control), label.textContent ?? "").toBe(true);
    }
  });

  it.each([
    ["on", "1"],
    ["off", ""],
  ])(
    "with the switch %s, registration makes no session in the browser: it asks Core, and the landing step that signs the person in marks the shared origin (N4 2b, ruling D4; AL-2671; base: the browser's sign-up marked it)",
    async (_mode, value) => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", value);

      try {
        render(<RegisterScreen appId="donor" enabled />);
        fireEvent.change(screen.getByLabelText("Email"), {
          target: { value: "fixture@example.test" },
        });
        fireEvent.click(screen.getByRole("button", { name: "Create account" }));
        await waitFor(() =>
          expect(vi.mocked(fetch)).toHaveBeenCalledWith(
            expect.stringMatching(/\/api\/auth\/registration$/),
            expect.objectContaining({ method: "POST" }),
          ),
        );
        expect(document.cookie).not.toContain("asym_clipboard_reset=1");
      } finally {
        clearClipboardReset();
        vi.unstubAllEnvs();
      }
    },
  );

  it("locks login with a natively disabled submit button and unlocks after failure", async () => {
    const pending = deferred<Response>();

    const signIn = vi
      .fn<(body: unknown) => Promise<Response>>()
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(Response.json({ ok: true }));

    vi.stubGlobal(
      "fetch",
      vi.fn(
        async (
          input: string | URL,
          init?: { method?: string; body?: string | null },
        ) => {
          if (input === "/api/auth/sign-in" && init?.method === "POST") {
            return await signIn(JSON.parse(String(init?.body)));
          }

          if (input === "/api/auth/session" && init?.method === "GET") {
            return Response.json({ user: null });
          }

          if (input === "/api/auth/demo-account" && init?.method === "GET") {
            return Response.json({ roles: {} });
          }

          return refuseRequest(input);
        },
      ),
    );

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    const view = render(
      <QueryClientProvider client={client}>
        <LoginScreen
          appId="donor"
          nextPath="/donor-dashboard"
          demoOnly={false}
        />
      </QueryClientProvider>,
    );

    fillCredentials();
    const button = screen.getByRole("button", { name: "Sign in" });
    const form = view.container.querySelector("form");
    assert.isNotNull(form);
    button.focus();
    act(() => {
      form.requestSubmit();
      form.requestSubmit();
    });

    expect(signIn).toHaveBeenCalledOnce();
    expect(signIn).toHaveBeenCalledWith({
      email: "fixture@example.test",
      password: "fixture-password",
    });
    expect(button.hasAttribute("disabled")).toBe(true);
    expect(button.getAttribute("aria-disabled")).not.toBe("true");
    act(() => {
      form.requestSubmit();
    });
    expect(signIn).toHaveBeenCalledOnce();

    await act(async () => {
      pending.resolve(
        Response.json({ ok: false, error: "Try again" }, { status: 401 }),
      );
    });
    await expect(screen.findByText("Try again")).resolves.toBeTruthy();
    expect(button.hasAttribute("disabled")).toBe(false);
    expect(button.getAttribute("aria-disabled")).not.toBe("true");
    await act(async () => {
      form.requestSubmit();
    });
    await waitFor(() => expect(signIn).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith("/donor-dashboard"),
    );
    expect(router.replace).toHaveBeenCalledWith("/donor-dashboard");
    expect(router.refresh).toHaveBeenCalledOnce();
  });

  it("keeps registration loading until Core's route answers", async () => {
    const pending = deferred<Response>();
    answerRegistration(() => pending.promise);
    const view = renderRegistration();
    const button = screen.getByRole("button", { name: "Create account" });
    button.focus();
    await act(async () => {
      const form = view.container.querySelector("form");
      assert.isNotNull(form);
      form.requestSubmit();
    });

    expect(button.hasAttribute("disabled")).toBe(true);
    expect(button.getAttribute("aria-disabled")).not.toBe("true");

    await act(async () => {
      pending.resolve(registrationSent());
    });
    expect(button.hasAttribute("disabled")).toBe(false);
    expect(screen.getByRole("status").textContent).toContain(
      "If that address can register, we’ve sent it a link",
    );
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("blocks repeated submissions and allows a retry after a refusal", async () => {
    const pending = deferred<Response>();

    const answers = [() => pending.promise, async () => registrationSent()];

    answerRegistration(() => {
      const answer = answers.shift();
      assert.isDefined(answer);

      return answer();
    });
    const view = renderRegistration();
    const form = view.container.querySelector("form");
    assert.isNotNull(form);
    act(() => {
      form.requestSubmit();
      form.requestSubmit();
    });

    const registrations = () =>
      vi
        .mocked(fetch)
        .mock.calls.filter(
          ([input]) =>
            !(input instanceof Request) &&
            input.toString().endsWith("/api/auth/registration"),
        ).length;

    expect(registrations()).toBe(1);
    await act(async () => {
      pending.resolve(
        Response.json(
          { ok: false, code: "SOMETHING", error: "raw" },
          { status: 503 },
        ),
      );
    });
    expect(screen.getByRole("alert").textContent).toBe(
      "Your account couldn’t be created. Try again in a moment.",
    );
    await act(async () => {
      form.requestSubmit();
    });
    expect(registrations()).toBe(2);
    expect(screen.getByRole("status").textContent).toContain(
      "we’ve sent it a link",
    );
  });
});
