// @vitest-environment jsdom

import { queryAllByRole, queryAllByText } from "@testing-library/dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { getNavItemsByRole } from "../../../packages/config/navigation";
import { STAFF_PERSONAS } from "../../fixtures/staff-personas";

import "../../e2e/development-smoke/donor.smoke.spec";
import "../../e2e/development-smoke/missionary.smoke.spec";
import "../../e2e/development-smoke/admin.profile-dropdown.spec";

type SmokeFlow = (fixture: {
  page: ReturnType<typeof fixturePage>;
}) => Promise<void>;

const smoke = vi.hoisted(() => ({
  flows: new Map<string, SmokeFlow>(),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Playwright rejects spec registration outside its runner. Register the three flows and check their locators in jsdom without the runner's failure attachments. Core authentication and alert checks run unchanged.
vi.mock("@playwright/test", async (importOriginal) => {
  const playwright = await importOriginal<typeof import("@playwright/test")>();

  const register = Object.assign(
    (title: string, flow: SmokeFlow) => {
      smoke.flows.set(title, flow);
    },
    {
      describe: (_title: string, registerFlows: () => void) => registerFlows(),
      afterEach: () => undefined,
    },
  );

  type FixturePage = ReturnType<typeof fixturePage>;

  type FixtureLocator = ReturnType<FixturePage["locator"]>;

  return {
    test: register,
    expect: playwright.expect.extend({
      toBeVisible(locator: FixtureLocator) {
        return {
          pass: locator.count() > 0,
          message: () => "Expected a visible fixture element",
        };
      },
      toHaveURL(page: FixturePage, expected: RegExp | ((url: URL) => boolean)) {
        const url = page.url();

        return {
          pass:
            expected instanceof RegExp
              ? expected.test(url)
              : Object.is(expected(new URL(url)), true),
          message: () => `Unexpected fixture URL ${url}`,
        };
      },
      toHaveTitle(page: FixturePage, expected: RegExp) {
        return {
          pass: expected.test(page.title()),
          message: () => `Unexpected fixture title ${page.title()}`,
        };
      },
      toHaveCount(locator: FixtureLocator, expected: number) {
        const actual = locator.count();

        return {
          pass: Object.is(actual, expected),
          message: () =>
            `Expected ${expected} fixture elements, found ${actual}`,
        };
      },
      toHaveAttribute(
        locator: FixtureLocator,
        name: string,
        expected: RegExp | string,
      ) {
        const value = locator.getAttribute(name);

        return {
          pass:
            expected instanceof RegExp
              ? value !== null && expected.test(value)
              : value === expected,
          message: () => `Unexpected fixture ${name}: ${value}`,
        };
      },
    }),
  };
});

/**
 * The demo organization's address, where the missionary workspace and Mission
 * Control land (AL-2675).
 */
const TENANT_PREFIX = "/00000000-0000-0000-0000-000000000001";
const SCOPE_MARKER = `<span hidden data-tenant-scope="${TENANT_PREFIX}"></span>`;

/** What the hosted deployment answers, where a case changes it. */
interface Hosted {
  /** Whether the page renders its document scope. */
  scope?: boolean;
  /** Headers on every response the page sees. */
  responseHeaders?: Record<string, string>;
  /** The answer to a tenant address whose inner path names another host. */
  crossing?: { status: number; location?: string };
}

function fixturePage(
  surface: "donor" | "missionary" | "admin",
  content: string,
  hosted: Hosted = {},
) {
  const tenantSurface = surface !== "donor";
  const marker = tenantSurface && hosted.scope !== false ? SCOPE_MARKER : "";
  const responses: ((response: unknown) => void)[] = [];

  document.body.innerHTML = `${marker}${content}`;
  let pathname = surface === "donor" ? "/donor-dashboard" : TENANT_PREFIX;

  let title = {
    admin: "Mission Control",
    donor: "Dashboard",
    missionary: "Home | Missionary Workspace",
  }[surface];

  const currentUrl = () => `https://preview.example${pathname}`;

  const respond = () => {
    for (const listener of responses) {
      listener({
        url: currentUrl,
        request: () => ({
          method: () => "GET",
          resourceType: () => "document",
        }),
        status: () => 200,
        headers: () => hosted.responseHeaders ?? {},
      });
    }
  };

  const locator = (elements: Element[]) => ({
    count: () => elements.length,
    first: () => locator(elements.slice(0, 1)),
    waitFor: async ({ state }: { state: string }) => {
      if (state !== "visible" || elements.length === 0) {
        throw new Error("Expected an authenticated marker");
      }
    },
    getAttribute: (name: string) => elements[0]?.getAttribute(name) ?? null,
    click: async () => {
      const element = elements[0];

      if (!element) {
        throw new Error("Cannot click a missing element");
      }

      if (element instanceof HTMLAnchorElement) {
        await page.goto(element.getAttribute("href") ?? "/");
      } else {
        document.querySelector("[role=menu]")?.removeAttribute("hidden");
      }
    },
  });

  const page = {
    url: currentUrl,
    title: () => title,
    getByRole: (
      role: Parameters<typeof queryAllByRole>[1],
      options: Parameters<typeof queryAllByRole>[2],
    ) => locator(queryAllByRole(document.body, role, options)),
    getByText: (text: RegExp) => locator(queryAllByText(document.body, text)),
    locator: (selector: string, options?: { hasText?: RegExp }) => {
      if (
        selector === 'input[type="password"]:visible:not([aria-hidden="true"])'
      ) {
        return locator([
          ...document.querySelectorAll('input[type="password"]'),
        ]);
      }

      const matches = [...document.querySelectorAll(selector)];
      const pattern = options?.hasText;

      return locator(
        pattern
          ? matches.filter((element) => pattern.test(element.textContent ?? ""))
          : matches,
      );
    },
    on: (event: string, listener: (response: unknown) => void) => {
      if (event === "response") {
        responses.push(listener);
      }
    },
    // A tenant address that names another host is refused, unless a case
    // says otherwise.
    request: {
      get: async (url: string) => {
        probes.push(new URL(url).pathname);
        const crossing = hosted.crossing ?? { status: 404 };

        return {
          status: () => crossing.status,
          headers: () =>
            crossing.location ? { location: crossing.location } : {},
        };
      },
    },
    goto: async (target: string) => {
      if (target === (tenantSurface ? "/" : "/donor-dashboard")) {
        respond();

        return;
      }
      // The proxy lands a bare address on the person's organization; a
      // prefixed one is already there.

      pathname =
        tenantSurface && !target.startsWith(TENANT_PREFIX)
          ? `${TENANT_PREFIX}${target}`
          : target;
      title =
        surface === "admin" ? "Administration | Mission Control" : "Partners";
      document.body.innerHTML =
        surface === "admin"
          ? `${marker}<h1>Administration</h1><h2>People and access</h2>`
          : `${marker}<h1>Partners</h1>`;
      respond();
    },
    waitForURL: async (expected: RegExp | ((url: URL) => boolean)) => {
      const matches =
        expected instanceof RegExp
          ? expected.test(pathname)
          : expected(new URL(currentUrl()));

      if (!Object.is(matches, true)) {
        throw new Error(`Unexpected fixture navigation to ${pathname}`);
      }
    },
    waitForLoadState: async () => undefined,
  };

  return page;
}

/** The paths the flows probed with a direct request. */
const probes: string[] = [];

function flowFor(surface: "donor" | "missionary" | "admin") {
  const prefix = surface === "admin" ? "profile dropdown" : surface;
  const match = [...smoke.flows].find(([title]) => title.startsWith(prefix));

  if (!match) {
    throw new Error(`Missing ${surface} smoke flow`);
  }

  return match[1];
}

afterEach(() => {
  document.body.innerHTML = "";
  probes.length = 0;
});

describe("hosted smoke dashboard surface contracts", () => {
  function adminPage(
    {
      adminHref = `${TENANT_PREFIX}/settings`,
      staffHref = `${TENANT_PREFIX}/settings/teams`,
    }: { adminHref?: string; staffHref?: string } = {},
    hosted: Hosted = {},
  ) {
    const { role, capabilities } = STAFF_PERSONAS.tenant_admin;

    const members = getNavItemsByRole(role, capabilities)
      .find((item) => item.id === "admin")
      ?.items?.find((item) => item.id === "admin-teams");

    expect(members?.title).toBe("Members");

    return fixturePage(
      "admin",
      `<button>Open profile menu</button><div role="menu" hidden><a role="menuitem" href="${adminHref}">Administration</a><a role="menuitem" href="${staffHref}">${members?.title}</a><a role="menuitem" href="/help/about">About</a><button role="menuitem">Sign out</button></div>`,
      hosted,
    );
  }

  it("accepts the Members profile shortcut from current admin navigation", async () => {
    const page = adminPage();
    await flowFor("admin")({ page });
    expect(page.url()).toBe(`https://preview.example${TENANT_PREFIX}/settings`);
  });

  it("rejects a Members shortcut with the wrong destination", async () => {
    await expect(
      flowFor("admin")({
        page: adminPage({ staffHref: `${TENANT_PREFIX}/settings/wrong` }),
      }),
    ).rejects.toThrow(
      `Unexpected fixture href: ${TENANT_PREFIX}/settings/wrong`,
    );
  });

  // Council round 2, AR8: Mission Control's hosted flow carries the three
  // checks of the missionary workspace's (one scope, no internal header in a
  // response, the `//` form refused).
  it("rejects Administration and Members links without the tenant prefix", async () => {
    await expect(
      flowFor("admin")({ page: adminPage({ adminHref: "/settings" }) }),
    ).rejects.toThrow("Unexpected fixture href: /settings");
    await expect(
      flowFor("admin")({ page: adminPage({ staffHref: "/settings/teams" }) }),
    ).rejects.toThrow("Unexpected fixture href: /settings/teams");
  });

  it("rejects a Mission Control page rendered without its document scope", async () => {
    await expect(
      flowFor("admin")({ page: adminPage({}, { scope: false }) }),
    ).rejects.toThrow("Expected 1 fixture elements, found 0");
  });

  it("rejects a response that carries the proxy's internal headers", async () => {
    for (const name of [
      "x-asym-tenant-rewrite",
      "x-middleware-request-x-asym-tenant",
      "x-middleware-override-headers",
    ]) {
      await expect(
        flowFor("admin")({
          page: adminPage({}, { responseHeaders: { [name]: "1" } }),
        }),
      ).rejects.toThrow(name);
    }
  });

  it("probes the `//` form under the tenant prefix, and rejects a redirect off the origin", async () => {
    await flowFor("admin")({ page: adminPage() });
    expect(probes).toEqual([
      `${TENANT_PREFIX}//example.invalid/latest/meta-data`,
    ]);

    await expect(
      flowFor("admin")({
        page: adminPage(
          {},
          {
            crossing: {
              status: 307,
              location: "https://example.invalid/latest/meta-data",
            },
          },
        ),
      }),
    ).rejects.toThrow("https://example.invalid");
  });

  it("accepts the donor greeting, giving summary and updates headings", async () => {
    const page = fixturePage(
      "donor",
      "<h1>Welcome back, Preview</h1><h2>Given in 2026</h2><h2>More updates</h2>",
    );

    await flowFor("donor")({ page });
    expect(page.url()).toBe("https://preview.example/donor-dashboard");
  });

  it("requires the donor giving summary beyond an authenticated greeting", async () => {
    const page = fixturePage(
      "donor",
      "<h1>Welcome back</h1><h2>More updates</h2>",
    );

    await expect(flowFor("donor")({ page })).rejects.toThrow(
      "Expected a visible fixture element",
    );
  });

  it("accepts the missionary greeting and support heading before visiting partners", async () => {
    const page = fixturePage(
      "missionary",
      "<h1>Welcome back</h1><h2>Monthly support</h2><h2>Giving by month</h2>",
    );

    await flowFor("missionary")({ page });
    expect(page.url()).toBe(`https://preview.example${TENANT_PREFIX}/donors`);
  });

  it("does not mistake a Next route announcement for a portal error", async () => {
    const page = fixturePage(
      "missionary",
      '<h1>Welcome back</h1><h2>Monthly support</h2><h2>Giving by month</h2><div id="__next-route-announcer__" role="alert">Partners</div>',
    );

    await flowFor("missionary")({ page });
    expect(page.url()).toBe(`https://preview.example${TENANT_PREFIX}/donors`);
  });

  it("ignores empty live regions while the missionary dashboard loads", async () => {
    const page = fixturePage(
      "missionary",
      '<h1>Welcome back</h1><h2>Monthly support</h2><h2>Giving by month</h2><p role="alert">   </p><div role="alert"><span></span></div>',
    );

    await flowFor("missionary")({ page });
    expect(page.url()).toBe(`https://preview.example${TENANT_PREFIX}/donors`);
  });

  it("rejects nested error text on the missionary dashboard", async () => {
    const page = fixturePage(
      "missionary",
      '<h1>Welcome back</h1><h2>Monthly support</h2><h2>Giving by month</h2><div role="alert"><strong>Could not load</strong></div>',
    );

    await expect(flowFor("missionary")({ page })).rejects.toThrow(
      "Expected 0 fixture elements, found 1",
    );
  });

  it("rejects the missionary portal error even when the greeting remains", async () => {
    const page = fixturePage(
      "missionary",
      '<h1>Welcome back</h1><h2>Monthly support</h2><p role="alert">Could not load your portal</p>',
    );

    await expect(flowFor("missionary")({ page })).rejects.toThrow(
      "Expected 0 fixture elements, found 1",
    );
  });
});
