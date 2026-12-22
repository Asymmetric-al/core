// @vitest-environment node

import { createAuthRequests } from "../../auth/next-auth-request";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { isRedirectError } from "next/dist/client/components/redirect-error";
import { getURLFromRedirectError } from "next/dist/client/components/redirect";
import { isValidElement } from "react";
import type { LoginScreenProps } from "@asym/ui/components/auth/LoginScreen";
import { renderToStaticMarkup } from "react-dom/server";
import {
  afterEach,
  beforeEach,
  assert,
  describe,
  expect,
  it,
  vi,
} from "vitest";

type LoginFixture = {
  headers: Headers;
  screen: { nextPath: string | null; demoOnly: boolean }[];
  forgotPasswordHref: (string | null | undefined)[];
};

const state: LoginFixture = {
  headers: new Headers(),
  screen: [],
  forgotPasswordHref: [],
};

const requests = createAuthRequests();

const unexpected = vi
  .fn<typeof fetch>()
  .mockRejectedValue(new Error("Unexpected login request"));

vi.stubEnv("DEMO_ONLY_LOGIN", "true");

vi.stubEnv("SKIP_ENV_VALIDATION", "0");

const { QueryProvider } = await import("@asym/database/providers");
const { LoginScreen } = await import("@asym/ui/components/auth/LoginScreen");

const { default: LoginPage } =
  await import("../../../../apps/admin/app/(auth)/login/page");

const OPS = "ops.test";

async function renderScreen(next: string) {
  const page: React.ReactElement<React.PropsWithChildren> = await LoginPage({
    searchParams: Promise.resolve({ next }),
  });

  const router = {
    bfcacheId: "initial",
    back: vi.fn(),
    forward: vi.fn(),
    refresh: vi.fn(),
    replace: vi.fn(),
    push: vi.fn(),
    prefetch: vi.fn(),
  };

  renderToStaticMarkup(
    <AppRouterContext value={router}>
      <QueryProvider>{page}</QueryProvider>
    </AppRouterContext>,
  );

  const { children } = page.props;

  const content: readonly React.ReactNode[] = Array.isArray(children)
    ? children
    : [children];

  for (const child of content) {
    if (isValidElement<LoginScreenProps>(child) && child.type === LoginScreen) {
      const { appId, nextPath, demoOnly, forgotPasswordHref } = child.props;
      expect(appId).toBe("admin");
      state.screen.push({ nextPath, demoOnly });
      state.forgotPasswordHref.push(forgotPasswordHref);
    }
  }
}

async function render(next: string) {
  const request = new Request("https://ops.test/login", {
    headers: state.headers,
  });

  await requests.inRequest(request, async () => {
    await renderScreen(next);

    return new Response(null);
  });

  const screen = state.screen.at(-1);
  assert.isDefined(screen);

  return screen;
}

async function signedInRedirect(next: string) {
  const user = { id: "00000000-0000-4000-8000-000000000002" };

  const session = Buffer.from(
    JSON.stringify({
      access_token: "login-test-access",
      refresh_token: "login-test-refresh",
      expires_at: 4_102_444_800,
      user,
    }),
  ).toString("base64url");

  const headers = new Headers(state.headers);
  headers.set("cookie", `__Host-sb-127-auth-token=base64-${session}`);

  const request = new Request(`https://${headers.get("host")}/login`, {
    headers,
  });

  const userRead = vi.fn<typeof fetch>(async (input, init) => {
    if (
      input !== "http://127.0.0.1:54321/auth/v1/user" ||
      (init?.method ?? "GET") !== "GET" ||
      new Headers(init?.headers).get("authorization") !==
        "Bearer login-test-access"
    ) {
      return await unexpected(input, init);
    }

    return Response.json(user);
  });

  vi.stubGlobal("fetch", userRead);

  const outcome: unknown = await requests
    .inRequest(request, async () => {
      await LoginPage({
        searchParams: Promise.resolve({ next }),
      });

      return new Response(null);
    })
    .catch((error: unknown) => error);

  if (!isRedirectError(outcome)) {
    throw new Error("Expected the signed-in visitor to be redirected", {
      cause: outcome,
    });
  }

  expect(userRead).toHaveBeenCalledOnce();

  return getURLFromRedirectError(outcome);
}

beforeEach(() => {
  vi.stubGlobal("fetch", unexpected);
  state.headers = new Headers({ host: OPS });
  state.screen = [];
  state.forgotPasswordHref = [];
  vi.stubEnv("OPERATIONS_NAMES", OPS);
});

afterEach(async () => {
  try {
    await requests.settle();
    assert.deepEqual(unexpected.mock.calls, []);
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  }
});

describe("on: the sign-in page on an operations address", () => {
  beforeEach(() => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
    vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
  });

  it("lands on /operator whatever next says, and shows the password form even with DEMO_ONLY_LOGIN=true", async () => {
    await expect(render("/donors")).resolves.toEqual({
      nextPath: "/operator",
      demoOnly: false,
    });
    await expect(signedInRedirect("/donors")).resolves.toBe("/operator");
  });

  it("uses the Admin landing page when a signed-in visitor has no usable next on another host", async () => {
    state.headers = new Headers({ host: "a.test" });
    await expect(signedInRedirect("/login")).resolves.toBe("/");
  });

  it("offers no password-reset link, which the operations address does not answer", async () => {
    await render("/donors");
    expect(state.forgotPasswordHref).toEqual([null]);
    await expect(signedInRedirect("/donors")).resolves.toBe("/operator");
  });

  it.each([
    [
      "a stamped request (a page-scope header)",
      { "x-asym-name-tenant": "00000000-0000-0000-0000-000000000001" },
    ],
    ["a front header", { "x-asym-front-origin": "https://a.test" }],
    ["another host", { host: "a.test" }],
  ])(
    "keeps next and DEMO_ONLY_LOGIN for %s, as today (guard)",
    async (_label, extra) => {
      state.headers = new Headers({ host: OPS, ...extra });
      await expect(render("/donors")).resolves.toEqual({
        nextPath: "/donors",
        demoOnly: true,
      });
      expect(state.forgotPasswordHref).toEqual([undefined]);
      await expect(signedInRedirect("/donors")).resolves.toBe("/donors");
    },
  );
});

describe.each([
  ["unset", undefined],
  ["0", "0"],
] as const)("off (switch %s): as today (guard)", (_label, value) => {
  it("keeps next and DEMO_ONLY_LOGIN on an operations name", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", value);
    vi.stubEnv("CORE_APP_BASE_PATH", "");
    await expect(render("/donors")).resolves.toEqual({
      nextPath: "/donors",
      demoOnly: true,
    });
    expect(state.forgotPasswordHref).toEqual([undefined]);
    await expect(signedInRedirect("/donors")).resolves.toBe("/donors");
  });
});
