// @vitest-environment jsdom
import "next/dist/server/node-environment-baseline";
import { webcrypto } from "node:crypto";
import { siteConfig } from "@asym/config/site-client";
import { renderToReadableStream } from "react-dom/server";
import { assert, afterEach, expect, test, vi } from "vitest";

import PublicLayout from "../../../../apps/donor/app/(public)/layout";

import { createAuthRequests } from "../../auth/next-auth-request";
import { signSiteChromeProof } from "@asym/auth/release-admission";
import {
  SITE_ID_HEADER,
  SITE_CHROME_STAMP_HEADER,
  NAME_GENERATION_HEADER,
  PATHNAME_HEADER,
} from "@asym/auth/request-headers";

const SITE_NAME = "Harbor Light Mission";

const unexpected: string[] = [];
const requests = createAuthRequests();
const host = "harbor.example.org";
const siteId = "00000000-0000-4000-8000-0000000000a1";

afterEach(async () => {
  try {
    await requests.settle();
    assert.deepEqual(unexpected.splice(0), []);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

async function renderLayout(
  streamed: boolean,
  lookUpPortal = async () => Response.json([]),
) {
  vi.stubGlobal("crypto", webcrypto);
  vi.stubEnv("PUBLIC_RELEASES_ENABLED", "true");
  vi.stubEnv("FRONT_STAMP_KEY_ADMIN", "fixture-only-for-test-chrome-signing");
  const proof = await signSiteChromeProof(host, "/about-us");
  assert.isNotNull(proof);
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const body = request.method === "POST" ? await request.text() : null;

      if (body === JSON.stringify({ p_host: host })) {
        if (
          request.url === "http://127.0.0.1:54321/rest/v1/rpc/read_public_site"
        ) {
          return Response.json([
            {
              site_id: siteId,
              generation: 1,
              name: SITE_NAME,
              navigation: {
                items: [{ label: "Where we serve", href: "/about-us" }],
                footer: {
                  purpose: "footer",
                  items: [{ label: "Visit us", href: "/visit" }],
                },
              },
              footer_credit: false,
            },
          ]);
        }

        if (
          request.url ===
          "http://127.0.0.1:54321/rest/v1/rpc/resolve_verified_host"
        ) {
          return await lookUpPortal();
        }
      }

      unexpected.push(request.url);
      throw new Error("Unexpected site read");
    },
  );

  const request = new Request(`https://${host}/about-us`, {
    headers: {
      host,
      [SITE_ID_HEADER]: siteId,
      [SITE_CHROME_STAMP_HEADER]: proof,
      [NAME_GENERATION_HEADER]: "1",
      [PATHNAME_HEADER]: "/about-us",
    },
  });

  const layout = (
    <PublicLayout>
      <p data-testid="route-child">Route content</p>
    </PublicLayout>
  );

  const container = document.createElement("div");

  const response = await requests.inRequest(request, async () => {
    const stream = await renderToReadableStream(
      <html lang="en">
        <body>
          <div id="layout-shell">{layout}</div>
        </body>
      </html>,
    );

    if (streamed) {
      await stream.allReady;
    }

    return new Response(stream);
  });

  container.innerHTML = await response.text();

  const shell = container.querySelector("#layout-shell");
  assert.isNotNull(shell);

  return shell;
}

async function renderAndCheckMain(streamed: boolean) {
  const container = await renderLayout(streamed);
  const mains = container.querySelectorAll("main");
  expect(mains).toHaveLength(1);
  const main = mains[0];
  assert.isDefined(main);
  expect(main.id).toBe("main-content");
  expect(main.getAttribute("tabindex")).toBe("-1");
  expect(main.querySelector('[data-testid="route-child"]')).not.toBeNull();

  const skipLinks = [...container.querySelectorAll("a")].filter(
    (link) => link.textContent === "Skip to main content",
  );

  expect(skipLinks).toHaveLength(1);
  const [skip] = skipLinks;
  assert.isDefined(skip);
  const href = skip.getAttribute("href") ?? "";
  expect(href.startsWith("#")).toBe(true);
  expect(container.querySelectorAll(`[id="${href.slice(1)}"]`)).toHaveLength(1);
  expect(container.querySelector(`[id="${href.slice(1)}"]`)).toBe(main);

  return container.querySelector("header")?.textContent ?? "";
}

test("the public layout, which holds the page's main since the (solid) layout left (AL-2680 4e part 2b), renders one focusable main around its page, and the skip link names that main in the same render, in its static shell", async () => {
  const headerText = await renderAndCheckMain(false);
  expect(headerText).not.toContain(SITE_NAME);
  expect(headerText).not.toContain(siteConfig.name);
});

test("the public layout, which holds the page's main since the (solid) layout left (AL-2680 4e part 2b), renders one focusable main around its page, and the skip link names that main in the same render, once the Site's header streams in", async () => {
  const headerText = await renderAndCheckMain(true);
  expect(headerText).toContain(SITE_NAME);
});

test("AL-1356: without scripts the footer arrives whole and in its order when the lookup behind Giving answers last", async () => {
  vi.stubEnv("NEXT_PUBLIC_DONOR_URL", "https://give.asymmetric.al");
  const asked = Promise.withResolvers<boolean>();
  const answered = Promise.withResolvers<Response>();

  const rendered = renderLayout(false, async () => {
    asked.resolve(true);

    return await answered.promise;
  });

  await asked.promise;
  await new Promise((resolve) => {
    setTimeout(resolve, 50);
  });
  answered.resolve(
    Response.json([
      {
        site_id: siteId,
        surfaces: ["website"],
        state: "active",
        is_home: false,
      },
    ]),
  );

  const streamed = (await rendered).parentElement;
  assert.isNotNull(streamed);
  const late = streamed.querySelectorAll("div[hidden] > footer");
  expect(late).toHaveLength(1);
  const words = late[0]?.textContent ?? "";

  const places = [
    SITE_NAME,
    "Visit us",
    "Giving",
    "Donor Portal",
    "Privacy Policy",
  ].map((part) => words.indexOf(part));

  expect(places).not.toContain(-1);
  expect(places).toEqual([...places].sort((a, b) => a - b));
  expect(streamed.textContent.split("Donor Portal")).toHaveLength(2);
});
