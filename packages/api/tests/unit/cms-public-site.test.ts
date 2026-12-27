import { VERIFIED_NAME_TIMEOUT_MS } from "@asym/auth/verified-name";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { entryAt } from "../fixtures/defined";
import {
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../fixtures/fake-supabase-client";
import { NAME_MAX_CODE_POINTS } from "../../src/admin/sites/contract";
import { readPublicSite } from "../../src/cms/public";

const HOST = "site-a.localhost:3168";
const SITE_ID = "00000000-0000-4000-8000-0000000000b1";
const GEN = 3;

type RpcAnswer = { data: unknown; error: unknown };

const rpcArgsSchema = z.record(z.string(), z.string());

type SiteTestState = {
  answer: RpcAnswer;
  stalled: boolean;
  calls: { fn: string; args: Record<string, string> }[];
  signals: AbortSignal[];
};

const state: SiteTestState = {
  answer: { data: [], error: null },
  stalled: false,
  calls: [],
  signals: [],
};

const menu = (items: unknown[]) => ({ label: "Main", items });

beforeEach(() => {
  state.answer = {
    data: [
      {
        name: "Harbor Light Mission",
        navigation: menu([
          { label: "About us", href: "/about-us" },
          { label: "Our partners", href: "https://example.org/partners" },
        ]),
        footer_credit: false,
        site_id: SITE_ID,
        generation: GEN,
      },
    ],
    error: null,
  };
  state.stalled = false;
  state.calls = [];
  state.signals = [];
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", undefined);
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const fn = postgrestRequestUrl(input).pathname.replace(
        /^\/rest\/v1\/rpc\//,
        "",
      );

      const args = await parsePostgrestJsonBody(init, rpcArgsSchema);
      state.calls.push({ fn, args });

      if (init?.signal) {
        state.signals.push(init.signal);
      }

      if (state.stalled) {
        return await new Promise<Response>(() => {});
      }

      if (state.answer.error !== null && state.answer.error !== undefined) {
        return Response.json(state.answer.error, { status: 500 });
      }

      return Response.json(state.answer.data);
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("readPublicSite", () => {
  it("reads the Site's name, menu, footer credit, site ID and generation through read_public_site with the host alone", async () => {
    await expect(readPublicSite(HOST)).resolves.toEqual({
      name: "Harbor Light Mission",
      menu: [
        { label: "About us", href: "/about-us" },
        { label: "Our partners", href: "https://example.org/partners" },
      ],
      footerCredit: false,
      siteId: SITE_ID,
      generation: GEN,
    });
    expect(state.calls).toEqual([
      { fn: "read_public_site", args: { p_host: HOST } },
    ]);
  });

  it("keeps a menu item only when its label can be shown and its link passes the public link rule, once per address", async () => {
    state.answer = {
      data: [
        {
          name: "Harbor Light Mission",
          footer_credit: true,
          site_id: SITE_ID,
          generation: GEN,
          navigation: menu([
            // oxlint-disable-next-line eslint/no-script-url -- Reject executable links in untrusted navigation before they reach a public page AL-2728
            { label: "Run this", href: "javascript:alert(1)" },
            { label: "", href: "/empty-label" },
            { label: "   ", href: "/blank-label" },
            { label: "Bell\u0007", href: "/control" },
            { label: "Turned‮around", href: "/direction" },
            { label: "No address" },
            { label: 7, href: "/number-label" },
            { label: "Two slashes", href: "//elsewhere.example/x" },
            "not an item",
            { label: "About us", href: "/about-us" },
            { label: "About us again", href: "/about-us" },
            { label: "  Give  ", href: "/give" },
          ]),
        },
      ],
      error: null,
    };
    await expect(readPublicSite(HOST)).resolves.toEqual({
      name: "Harbor Light Mission",
      menu: [
        { label: "About us", href: "/about-us" },
        { label: "Give", href: "/give" },
      ],
      footerCredit: true,
      siteId: SITE_ID,
      generation: GEN,
    });
  });

  it("keeps drawing an http:// item of a menu that is already live", async () => {
    state.answer = {
      data: [
        {
          name: "Harbor Light Mission",
          navigation: menu([
            { label: "About us", href: "/about-us" },
            { label: "Partner", href: "http://partner.example/team" },
          ]),
          footer_credit: false,
          site_id: SITE_ID,
          generation: GEN,
        },
      ],
      error: null,
    };

    const site = await readPublicSite(HOST);

    expect(site?.menu).toEqual([
      { label: "About us", href: "/about-us" },
      { label: "Partner", href: "http://partner.example/team" },
    ]);
  });

  it("shows at most twelve menu items, in the menu's order", async () => {
    state.answer = {
      data: [
        {
          name: "Harbor Light Mission",
          footer_credit: false,
          site_id: SITE_ID,
          generation: GEN,
          navigation: menu(
            Array.from({ length: 15 }, (_, index) => ({
              label: `Page ${index + 1}`,
              href: `/page-${index + 1}`,
            })),
          ),
        },
      ],
      error: null,
    };
    const site = await readPublicSite(HOST);
    expect(site?.menu.map((item) => item.href)).toEqual(
      Array.from({ length: 12 }, (_, index) => `/page-${index + 1}`),
    );
  });

  it("keeps the name and shows no menu when the Site has no menu it may show, or one of another shape", async () => {
    for (const navigation of [null, "a menu", [], { items: "x" }, {}]) {
      state.answer = {
        data: [
          {
            name: "Harbor Light Mission",
            navigation,
            footer_credit: false,
            site_id: SITE_ID,
            generation: GEN,
          },
        ],
        error: null,
      };
      await expect(readPublicSite(HOST)).resolves.toEqual({
        name: "Harbor Light Mission",
        menu: [],
        footerCredit: false,
        siteId: SITE_ID,
        generation: GEN,
      });
    }
  });

  it("shows no name it cannot show, and keeps the menu", async () => {
    for (const name of [
      null,
      "",
      "  ",
      "Line\u2028break",
      "x".repeat(NAME_MAX_CODE_POINTS + 1),
    ]) {
      state.answer = {
        data: [
          {
            name,
            navigation: menu([{ label: "About", href: "/a" }]),
            footer_credit: false,
            site_id: SITE_ID,
            generation: GEN,
          },
        ],
        error: null,
      };
      await expect(readPublicSite(HOST)).resolves.toEqual({
        name: null,
        menu: [{ label: "About", href: "/a" }],
        footerCredit: false,
        siteId: SITE_ID,
        generation: GEN,
      });
    }
  });

  it("shows a plain name up to the staff write limit (160 code points) and hides 161", async () => {
    expect(NAME_MAX_CODE_POINTS).toBe(160);
    const exactAscii = "a".repeat(NAME_MAX_CODE_POINTS);
    const exactEmoji = `${"a".repeat(NAME_MAX_CODE_POINTS - 1)}🌍`;
    const tooLong = "a".repeat(NAME_MAX_CODE_POINTS + 1);
    const unshowableWithinLimit = `${"a".repeat(80)}\u2028${"a".repeat(79)}`;

    for (const shown of [
      "x".repeat(121),
      "é".repeat(160),
      exactAscii,
      exactEmoji,
    ]) {
      state.answer = {
        data: [
          {
            name: shown,
            navigation: null,
            footer_credit: false,
            site_id: SITE_ID,
            generation: GEN,
          },
        ],
        error: null,
      };
      await expect(readPublicSite(HOST)).resolves.toEqual({
        name: shown,
        menu: [],
        footerCredit: false,
        siteId: SITE_ID,
        generation: GEN,
      });
    }

    for (const hidden of [tooLong, unshowableWithinLimit]) {
      state.answer = {
        data: [
          {
            name: hidden,
            navigation: null,
            footer_credit: false,
            site_id: SITE_ID,
            generation: GEN,
          },
        ],
        error: null,
      };
      await expect(readPublicSite(HOST)).resolves.toEqual({
        name: null,
        menu: [],
        footerCredit: false,
        siteId: SITE_ID,
        generation: GEN,
      });
    }
  });

  it("reads nothing when the read answers no row, more than one row, a row of another shape or an error", async () => {
    for (const answer of [
      { data: [], error: null },
      {
        data: [
          { name: "A", navigation: null },
          { name: "B", navigation: null },
        ],
        error: null,
      },
      { data: [{ navigation: null }], error: null },
      {
        data: [
          {
            name: "A",
            navigation: null,
            site_id: SITE_ID,
            generation: GEN,
          },
        ],
        error: null,
      },
      {
        data: [
          {
            name: "A",
            navigation: null,
            footer_credit: false,
            site_id: "not-a-uuid",
            generation: GEN,
          },
        ],
        error: null,
      },
      {
        data: [
          {
            name: "A",
            navigation: null,
            footer_credit: false,
            site_id: SITE_ID,
            generation: 0,
          },
        ],
        error: null,
      },
      { data: null, error: { message: "permission denied" } },
      { data: "not rows", error: null },
    ]) {
      state.answer = answer;
      await expect(readPublicSite(HOST)).resolves.toBeNull();
    }
  });

  it("reads nothing when the read does not answer within admission's bound, and aborts the call", async () => {
    vi.useFakeTimers();
    state.stalled = true;
    const outcome = readPublicSite(HOST);
    await vi.advanceTimersByTimeAsync(VERIFIED_NAME_TIMEOUT_MS);
    await expect(outcome).resolves.toBeNull();
    expect(entryAt(state.signals, 0).aborted).toBe(true);
  });

  it("AL-3339 ISM-03c: opens an external https item in a new tab only when the box is ticked, and omits the key otherwise so existing checks hold", async () => {
    state.answer = {
      data: [
        {
          name: "Harbor Light Mission",
          footer_credit: false,
          site_id: SITE_ID,
          generation: GEN,
          navigation: menu([
            {
              label: "About us",
              href: "/about-us",
              openInNewTab: true,
            },
            {
              label: "Own site",
              href: `https://${HOST}/our-team`,
              openInNewTab: true,
            },
            {
              label: "Partner",
              href: "https://partner.example/team",
              openInNewTab: true,
            },
            {
              label: "News",
              href: "https://news.example/",
              openInNewTab: false,
            },
          ]),
        },
      ],
      error: null,
    };

    await expect(readPublicSite(HOST)).resolves.toEqual({
      name: "Harbor Light Mission",
      menu: [
        { label: "About us", href: "/about-us" },
        { label: "Own site", href: `https://${HOST}/our-team` },
        {
          label: "Partner",
          href: "https://partner.example/team",
          opensInNewTab: true,
        },
        { label: "News", href: "https://news.example/" },
      ],
      footerCredit: false,
      siteId: SITE_ID,
      generation: GEN,
    });
  });
});
