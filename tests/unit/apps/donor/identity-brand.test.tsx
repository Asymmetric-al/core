import "next/dist/server/node-environment-baseline";
import { readdirSync } from "node:fs";
import path from "node:path";

import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import PublicLayout from "../../../../apps/donor/app/(public)/layout";
import GlobalError from "../../../../apps/donor/app/global-error";
import { RequestPortalBrand } from "../../../../apps/donor/features/donor/components/request-portal-brand";
import { DonorPortalFooter } from "../../../../apps/donor/features/donor/components/donor-portal-footer";

import { portalRequest } from "./portal-request";

import type { Metadata } from "next";
import type { ReactNode } from "react";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "portal-service-fixture");
});

const APP = path.resolve(import.meta.dirname, "../../../../apps/donor/app");
const ROOTS = ["(auth)", "auth", "no-access", "help", "(public)"];
const ORGANIZATION = "Bethel Mission";
const CORE_NAMES = /asym|give ?hope/i;

type Screen =
  | { readonly shows: "organization" }
  | {
      readonly shows: "frame";
      readonly title: string;
      readonly body: string;
      readonly namesOperator: boolean;
    }
  | { readonly shows: "loading"; readonly of: string }
  | { readonly shows: "nothing"; readonly because: string };

const organization: Screen = { shows: "organization" };

const framed = (file: string, title: string): [string, Screen] => [
  file,
  { shows: "frame", title, body: file, namesOperator: false },
];

const framedDocument = (file: string, title: string): [string, Screen] => [
  file,
  { shows: "frame", title, body: file, namesOperator: true },
];

const loading = (of: string): Screen => ({ shows: "loading", of });
const nothing = (because: string): Screen => ({ shows: "nothing", because });

const leadsOn = nothing("leads to /login");

const SCREENS = new Map<string, Screen>([
  ["(auth)/login/page.tsx", organization],
  ["(auth)/login/loading.tsx", loading("(auth)/login/page.tsx")],
  ["(auth)/register/page.tsx", leadsOn],
  ["(auth)/register/loading.tsx", leadsOn],
  ["(auth)/forgot-password/page.tsx", leadsOn],
  ["(auth)/forgot-password/address/page.tsx", leadsOn],
  ["(auth)/forgot-password/callback/route.ts", nothing("a redirect")],
  ["(auth)/forgot-password/reset/page.tsx", organization],
  [
    "(auth)/forgot-password/reset/loading.tsx",
    loading("(auth)/forgot-password/reset/page.tsx"),
  ],
  ["auth/[...slug]/route.ts", nothing("an empty 404")],
  ["auth/callback/route.ts", nothing("a redirect")],
  ["auth/claim/page.tsx", organization],
  [
    "auth/hand-off/route.ts",
    nothing("its views are in identity-brand-doorway.test.ts"),
  ],
  [
    "auth/link/[selector]/route.ts",
    nothing("its views are in identity-brand-doorway.test.ts"),
  ],
  ["auth/monthly-gifts/page.tsx", organization],
  [
    "help/not-found/page.tsx",
    nothing("answers 404 before anything is read, so it names nobody"),
  ],
  ["no-access/page.tsx", organization],
  framed("(public)/(solid)/checkout/page.tsx", "Complete Your Donation"),
  [
    "(public)/(solid)/checkout/loading.tsx",
    loading("(public)/(solid)/checkout/page.tsx"),
  ],
  framedDocument("(public)/(solid)/privacy/page.tsx", "Privacy Policy"),
  framedDocument("(public)/(solid)/terms/page.tsx", "Terms of Service"),
  framedDocument("(public)/(solid)/cookies/page.tsx", "Cookie Policy"),
  framedDocument("(public)/(solid)/help/about/page.tsx", "About"),
  [
    "(public)/(solid)/[[...cmsSlug]]/page.tsx",
    {
      shows: "frame",
      title: "Page not found",
      body: "(public)/(solid)/not-found.tsx",
      namesOperator: false,
    },
  ],
  [
    "(public)/(solid)/[[...cmsSlug]]/loading.tsx",
    loading("(public)/(solid)/[[...cmsSlug]]/page.tsx"),
  ],
  [
    "(public)/(solid)/help/site-not-found/page.tsx",
    nothing("served on public websites alone"),
  ],
]);

const isScreen = /(?:^|\/)(?:page\.tsx|loading\.tsx|route\.ts)$/;

const onDisk = () =>
  ROOTS.flatMap((root) =>
    readdirSync(path.join(APP, root), { recursive: true, encoding: "utf-8" })
      .map((file) => `${root}/${file.replaceAll("\\", "/")}`)
      .filter((file) => isScreen.test(file)),
  ).toSorted();

const named = [...SCREENS].flatMap(([file, screen]) =>
  screen.shows === "organization" ? [file] : [],
);

const leading = [...SCREENS].flatMap(([file, screen]) =>
  screen === leadsOn && file.endsWith("page.tsx") ? [file] : [],
);

const frames = [...SCREENS].flatMap(([file, screen]) =>
  screen.shows === "frame" ? [{ file, ...screen }] : [],
);

const pageModule = z.object({
  metadata: z.custom<Metadata>().optional(),
  generateMetadata: z
    .custom<(props: { params: Promise<object> }) => Promise<Metadata>>()
    .optional(),
  default:
    z.custom<
      (props: {
        searchParams: Promise<Record<string, string>>;
      }) => ReactNode | Promise<ReactNode>
    >(),
});

const titled = z.object({
  title: z.union([
    z.string(),
    z.object({ absolute: z.string() }).transform(({ absolute }) => absolute),
  ]),
});

const portal = portalRequest();

const router = {
  bfcacheId: "address-pages",
  back: vi.fn<() => void>(),
  forward: vi.fn<() => void>(),
  refresh: vi.fn<() => void>(),
  push: vi.fn<() => void>(),
  replace: vi.fn<() => void>(),
  prefetch: vi.fn<() => void>(),
};

beforeEach(() => {
  portal.begin();
  portal.state.role = "out";
  portal.state.entry = false;
  vi.stubEnv("DONOR_ACCOUNT_ZONE", "account.localhost:3000");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await portal.end();
});

async function metadataOf(file: string): Promise<string> {
  const page = pageModule.parse(await import(path.join(APP, file)));

  return await portal.inPortal(async () =>
    JSON.stringify(
      (await page.generateMetadata?.({ params: Promise.resolve({}) })) ??
        page.metadata ??
        {},
    ),
  );
}

async function bodyOf(file: string): Promise<string> {
  const { default: Page } = pageModule.parse(
    await import(path.join(APP, file)),
  );

  const { markup } = await portal.show(async () => (
    <AppRouterContext value={router}>
      {await Page({ searchParams: Promise.resolve({}) })}
    </AppRouterContext>
  ));

  return markup;
}

describe("every identity screen on an organization's donor address", () => {
  it("is in the table, and the table names no screen that is gone", () => {
    expect(onDisk()).toEqual([...SCREENS.keys()].toSorted());
  });

  it("has a page behind each loading screen that shows the name", () => {
    const pages = [...SCREENS.values()].flatMap((screen) =>
      screen.shows === "loading" ? [screen.of] : [],
    );

    expect([...named, ...frames.map(({ file }) => file)]).toEqual(
      expect.arrayContaining(pages),
    );
  });

  it.each(named)(
    "%s has the organization's name in its title and text, and no other",
    async (file) => {
      portal.state.account = {
        host: "bethel.account.localhost:3000",
        name: ORGANIZATION,
      };
      const metadata = await metadataOf(file);
      expect(titled.parse(JSON.parse(metadata)).title).toContain(ORGANIZATION);
      expect(metadata).not.toMatch(CORE_NAMES);

      const body = await bodyOf(file);
      expect(body).toContain(ORGANIZATION);
      expect(body).not.toMatch(CORE_NAMES);
    },
  );

  it.each(leading)(
    "%s leads on without another name in its title",
    async (file) => {
      portal.state.account = {
        host: "bethel.account.localhost:3000",
        name: ORGANIZATION,
      };
      const metadata = await metadataOf(file);
      expect(metadata).toContain(ORGANIZATION);
      expect(metadata).not.toMatch(CORE_NAMES);
    },
  );

  it.each(named)(
    "%s never falls back to another name when the organization's cannot be read",
    async (file) => {
      portal.state.account = {
        host: "bethel.account.localhost:3000",
        name: null,
      };
      await expect(metadataOf(file)).rejects.toThrow("organization");
    },
  );
});

const FRAME = "(public)/layout.tsx";

const frameTitle = z.object({
  title: z.object({ default: z.string(), template: z.string() }),
});

const framedTitle = z.object({
  title: z.union([
    z
      .string()
      .transform((text) => (template: string) => template.replace("%s", text)),
    z.object({ absolute: z.string() }).transform(
      ({ absolute }) =>
        () =>
          absolute,
    ),
  ]),
});

async function framedMetadata(file: string) {
  const layout = await metadataOf(FRAME);
  const page = await metadataOf(file);
  const { template } = frameTitle.parse(JSON.parse(layout)).title;
  const titleIn = framedTitle.parse(JSON.parse(page)).title;

  return { title: titleIn(template), everything: `${layout}${page}` };
}

async function framedPage(body: string) {
  const { default: Page } = pageModule.parse(
    await import(path.join(APP, body)),
  );

  const { markup, digests } = await portal.show(async () => (
    <AppRouterContext value={router}>
      <PublicLayout>
        {await Page({ searchParams: Promise.resolve({}) })}
      </PublicLayout>
    </AppRouterContext>
  ));

  const start = markup.indexOf("<main");
  const end = markup.lastIndexOf("</main>");

  return {
    digests,
    header: markup.slice(0, start),
    text: markup.slice(start, end),
    footer: markup.slice(end),
  };
}

describe("the public frame on an organization's donor address", () => {
  beforeEach(() => {
    portal.state.account = {
      host: "bethel.account.localhost:3000",
      name: ORGANIZATION,
    };
  });

  it.each(frames)(
    "$file has the organization's name in its title, header and footer, and no other",
    async ({ file, title, body }) => {
      const metadata = await framedMetadata(file);
      expect(metadata.title).toBe(`${title} | ${ORGANIZATION}`);
      expect(metadata.everything).not.toMatch(CORE_NAMES);
      expect(metadata.everything).not.toMatch(/og-image|icon\.svg/);

      const page = await framedPage(body);
      expect(page.digests).toEqual([]);
      expect(page.header).toContain(ORGANIZATION);
      expect(page.header).not.toMatch(CORE_NAMES);
      expect(page.footer).toContain(ORGANIZATION);
      expect(page.footer).toContain('href="/privacy"');
      expect(page.footer).toContain('href="/terms"');
      expect(page.footer).not.toMatch(CORE_NAMES);
    },
  );

  it.each(frames.filter(({ namesOperator }) => !namesOperator))(
    "$file names no other organization in its text",
    async ({ body }) => {
      const { text } = await framedPage(body);
      expect(text).not.toMatch(CORE_NAMES);
    },
  );

  it("leads from the header back to the portal, and nowhere else", async () => {
    const { header } = await framedPage("(public)/(solid)/checkout/page.tsx");
    expect(
      [...header.matchAll(/href="([^"]*)"/g)].map(([, href]) => href),
    ).toEqual(["#main-content", "/donor-dashboard"]);
  });

  it("never falls back to another name when the organization's cannot be read", async () => {
    portal.state.account = {
      host: "bethel.account.localhost:3000",
      name: null,
    };
    await expect(metadataOf(FRAME)).rejects.toThrow("organization");
    await expect(
      metadataOf("(public)/(solid)/checkout/page.tsx"),
    ).rejects.toThrow("organization");

    const { digests, header, footer } = await framedPage(
      "(public)/(solid)/not-found.tsx",
    );

    expect(digests.join(" ")).toContain("organization");
    expect(`${header}${footer}`).not.toMatch(CORE_NAMES);
  });
});

describe("the public frame on the shared address", () => {
  it.each(frames)("$file keeps Core's name", async ({ file, body }) => {
    const metadata = await framedMetadata(file);
    expect(metadata.everything).toContain("GiveHope");
    expect(metadata.everything).toContain('"icon":"/icon.svg"');

    const { digests, header, footer } = await framedPage(body);
    expect(digests).toEqual([]);
    expect(header).toContain("GiveHope");
    expect(header).not.toContain("/donor-dashboard");
    expect(footer).toContain("GiveHope");
    expect(footer).toContain("Asymmetric.al");
  });
});

describe("the pages that cannot ask whose address they are on", () => {
  it.each(["help/not-found/page.tsx", "global-not-found.tsx"])(
    "%s names nobody",
    async (file) => {
      const metadata = await metadataOf(file);
      expect(titled.parse(JSON.parse(metadata)).title).toBe("Page not found");
      expect(metadata).not.toMatch(CORE_NAMES);
    },
  );

  it("global-error.tsx names nobody", () => {
    const markup = renderToStaticMarkup(
      <GlobalError error={null} retry={vi.fn<() => void>()} />,
    );

    expect(markup).toContain("<title>This page couldn’t load</title>");
    expect(markup).not.toMatch(CORE_NAMES);
  });
});

describe("the app icon, which is Core's mark", () => {
  it("is named in the metadata of Core's own addresses alone", async () => {
    expect(readdirSync(APP).filter((file) => file.startsWith("icon."))).toEqual(
      [],
    );
    await expect(metadataOf("(auth)/login/page.tsx")).resolves.toContain(
      '"icon":"/icon.svg"',
    );
    portal.state.account = {
      host: "bethel.account.localhost:3000",
      name: ORGANIZATION,
    };
    await expect(metadataOf("(auth)/login/page.tsx")).resolves.not.toContain(
      "icon.svg",
    );
  });
});

describe("the donor portal's frame", () => {
  const frame = () =>
    portal.show(() => (
      <>
        <RequestPortalBrand />
        <DonorPortalFooter />
      </>
    ));

  it("names the organization in the header and the footer, and no other", async () => {
    portal.state.account = {
      host: "bethel.account.localhost:3000",
      name: ORGANIZATION,
    };
    const { markup, digests } = await frame();
    expect(digests).toEqual([]);
    expect(markup).toContain(`${ORGANIZATION} donor portal`);
    expect(markup.split("<footer")[1]).toContain(ORGANIZATION);
    expect(markup).not.toMatch(CORE_NAMES);
  });

  it("keeps Core's name on the shared address", async () => {
    const { markup } = await frame();
    expect(markup).toContain("GiveHope donor portal");
    expect(markup.split("<footer")[1]).toContain("GiveHope");
  });
});
