// @vitest-environment jsdom
import { NextRequest } from "next/server";
import { assert, describe, expect, it } from "vitest";

import { sessionUnavailable } from "../../../packages/auth/staff-session";

const ORIGIN = "http://admin.localhost";
const TENANT = "00000000-0000-4000-8000-000000000001";
const NO_STORE = "private, no-cache, no-store, must-revalidate, max-age=0";

const BROWSER_ACCEPT =
  "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";

const DOCUMENT = { "sec-fetch-dest": "document", accept: BROWSER_ACCEPT };

const ask = (
  address: string,
  headers: Record<string, string> = DOCUMENT,
  method = "GET",
) =>
  sessionUnavailable(
    new NextRequest(`${ORIGIN}${address}`, {
      method,
      headers: { host: "admin.localhost", ...headers },
    }),
  );

const SESSION_HEADERS = {
  "cache-control": NO_STORE,
  expires: "0",
  pragma: "no-cache",
};

const JSON_ANSWER = {
  status: 503,
  headers: { ...SESSION_HEADERS, "content-type": "application/json" },
  body: '{"code":"SESSION_UNAVAILABLE"}',
};

const anyPolicy: unknown = expect.any(String);

const anyPage: unknown = expect.stringMatching(
  /^<!doctype html><html lang="en">/,
);

const PAGE_ANSWER = {
  status: 503,
  headers: {
    ...SESSION_HEADERS,
    "content-security-policy": anyPolicy,
    "content-type": "text/html; charset=utf-8",
    "retry-after": "5",
    "x-content-type-options": "nosniff",
  },
  body: anyPage,
};

const answerOf = async (response: Response) => ({
  status: response.status,
  headers: Object.fromEntries(response.headers),
  body: await response.text(),
});

async function pageOf(response: Response) {
  const html = await response.text();

  return { html, page: new DOMParser().parseFromString(html, "text/html") };
}

describe("a page load while the sign-in check has no answer", () => {
  it.each([
    ["a browser that names a document", "/account", DOCUMENT],
    ["a document without Accept", "/account", { "sec-fetch-dest": "document" }],
    ["an older browser that names none", "/tasks", { accept: BROWSER_ACCEPT }],
    ["the root", "/", DOCUMENT],
    ["a page of an organization", `/${TENANT}~hr/crm`, DOCUMENT],
    ["Web Studio's page", "/web-studio/collections/pages", DOCUMENT],
    ["Web Studio in an older browser", "/web-studio", { accept: "Text/HTML" }],
    [
      "a client that would rather have JSON but takes HTML",
      "/account",
      { accept: "application/json, text/html;q=0.001" },
    ],
    ["a page whose name begins like an API", "/apiary", DOCUMENT],
  ] as const)("%s gets the page", async (_label, address, headers) => {
    await expect(answerOf(ask(address, headers))).resolves.toEqual(PAGE_ANSWER);
  });

  it("says what happened, that nothing changed, and offers one way on", async () => {
    const { page } = await pageOf(ask("/account"));
    const { body, documentElement, title } = page;

    expect(documentElement.lang).toBe("en");
    expect(title).toBe("We can’t open this page right now");
    expect(page.querySelectorAll("h1")).toHaveLength(1);
    expect(page.querySelectorAll("main")).toHaveLength(1);
    expect(
      [...page.querySelectorAll("main > *")].map((e) => e.textContent),
    ).toEqual([
      "We can’t open this page right now",
      "Wait a moment, then try again. Opening this page didn’t change anything you saved.",
      "Try again",
    ]);
    expect(
      page.querySelector('meta[name="viewport"]')?.getAttribute("content"),
    ).toBe("width=device-width,initial-scale=1");
    expect(body.textContent).not.toMatch(
      /core|asymmetric|givehope|supabase|provider|session|503|support/i,
    );
    expect(page.querySelector("script, form, img, link, base")).toBeNull();
  });

  it.each([
    "/crm/people/marker-7f3a?tab=marker-7f3a",
    "//marker-7f3a.example/x",
    `/account?q=%22marker-7f3a%22&r="><script>marker-7f3a</script>`,
    "/account?next=//marker-7f3a.example",
  ])("links to the same address without writing it: %s", async (address) => {
    const { html, page } = await pageOf(ask(address));
    const links = [...page.querySelectorAll("a")];

    expect(links.map((link) => link.getAttribute("href"))).toEqual([""]);
    expect(html).not.toContain("marker-7f3a");
    expect(html).not.toContain("admin.localhost");
    expect(html).not.toContain("<script");
  });

  it.each(["/auth/link/selector-7f3a", "/invite/selector-7f3a"])(
    "asks for the mailed link again on %s, whose secret a link to the same address would drop",
    async (address) => {
      const { html, page } = await pageOf(ask(address));

      expect(
        [...page.querySelectorAll("main > *")].map((e) => e.textContent),
      ).toEqual([
        "We can’t open this page right now",
        "Wait a moment, then open your link again. This visit didn’t use it up.",
      ]);
      expect(page.querySelector("a")).toBeNull();
      expect(html).not.toContain("selector-7f3a");
    },
  );

  it("admits its own style and nothing else, with a new nonce each time", async () => {
    const answers = [ask("/account"), ask("/account")];

    const nonces = await Promise.all(
      answers.map(async (response) => {
        const policy = response.headers.get("content-security-policy");
        const { page } = await pageOf(response);
        const styles = [...page.querySelectorAll("style")];
        const nonce = styles[0]?.getAttribute("nonce");

        assert.isString(nonce);
        expect(styles).toHaveLength(1);
        expect(nonce).toMatch(/^[A-Za-z0-9+/]{22}==$/);
        expect(policy).toBe(
          `default-src 'none'; style-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
        );
        expect(page.querySelector("[style]")).toBeNull();

        return nonce;
      }),
    );

    expect(new Set(nonces).size).toBe(2);
  });

  it("styles the card, the focus ring and a dark theme", async () => {
    const { page } = await pageOf(ask("/account"));
    const style = page.querySelector("style")?.textContent ?? "";
    const [light, dark] = style.split("@media (prefers-color-scheme:dark)");

    assert.isDefined(dark);
    expect(light).toMatch(/--background:oklch\(0\.985 /);
    expect(dark).toMatch(/^\{:root\{--background:oklch\(0\.145 /);
    expect(style).toMatch(/main\{[^}]*max-width:400px/);
    expect(style).toMatch(/:focus-visible\{outline:2px solid var\(--ring\)/);
  });

  it("answers HEAD with the page's headers and no body", async () => {
    const response = ask("/account", DOCUMENT, "HEAD");

    expect(response.body).toBeNull();
    await expect(answerOf(response)).resolves.toEqual({
      ...PAGE_ANSWER,
      body: "",
    });
  });
});

describe("an app served under a path while the sign-in check has no answer", () => {
  const askUnderPath = (address: string) =>
    sessionUnavailable(
      new NextRequest(`${ORIGIN}/admin${address}`, {
        headers: DOCUMENT,
        nextConfig: { basePath: "/admin" },
      }),
    );

  it("tells its pages, its mailed links and its API apart below that path", async () => {
    const { page } = await pageOf(askUnderPath("/account"));
    const mailed = await pageOf(askUnderPath("/invite/selector"));

    expect(page.querySelector("a")?.getAttribute("href")).toBe("");
    expect(mailed.page.querySelector("a")).toBeNull();
    await expect(answerOf(askUnderPath("/api/admin/domains"))).resolves.toEqual(
      JSON_ANSWER,
    );
  });
});

describe("every other request while the sign-in check has no answer", () => {
  it.each([
    ["an API path", "/api/admin/domains"],
    ["the API root", "/api"],
    ["Web Studio's API root", "/web-studio/api"],
    ["Eve's root", "/eve"],
    ["Web Studio's API", "/web-studio/api/pages"],
    ["Eve", "/eve/v1/session"],
    ["Eve under an organization's address", `/${TENANT}/eve/v1/session`],
  ])(
    "%s keeps the JSON even when opened as a document",
    async (_label, address) => {
      await expect(answerOf(ask(address))).resolves.toEqual(JSON_ANSWER);
      await expect(
        answerOf(ask(address, { accept: BROWSER_ACCEPT })),
      ).resolves.toEqual(JSON_ANSWER);
    },
  );

  it.each([
    ["the router's data request", { "sec-fetch-dest": "empty", accept: "*/*" }],
    [
      "a script that asks for HTML",
      { "sec-fetch-dest": "empty", accept: BROWSER_ACCEPT },
    ],
    ["a frame", { "sec-fetch-dest": "iframe", accept: BROWSER_ACCEPT }],
    ["an image", { "sec-fetch-dest": "image", accept: "image/avif,*/*" }],
    ["a client that takes anything", { accept: "*/*" }],
    ["a client that asks for JSON", { accept: "application/json" }],
    ["a client that says nothing", {}],
    ["a client that refuses HTML", { accept: "text/html;q=0, */*" }],
    [
      "a client that refuses HTML with a decimal",
      { accept: "application/json, text/html;q=0.0" },
    ],
    [
      "a client that refuses HTML with three decimals",
      { accept: "application/json, text/html;level=1 ; Q=0.000, */*;q=0.1" },
    ],
  ] as const)("%s keeps the JSON", async (_label, headers) => {
    await expect(answerOf(ask("/account", headers))).resolves.toEqual(
      JSON_ANSWER,
    );
  });

  it.each(["POST", "PUT", "PATCH", "DELETE"])(
    "a %s keeps the JSON even from a document or an older browser",
    async (method) => {
      await expect(
        answerOf(ask("/account", DOCUMENT, method)),
      ).resolves.toEqual(JSON_ANSWER);
      await expect(
        answerOf(ask("/account", { accept: BROWSER_ACCEPT }, method)),
      ).resolves.toEqual(JSON_ANSWER);
    },
  );

  it.each(["/api/admin/domains", "/web-studio/api/pages", "/eve/v1/session"])(
    "a HEAD on %s keeps the JSON's headers",
    async (address) => {
      await expect(answerOf(ask(address, DOCUMENT, "HEAD"))).resolves.toEqual(
        JSON_ANSWER,
      );
    },
  );
});
