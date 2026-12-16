// @vitest-environment node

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

const state = vi.hoisted(() => ({
  headers: new Headers(),
  demoOnly: true,
  visitor: [] as unknown[],
  screen: [] as { nextPath: string | null; demoOnly: boolean }[],
  forgotPasswordHref: [] as (string | null | undefined)[],
}));

vi.mock("next/headers", () => ({
  headers: async () => state.headers,
}));

vi.mock("@asym/env", () => ({
  serverEnv: {
    get DEMO_ONLY_LOGIN() {
      return state.demoOnly;
    },
  },
}));

vi.mock("@asym/auth/auth-screen", () => ({
  requireAnonymousVisitor: async (params: {
    searchParams?: Record<string, string | string[] | undefined>;
  }) => {
    state.visitor.push(params);
    const next = params.searchParams?.next;

    return { nextPath: Array.isArray(next) ? null : (next ?? null) };
  },
}));

vi.mock("@asym/ui/components/auth/LoginScreen", () => ({
  LoginScreen: (props: {
    nextPath: string | null;
    demoOnly: boolean;
    forgotPasswordHref?: string | null;
  }) => {
    state.screen.push({ nextPath: props.nextPath, demoOnly: props.demoOnly });
    state.forgotPasswordHref.push(props.forgotPasswordHref);

    return null;
  },
}));

const { default: LoginPage } =
  await import("../../../../apps/admin/app/(auth)/login/page");

const OPS = "ops.test";

async function render(next: string) {
  const page = await LoginPage({ searchParams: Promise.resolve({ next }) });
  renderToStaticMarkup(page);
  const screen = state.screen.at(-1);
  assert.isDefined(screen);

  return screen;
}

beforeEach(() => {
  state.headers = new Headers({ host: OPS });
  state.demoOnly = true;
  state.visitor = [];
  state.screen = [];
  state.forgotPasswordHref = [];
  vi.stubEnv("OPERATIONS_NAMES", OPS);
});

afterEach(() => {
  vi.unstubAllEnvs();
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
    expect(state.visitor).toEqual([
      { appId: "admin", searchParams: { next: "/operator" } },
    ]);
  });

  it("offers no password-reset link, which the operations address does not answer", async () => {
    await render("/donors");
    expect(state.forgotPasswordHref).toEqual([null]);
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
  });
});
