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

import { FullLoginCard } from "../../../../packages/ui/components/auth/FullLoginCard";
import { LoginScreen } from "../../../../packages/ui/components/auth/LoginScreen";
import { RegisterScreen } from "../../../../packages/ui/components/auth/RegisterScreen";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../packages/ui/node_modules/@tanstack/react-query/build/modern/index.js";

const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn() }));

vi.mock("next/navigation", () => ({
  useRouter: () => router,
}));

function deferred<T>() {
  let resolve!: (value: T) => void;

  const promise = new Promise<T>((done) => {
    resolve = done;
  });

  return { promise, resolve };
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

function answerRegistration(answer: () => Promise<Response>) {
  vi.mocked(fetch).mockImplementation(async (input) =>
    String(input).endsWith("/api/auth/registration")
      ? await answer()
      : Response.json({ roles: {} }),
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ roles: {} })),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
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
        document.cookie = "asym_clipboard_reset=; Path=/; Max-Age=0";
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
          if (String(input).endsWith("/api/auth/sign-in")) {
            return await signIn(JSON.parse(String(init?.body)));
          }

          return String(input).endsWith("/api/auth/session")
            ? Response.json({ user: null })
            : Response.json({ roles: {} });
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
      pending.resolve(Response.json({ ok: true }));
    });
    expect(button.hasAttribute("disabled")).toBe(false);
    expect(screen.getByRole("status").textContent).toContain(
      "If fixture@example.test can register here, we’ve sent it a link",
    );
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("blocks repeated submissions and allows a retry after a refusal", async () => {
    const pending = deferred<Response>();

    const answers = [
      () => pending.promise,
      async () => Response.json({ ok: true }),
    ];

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
        .mock.calls.filter(([input]) =>
          String(input).endsWith("/api/auth/registration"),
        ).length;

    expect(registrations()).toBe(1);
    await act(async () => {
      pending.resolve(
        Response.json(
          { ok: false, code: "REGISTRATION_UNAVAILABLE", error: "raw" },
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
