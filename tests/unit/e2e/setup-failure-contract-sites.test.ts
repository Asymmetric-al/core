import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";

import type * as CmsHelpers from "../../e2e/cms-skip-if-no-payload";

const pw = vi.hoisted(() => {
  class SkippedError extends Error {
    override name = "SkippedError";
  }

  type Body = (fixtures: { page: unknown }) => Promise<void>;

  const cases = new Map<string, Body>();

  const skip = vi.fn((condition?: boolean, description?: string) => {
    if (condition) {
      throw new SkippedError(String(description));
    }
  });

  const test = Object.assign(
    (title: string, body: Body) => {
      cases.set(title, body);
    },
    {
      describe: (_title: string, body: () => void) => body(),
      skip,
      use: vi.fn(),
    },
  );

  const productAssertion = () => {
    throw new Error("the setup branch reached a product assertion");
  };

  return { Skipped: SkippedError, cases, skip, test, expect: productAssertion };
});

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Playwright registers specs and implements test.skip through its runner at import and execution. No injected runner adapter or HTTP transport can capture those cases and skips in Vitest.
vi.mock("@playwright/test", () => ({ test: pw.test, expect: pw.expect }));

const CMS_FLAG = "ASYM_E2E_REQUIRE_CMS_FIXTURES";
const REQUIRED = /^Required E2E setup unavailable: /;
const PAYLOAD_DOWN_REASON = /^Payload cannot reach Postgres\./;

function skippedSetup(reason: RegExp) {
  return z.strictObject({
    kind: z.literal("skipped"),
    message: z.string().regex(reason),
  });
}

function caseTitled(pattern: RegExp) {
  const titles = [...pw.cases.keys()].filter((title) => pattern.test(title));
  expect(titles, String(pattern)).toHaveLength(1);

  const [title] = titles;
  assert.isDefined(title);
  const body = pw.cases.get(title);
  assert.isDefined(body);

  return body;
}

function locator(visible: boolean) {
  return {
    waitFor: async () => {
      if (!visible) {
        throw new Error("locator.waitFor: Timeout");
      }
    },
    isVisible: async () => visible,
  };
}

function webStudioPage(state: {
  shell: boolean;
  login: boolean;
  body: string;
}) {
  const shell = locator(state.shell);
  const failure = locator(false);
  const login = locator(state.login);

  return {
    getByTestId: () => shell,
    getByText: () => failure,
    getByRole: (role: string, options: { name: string }) =>
      role === "button" && options.name === "Sign in" ? login : failure,
    url: () =>
      state.login
        ? "http://localhost/login?next=/web-studio"
        : "http://localhost/web-studio",
    content: async () => `<html><body>${state.body}</body></html>`,
    locator: () => ({
      innerText: async () => state.body,
      textContent: async () => state.body,
    }),
    on: vi.fn(),
  };
}

async function outcome<Result>(run: () => Promise<Result>) {
  try {
    await run();

    return { kind: "passed" as const, message: "" };
  } catch (error) {
    assert.instanceOf(error, Error);

    return {
      kind: error instanceof pw.Skipped ? ("skipped" as const) : "failed",
      message: error.message,
    };
  }
}

beforeEach(() => {
  pw.skip.mockClear();
  vi.stubEnv("CI", "");
  vi.stubEnv(CMS_FLAG, "");
});

afterEach(() => vi.unstubAllEnvs());

describe("CMS helpers: Payload setup failures fail only under the CMS fixture flag", () => {
  const unreachable = () =>
    webStudioPage({
      shell: false,
      login: false,
      body: "Error: cannot connect to Postgres",
    });

  it.each([
    [
      "a rendered database failure",
      (helpers: typeof CmsHelpers) =>
        helpers.skipIfPayloadDatabaseUnreachable(unreachable()),
    ],
    [
      "a database failure seen on the console",
      (helpers: typeof CmsHelpers) =>
        helpers.waitForWebStudioShellOrSkip(
          webStudioPage({ shell: false, login: false, body: "" }),
          () => true,
        ),
    ],
  ])("%s", async (_label, run) => {
    const helpers = await import("../../e2e/cms-skip-if-no-payload");

    vi.stubEnv("CI", "1");
    const optional = await outcome(() => run(helpers));
    expect(optional, "CI without the CMS flag").toEqual(
      expect.schemaMatching(skippedSetup(PAYLOAD_DOWN_REASON)),
    );

    pw.skip.mockClear();
    vi.stubEnv(CMS_FLAG, "1");
    const promised = await outcome(() => run(helpers));
    expect(promised.kind, promised.message).toBe("failed");
    expect(promised.message).toMatch(REQUIRED);
    expect(promised.message).toMatch(
      new RegExp(
        `^Required E2E setup unavailable: ${PAYLOAD_DOWN_REASON.source.slice(1)}`,
      ),
    );
    expect(promised.message).toContain(CMS_FLAG);
    expect(pw.skip).not.toHaveBeenCalled();
  });

  it("a missing shell with unrelated CMS text still fails without the fixture flag", async () => {
    const helpers = await import("../../e2e/cms-skip-if-no-payload");

    const missing = await outcome(() =>
      helpers.waitForWebStudioShellOrSkip(
        webStudioPage({
          shell: false,
          login: false,
          body: "Site Studio notes on CMS pages",
        }),
        () => false,
      ),
    );

    expect(missing.kind).toBe("failed");
    expect(missing.message).toMatch(/Web Studio native shell did not render/);
    expect(pw.skip).not.toHaveBeenCalled();
  });

  it.each([
    ["without the fixture flag", ""],
    ["under the fixture flag", "1"],
  ])(
    "the Mission Control sign-in in place of the shell fails as a regression, %s",
    async (_label, flag) => {
      const helpers = await import("../../e2e/cms-skip-if-no-payload");
      vi.stubEnv(CMS_FLAG, flag);

      const signedOut = await outcome(() =>
        helpers.waitForWebStudioShellOrSkip(
          webStudioPage({ shell: false, login: true, body: "Sign in" }),
          () => false,
        ),
      );

      expect(signedOut.kind).toBe("failed");
      expect(signedOut.message).toMatch(
        /^Web Studio native shell did not render/,
      );
      expect(pw.skip).not.toHaveBeenCalled();
    },
  );

  it("a healthy Web Studio shell neither skips nor fails under the flag", async () => {
    const helpers = await import("../../e2e/cms-skip-if-no-payload");
    vi.stubEnv(CMS_FLAG, "1");

    const healthy = await outcome(() =>
      helpers.waitForWebStudioShellOrSkip(
        webStudioPage({ shell: true, login: false, body: "Pages" }),
        () => false,
      ),
    );

    expect(healthy).toEqual({ kind: "passed", message: "" });
    expect(pw.skip).not.toHaveBeenCalled();
  });
});

describe("CMS unknown address: a 5xx on the missing-page route", () => {
  const serverError = () => ({
    goto: vi.fn(async () => ({ status: () => 503 })),
    content: async () => "<html><body></body></html>",
    locator: () => ({ innerText: async () => "" }),
  });

  it("skips without the CMS flag, even under CI, and fails with the flag before any page assertion", async () => {
    await import("../../e2e/cms-unknown-address.spec");
    const address = caseTitled(/an unknown address answers 404/);

    vi.stubEnv("CI", "1");
    const optional = await outcome(() => address({ page: serverError() }));
    expect(optional).toEqual(
      expect.schemaMatching(
        skippedSetup(
          /^Payload public CMS route is unavailable in this environment/,
        ),
      ),
    );

    pw.skip.mockClear();
    vi.stubEnv(CMS_FLAG, "1");
    const promised = await outcome(() => address({ page: serverError() }));
    expect(promised.kind, promised.message).toBe("failed");
    expect(promised.message).toMatch(
      /^Required E2E setup unavailable: Payload public CMS route is unavailable/,
    );
    expect(promised.message).toContain(CMS_FLAG);
    expect(pw.skip).not.toHaveBeenCalled();
  });
});

describe("donate: a failed donor demo session before the giving-off checkout", () => {
  const sessionRefused = () => {
    const goto = vi.fn();

    const page = {
      request: {
        post: async () => ({
          ok: () => false,
          status: () => 503,
          url: () => "http://127.0.0.1:3005/api/auth/demo-account",
          json: async () => ({}),
        }),
      },
      on: vi.fn(),
      waitForResponse: vi.fn(),
      goto,
    };

    return { page, goto };
  };

  it.each([
    {
      session: "the touch checkout case",
      title: /^the amount has a full tap target, and no fee is shown/,
    },
    {
      session: "the synthetic session's case",
      title: /^with giving off, checkout on Core's name offers no payment/,
    },
  ])(
    "$session fails under CI and skips locally, in both cases before the checkout loads",
    async ({ title }) => {
      await import("../../e2e/donate.spec");
      const givingOff = caseTitled(title);

      const local = sessionRefused();
      const optional = await outcome(() => givingOff({ page: local.page }));
      expect(optional).toEqual({
        kind: "skipped",
        message:
          "Donor demo session unavailable: POST /api/auth/demo-account returned 503.",
      });
      expect(local.goto).not.toHaveBeenCalled();

      pw.skip.mockClear();
      vi.stubEnv("CI", "1");
      const ci = sessionRefused();
      const promised = await outcome(() => givingOff({ page: ci.page }));
      expect(promised.kind, promised.message).toBe("failed");
      expect(promised.message).toMatch(
        /^Required E2E setup unavailable: Donor demo session unavailable: POST \/api\/auth\/demo-account returned 503\./,
      );
      expect(promised.message).toContain("This run sets CI");
      expect(ci.goto).not.toHaveBeenCalled();
      expect(pw.skip).not.toHaveBeenCalled();
    },
  );
});
