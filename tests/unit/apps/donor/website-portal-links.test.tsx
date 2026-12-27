import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SITE = "aaaaaaaa-1111-4111-8111-111111111111";
const ORGANIZATION_NAME = "give.hope-mission.example.org";

const request = vi.hoisted<{
  host: string;
  rows: unknown[];
  home: Response;
  lookups: string[];
}>(() => ({
  host: "",
  rows: [],
  home: Response.json([]),
  lookups: [],
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Supply each website host to the hand-off lookup outside Next request storage.
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: request.host }),
}));

const unexpected: string[] = [];

const { FooterPortalSection, NotFoundPortalLink } =
  await import("../../../../apps/donor/app/(public)/website-portal-link");

const activeWebsite = {
  site_id: SITE,
  surfaces: ["website"],
  state: "active",
  is_home: false,
};

async function markup(
  component: () => Promise<React.ReactElement | null>,
): Promise<string> {
  const element = await component();

  return element ? renderToStaticMarkup(element) : "";
}

const liveHome = {
  tenant_id: "bbbbbbbb-1111-4111-8111-111111111111",
  site_id: SITE,
  release_id: "cccccccc-1111-4111-8111-111111111111",
  generation: 1,
  listed: true,
};

const handOffAlone = `https://give.asymmetric.al/auth/hand-off?site=${SITE}&amp;to=portal`;
const handOff = `${handOffAlone}&amp;return=${encodeURIComponent(`https://${ORGANIZATION_NAME}/`)}`;

describe("N5 part 2 invariant 4 (AL-2671): the website's Donor Portal links hand off to Core's donor name", () => {
  beforeEach(() => {
    vi.stubEnv("PUBLIC_RELEASES_ENABLED", "true");
    request.host = ORGANIZATION_NAME;
    request.rows = [activeWebsite];
    request.home = Response.json([liveHome]);
    request.lookups = [];
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://database.example.test");
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        let rpc: Request;
        let body: string;

        try {
          rpc = new Request(input, init);
          body = await rpc.text();
        } catch (error) {
          unexpected.push(String(error));

          throw error;
        }

        if (
          rpc.method === "POST" &&
          rpc.url ===
            "https://database.example.test/rest/v1/rpc/admit_public_request_v2" &&
          body === JSON.stringify({ p_host: request.host, p_path: "/" })
        ) {
          request.lookups.push(`admit_public_request_v2:${request.host}/`);

          return request.home.clone();
        }

        if (
          rpc.method !== "POST" ||
          rpc.url !==
            "https://database.example.test/rest/v1/rpc/resolve_verified_host" ||
          body !== JSON.stringify({ p_host: request.host })
        ) {
          unexpected.push(`${rpc.method} ${rpc.url} ${body}`);
          throw new Error("Unexpected host lookup");
        }

        request.lookups.push(`resolve_verified_host:${request.host}`);

        return Response.json(request.rows);
      },
    );
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PUBLIC_DONOR_URL", "https://give.asymmetric.al");
    vi.stubEnv("DONOR_APP_URL", "");
    vi.stubEnv("VERCEL_PROJECT_PRODUCTION_URL", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();

    if (unexpected.length > 0) {
      throw new Error(
        `Unexpected requests: ${unexpected.splice(0).join(", ")}`,
      );
    }
  });

  describe.each([
    ["the footer's Donor Portal", FooterPortalSection, "Donor Portal"],
    [
      "the not-found page's portal link",
      NotFoundPortalLink,
      "Go to the donor portal",
    ],
  ] as const)("%s", (name, component, label) => {
    it(`${name}, on an organization's name, is the hand-off for the name's entry Site, with the website as the way back (FR-111)`, async () => {
      const html = await markup(component);
      expect(html).toContain(`href="${handOff}"`);
      expect(html).toContain(label);
      expect(html).not.toContain('href="/donor-dashboard"');
      expect(request.lookups.toSorted()).toEqual([
        `admit_public_request_v2:${ORGANIZATION_NAME}/`,
        `resolve_verified_host:${ORGANIZATION_NAME}`,
      ]);
    });

    it("links directly to Core without an unavailable home page when public releases are off", async () => {
      vi.stubEnv("PUBLIC_RELEASES_ENABLED", "false");
      const html = await markup(component);
      expect(html).toContain(`href="${handOffAlone}"`);
      expect(request.lookups).toEqual([
        `resolve_verified_host:${ORGANIZATION_NAME}`,
      ]);
    });

    it.each([
      [
        "has no live home page",
        () =>
          Response.json([
            { ...liveHome, tenant_id: null, release_id: null, listed: null },
          ]),
      ],
      [
        "cannot say whether its home page is live",
        () => Response.json({ message: "down" }, { status: 503 }),
      ],
    ])(
      "links to Core without a return that Core would refuse when the website %s",
      async (_label, home) => {
        request.home = home();
        const html = await markup(component);
        expect(html).toContain(`href="${handOffAlone}"`);
      },
    );

    it(`${name} is not rendered at all with no usable Core origin`, async () => {
      vi.stubEnv("NEXT_PUBLIC_DONOR_URL", "");
      await expect(markup(component)).resolves.toBe("");
      vi.stubEnv("NEXT_PUBLIC_DONOR_URL", `https://${ORGANIZATION_NAME}`);
      await expect(markup(component)).resolves.toBe("");
    });

    it(`${name} is not rendered on a name with no active website Site`, async () => {
      for (const rows of [
        [],
        [{ ...activeWebsite, state: "ready" }],
        [{ ...activeWebsite, surfaces: ["donor_account"] }],
        [{ ...activeWebsite, site_id: null }],
      ]) {
        request.rows = rows;
        await expect(markup(component), JSON.stringify(rows)).resolves.toBe("");
      }
    });

    it(`${name}, on Core's own name, stays on Core's name with no lookup`, async () => {
      request.host = "give.asymmetric.al";
      const html = await markup(component);
      expect(html).toContain('href="/donor-dashboard"');
      expect(request.lookups).toEqual([]);
    });
  });
});
