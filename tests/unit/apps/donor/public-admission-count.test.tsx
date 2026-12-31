import "next/dist/server/node-environment-baseline";
import { NextRequest } from "next/server";
import { renderToReadableStream } from "react-dom/server";
import { afterEach, assert, beforeEach, expect, test, vi } from "vitest";
import { z } from "zod";

import CheckoutPage from "../../../../apps/donor/app/(public)/(solid)/checkout/page";
import SiteNotFound from "../../../../apps/donor/app/(public)/(solid)/help/site-not-found/not-found";
import PublicPageNotFound from "../../../../apps/donor/app/(public)/(solid)/not-found";
import PublicLayout from "../../../../apps/donor/app/(public)/layout";
import { proxy } from "../../../../apps/donor/proxy";

import { createAuthRequests } from "../../auth/next-auth-request";
import { stubOpenGuestGiving } from "../../helpers/guest-giving-env";
import { stubSupabasePublicEnv } from "../../helpers/supabase-public-env";

const HOST = "give.hope-mission.example.org";
const SITE = "aaaaaaaa-1111-4111-8111-111111111111";
const FUND = "11111111-1111-4111-8111-111111111111";

const requests = createAuthRequests();
const admissions: (string | null)[] = [];
const oldAddresses: string[] = [];
const unexpected: string[] = [];

const admissionArgs = z.strictObject({
  p_host: z.literal(HOST),
  p_path: z.string().nullable(),
});

function admissionRow(path: string | null) {
  const live = path !== "/missing";

  return {
    tenant_id: live ? "bbbbbbbb-1111-4111-8111-111111111111" : null,
    release_id:
      live && path !== null ? "cccccccc-1111-4111-8111-111111111111" : null,
    listed: live && path !== null ? true : null,
    site_id: SITE,
    generation: 1,
  };
}

beforeEach(() => {
  stubSupabasePublicEnv();
  stubOpenGuestGiving();
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("PUBLIC_RELEASES_ENABLED", "true");
  vi.stubEnv("FRONT_STAMP_KEY_ADMIN", "fixture-only-for-test-chrome-signing");
  vi.stubEnv("NEXT_PUBLIC_DONOR_URL", "https://give.asymmetric.al");
  admissions.length = 0;
  oldAddresses.length = 0;
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const { pathname } = new URL(request.url);

      if (pathname === "/rest/v1/rpc/admit_public_request_v2") {
        const { p_path: path } = admissionArgs.parse(await request.json());
        admissions.push(path);

        return Response.json([admissionRow(path)]);
      }

      if (pathname === "/rest/v1/rpc/read_public_old_address") {
        const args = admissionArgs.parse(await request.json());
        assert.isNotNull(args.p_path);
        oldAddresses.push(args.p_path);
        assert.equal(request.headers.get("x-asym-live-fund-links"), "1");

        return Response.json([]);
      }

      if (pathname === "/rest/v1/rpc/resolve_verified_host") {
        return Response.json([
          { site_id: SITE, surfaces: ["website"], state: "active" },
        ]);
      }

      if (pathname === "/rest/v1/rpc/read_public_site") {
        return Response.json([
          {
            site_id: SITE,
            generation: 1,
            name: "Hope Mission",
            navigation: { items: [] },
            footer_credit: false,
          },
        ]);
      }

      unexpected.push(request.url);
      throw new Error("Unexpected public page read");
    },
  );
});

afterEach(async () => {
  try {
    await requests.settle();
    assert.deepEqual(unexpected.splice(0), []);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

function forwardedHeaders(response: Response): Headers {
  const names = response.headers.get("x-middleware-override-headers");
  assert.isNotNull(names);
  const headers = new Headers();

  for (const name of names.split(",")) {
    const value = response.headers.get(`x-middleware-request-${name}`);

    if (value !== null) {
      headers.set(name, value);
    }
  }

  return headers;
}

async function visit(path: string, page: React.ReactNode): Promise<string> {
  const url = `https://${HOST}${path}`;

  const admitted = await proxy(
    new NextRequest(url, { headers: { host: HOST } }),
  );

  const response = await requests.inRequest(
    new Request(url, { headers: forwardedHeaders(admitted) }),
    async () => {
      const stream = await renderToReadableStream(
        <PublicLayout>{page}</PublicLayout>,
      );

      await stream.allReady;

      return new Response(stream);
    },
  );

  return await response.text();
}

test.each([
  ["a released page", "/about-us", "/about-us", () => <p>About us</p>],
  ["the home page", "/", "/", () => <p>Welcome</p>],
  ["a page Core owns", "/privacy", null, () => <p>Privacy</p>],
  ["a missing page", "/missing", "/missing", () => <SiteNotFound />],
  [
    "a page withdrawn after the proxy admitted it",
    "/about-us",
    "/about-us",
    () => <PublicPageNotFound />,
  ],
  [
    "checkout",
    "/checkout",
    null,
    () => <CheckoutPage searchParams={Promise.resolve({ fund_id: FUND })} />,
  ],
] as const)(
  "on an organization's name %s asks whether a page is live once, in the proxy, and its links name the website for the way back",
  async (_label, path, asked, page) => {
    const html = await visit(path, page());

    const handOffs = [...html.matchAll(/href="([^"]+\/auth\/hand-off[^"]+)"/g)];

    expect(admissions).toEqual([asked]);
    expect(oldAddresses).toEqual(path === "/missing" ? [path] : []);
    expect(new Set(handOffs.map(([, href]) => href))).toEqual(
      new Set([
        `https://give.asymmetric.al/auth/hand-off?site=${SITE}&amp;to=portal&amp;home=${HOST}`,
      ]),
    );
  },
);
