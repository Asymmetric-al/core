// @vitest-environment jsdom

import { newPublicForm } from "@asym/lib/cms/public-form";
import { pageVideo } from "../../../fixtures/existing-page-text";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  onTestFinished,
  assert,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";
import type { Mock } from "vitest";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { isValidElement } from "react";
import { NextRequest } from "next/server";
import { BasePayload } from "../../../../apps/admin/node_modules/payload/dist/index.js";
import {
  signWebStudioSelection,
  WEB_STUDIO_TENANT_COOKIE,
} from "../../../../packages/auth/web-studio";
import { z } from "zod";

import PreviewPage, * as previewPage from "../../../../apps/admin/app/(payload)/web-studio/preview/[collection]/[id]/page";
import { PreviewDocument } from "../../../../apps/admin/app/(payload)/web-studio/preview/[collection]/[id]/PreviewDocument";
import { LinkedWebsite } from "../../../../apps/admin/app/(auth)/web-studio/organization/linked-website";
import {
  WebStudioDocument,
  WebStudioPageScope,
} from "../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-document";
import { createPageLayoutField } from "../../../../apps/admin/src/cms/collections/page-builders";
import {
  PUBLIC_BLOCK_TYPES,
  renderPublicBlocks,
} from "../../../../packages/ui/components/public/blocks";

const fixture = {
  findByID: vi.fn(),
  findPages: vi.fn<(options?: unknown) => Promise<{ docs: unknown[] }>>(
    async () => ({
      docs: [],
    }),
  ),
  findMenus: vi.fn<(options?: unknown) => Promise<{ docs: unknown[] }>>(
    async () => ({ docs: [] }),
  ),
};

const TA = "00000000-0000-0000-0000-000000000001";
const ROW = "00000000-0000-4000-8000-0000000000a1";
const SECRET = "unit-test-web-studio-preview";

const USER = "00000000-0000-4000-8000-0000000000c1";

const session = {
  access_token: "studio-test-access",
  refresh_token: "studio-test-refresh",
  expires_at: 4_102_444_800,
  user: { id: USER },
};

const state = new NextRequest("https://admin.example.test/web-studio", {
  headers: { host: "admin.example.test" },
});

let expireAfterAdmission = false;
let userReads = 0;
let openFunds: ReadonlySet<string> = new Set();
let fundFailure: { id: string; status: number } | null = null;
let fundReads: string[] = [];

const LIVE_PAGE = "9a111111-1111-4111-8111-111111111111";
const DRAFT_PAGE = "9a444444-4444-4444-8444-444444444444";
const CHILD_PAGE = "9a555555-5555-4555-8555-555555555555";
const LIVE_VERSION = "9b222222-2222-4222-8222-222222222222";
const RELEASE = "9c333333-3333-4333-8333-333333333333";
const SAVED_AT = "2026-12-01T08:00:00.000Z";

let headRead: () => Response = () => Response.json([]);
let standingRead: () => Response = () => Response.json([]);
let menuRead: (request: Request) => Promise<Response>;
let websites = [ROW];

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Preview resolves the editor assignment and Payload headers from one Next request. The unit render has no request cookie store.
vi.mock("next/headers", () => ({
  cookies: async () => state.cookies,
  headers: async () => state.headers,
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Draft preview awaits a live request before reading a document. Vitest calls the page without an App Router connection.
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  connection: async () => undefined,
}));

let hostReads = 0;
let hostsAvailable = true;

async function installSession() {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://studio.example.test");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "test-anon-key");
  vi.stubEnv("PAYLOAD_SECRET", SECRET);
  vi.stubEnv("E2E_AUTH_BYPASS", undefined);
  state.cookies.set(
    "__Host-sb-studio-auth-token",
    `base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}`,
  );
  state.cookies.set(
    WEB_STUDIO_TENANT_COOKIE,
    await signWebStudioSelection({ tenantId: TA, assignmentId: ROW }, SECRET),
  );
  expireAfterAdmission = false;
  userReads = 0;
  openFunds = new Set();
  fundFailure = null;
  fundReads = [];
  hostReads = 0;
  hostsAvailable = true;
  headRead = () => Response.json([]);
  standingRead = () => Response.json([]);
  menuRead = async () => Response.json(null);
  websites = [ROW];
  const unexpected: string[] = [];
  onTestFinished(() => expect(unexpected).toEqual([]));
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      let request: Request;

      try {
        request = new Request(input, init);
      } catch (error) {
        unexpected.push("Malformed request");
        throw error;
      }

      const call = `${request.method} ${request.url}`;

      if (
        request.headers.get("authorization") ===
        `Bearer ${session.access_token}`
      ) {
        if (call === "GET https://studio.example.test/auth/v1/user") {
          userReads += 1;

          if (expireAfterAdmission && userReads > 1) {
            return Response.json(
              { code: "session_not_found", message: "Session expired" },
              { status: 401 },
            );
          }

          return Response.json(session.user);
        }

        if (
          call ===
          "POST https://studio.example.test/rest/v1/rpc/current_user_organizations"
        ) {
          return Response.json([{ tenant_id: TA, name: "Alpha Mission" }]);
        }

        if (
          call ===
          "POST https://studio.example.test/rest/v1/rpc/current_user_assignments"
        ) {
          return Response.json([
            {
              id: ROW,
              user_id: USER,
              tenant_id: TA,
              updated_at: "r",
              role: "staff",
              staff_role: "development",
              is_tenant_admin: false,
            },
          ]);
        }

        const { pathname } = new URL(request.url);

        if (pathname === "/rest/v1/rpc/web_studio_active_sites") {
          await expect(request.json()).resolves.toEqual({ p_tenant_id: TA });

          return Response.json(
            websites.map((id) => ({ id, host: "give.alpha.example" })),
          );
        }

        if (pathname === "/rest/v1/rpc/web_studio_live_site_pages") {
          await expect(request.json()).resolves.toEqual({
            p_tenant_id: TA,
            p_site_id: ROW,
            p_locale: "en",
          });

          return Response.json([
            { doc_id: LIVE_PAGE, path: "/training/teachers" },
          ]);
        }

        if (
          call ===
          "POST https://studio.example.test/rest/v1/rpc/web_studio_menu_preview"
        ) {
          return await menuRead(request);
        }

        if (pathname === "/rest/v1/site_release_heads") {
          return headRead();
        }

        if (pathname === "/rest/v1/site_releases") {
          return Response.json([
            {
              id: RELEASE,
              reach: "listed",
              doc_version_id: LIVE_VERSION,
              doc_updated_at: SAVED_AT,
              published_at: SAVED_AT,
            },
          ]);
        }

        if (pathname === "/rest/v1/rpc/web_studio_release_standing") {
          return standingRead();
        }

        if (
          call ===
          "POST https://studio.example.test/rest/v1/rpc/web_studio_publish_hosts"
        ) {
          hostReads += 1;

          if (!hostsAvailable) {
            return Response.json({ message: "down" }, { status: 500 });
          }

          return Response.json([{ host: "give.alpha.example" }]);
        }

        if (
          call ===
          "POST https://studio.example.test/rest/v1/rpc/web_studio_fund_subject"
        ) {
          const { p_fund_id: fund } = z
            .strictObject({ p_tenant_id: z.literal(TA), p_fund_id: z.string() })
            .parse(await request.json());

          fundReads.push(fund);

          if (fundFailure?.id === fund) {
            return Response.json(
              { message: "failed" },
              { status: fundFailure.status },
            );
          }

          return Response.json(
            openFunds.has(fund)
              ? [
                  {
                    id: fund,
                    public_name: "Fund",
                    is_active: true,
                    public_description: null,
                    missionary_id: null,
                    worker_security_level: null,
                    worker_security_level_source: null,
                  },
                ]
              : [],
          );
        }
      }

      unexpected.push(call);
      throw new Error(`Unexpected request: ${call}`);
    },
  );
}

const principalQuery = z.object({
  collection: z.literal("principal-links"),
  where: z.object({ id: z.object({ equals: z.literal(USER) }) }),
});

function installDraftStore() {
  vi.spyOn(BasePayload.prototype, "init").mockImplementation(
    async ({ config }) => {
      const payload = new BasePayload();
      payload.config = await config;

      const principal = payload.config.collections.find(
        ({ slug }) => slug === payload.config.admin.user,
      );

      assert.isDefined(principal);
      payload.authStrategies = principal.auth.strategies;

      return Object.assign(payload, {
        find: async (options: Parameters<BasePayload["find"]>[0]) => {
          if (options.collection === "pages") {
            return await fixture.findPages(options);
          }

          if (options.collection === "navigation") {
            return await fixture.findMenus(options);
          }

          if (options.collection === "site-presentations") {
            return {
              docs: websites.map((id) => ({ id, createdAt: SAVED_AT })),
            };
          }

          principalQuery.parse(options);

          return { docs: [{ id: USER, email: null }] };
        },
        findByID: fixture.findByID,
        findVersions: async () => ({
          docs: [{ id: LIVE_VERSION, parent: LIVE_PAGE, updatedAt: SAVED_AT }],
        }),
      });
    },
  );
}

function richText(text: string) {
  return {
    root: {
      type: "root",
      children: [{ type: "paragraph", children: [{ type: "text", text }] }],
    },
  };
}

function media(alt: string) {
  return {
    id: `media-${alt}`,
    alt,
    url: `https://media.example/${encodeURIComponent(alt)}.jpg`,
    width: 1200,
    height: 600,
  };
}

/**
 * One filled block for each layout block type, and text that proves the
 * preview rendered it. A block type the editor offers with no entry here
 * fails the coverage test below by name.
 */
const FILLED_BLOCKS = {
  form: {
    block: { blockType: "form", form: null },
    expectText: [
      "This form is missing. Choose another form or remove this section.",
    ],
  },
  hero: {
    block: {
      blockType: "hero",
      headline: "Hero headline",
      subheading: "Hero subheading",
      backgroundImage: media("Hero image"),
    },
    expectText: ["Hero headline", "Hero subheading"],
  },
  "rich-text": {
    block: {
      blockType: "rich-text",
      heading: "Rich text heading",
      body: richText("Rich text body"),
    },
    expectText: ["Rich text heading", "Rich text body"],
  },
  gallery: {
    block: {
      blockType: "gallery",
      images: [{ media: media("School garden") }],
    },
    expectText: [],
  },
  "media-feature": {
    block: {
      blockType: "media-feature",
      title: "Feature title",
      body: "Feature body",
      media: media("Feature image"),
      mediaCaption: "Feature caption",
    },
    expectText: ["Feature title", "Feature body"],
  },
  "call-to-action": {
    block: {
      blockType: "call-to-action",
      headline: "Call headline",
      copy: "Call copy",
      buttonLabel: "Call button",
      buttonHref: "/call",
    },
    expectText: ["Call headline", "Call copy", "Call button"],
  },
  cards: {
    block: {
      blockType: "cards",
      heading: "Our partners",
      introduction: "Find a project",
      items: [
        {
          title: "Together",
          text: "Read our story",
          buttonLabel: "Learn more",
          buttonHref: "/story",
        },
      ],
    },
    expectText: [
      "Our partners",
      "Find a project",
      "Together",
      "Read our story",
      "Learn more",
    ],
  },
  faq: {
    block: {
      blockType: "faq",
      heading: "FAQ heading",
      items: [{ question: "FAQ question", answer: "FAQ answer" }],
    },
    expectText: ["FAQ heading", "FAQ question", "FAQ answer"],
  },
  "impact-stats": {
    block: {
      blockType: "impact-stats",
      heading: "Stats heading",
      items: [{ value: "12", label: "Stat label" }],
    },
    expectText: ["Stats heading", "12", "Stat label"],
  },
  testimonial: {
    block: {
      blockType: "testimonial",
      quote: "Testimonial quote",
      attribution: "Testimonial attribution",
    },
    expectText: ["“Testimonial quote”", "Testimonial attribution"],
  },
};

beforeEach(async () => {
  installDraftStore();
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");
  await installSession();
  fixture.findByID.mockResolvedValue({
    id: DRAFT_PAGE,
    tenant: TA,
    title: "About our work",
    _status: "draft",
    layout: [
      {
        blockType: "hero",
        headline: "Our work",
        primaryCtaLabel: "Give now",
        primaryCtaHref: "/give",
      },
      {
        blockType: "call-to-action",
        headline: "Learn more",
        buttonLabel: "Read more",
        buttonHref: "https://example.org/about",
      },
    ],
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  state.cookies.clear();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function readPreview(collection: "pages" | "navigation", id: string) {
  const page: unknown = await PreviewPage({
    params: Promise.resolve({ collection, id }),
  });

  if (
    !isValidElement<Parameters<typeof WebStudioPageScope>[0]>(page) ||
    page.type !== WebStudioPageScope
  ) {
    throw new TypeError("Expected the Web Studio page scope");
  }

  return page;
}

async function renderPreview(
  observe?: Mock<typeof renderPublicBlocks>,
  id = DRAFT_PAGE,
) {
  const page = await readPreview("pages", id);

  if (!observe) {
    return render(page);
  }

  const document = page.props.children;

  if (
    !isValidElement<Parameters<typeof PreviewDocument>[0]>(document) ||
    document.type !== PreviewDocument
  ) {
    throw new TypeError("Expected the draft document");
  }

  expect(document.props.renderBlocks).toBe(renderPublicBlocks);
  observe.mockImplementation(document.props.renderBlocks);

  return render(
    <WebStudioPageScope scope={page.props.scope}>
      <PreviewDocument {...document.props} renderBlocks={observe} />
    </WebStudioPageScope>,
  );
}

const previewMenu = () =>
  PreviewPage({
    params: Promise.resolve({ collection: "navigation", id: RELEASE }),
  });

const savedMenu = {
  id: RELEASE,
  site: ROW,
  tenant: TA,
  purpose: "footer",
  label: "Further reading",
  items: [
    {
      kind: "group",
      label: "Our work",
      links: [{ kind: "link", label: "Teach with us", page: LIVE_PAGE }],
    },
  ],
};

test.each([
  ["pages", DRAFT_PAGE],
  ["navigation", RELEASE],
] as const)(
  "names the organization and the website above a private preview of %s",
  async (collection, id) => {
    if (collection === "navigation") {
      fixture.findByID.mockResolvedValue(savedMenu);
    }

    const preview = await readPreview(collection, id);

    render(
      <PathnameContext value={`/web-studio/preview/${collection}/${id}`}>
        <WebStudioDocument
          scope={preview.props.scope}
          organization={{
            name: "Alpha Mission",
            canSwitch: false,
            testSystem: true,
            website: { id: ROW, label: "give.alpha.example", canSwitch: true },
            missionControlHref: `/${TA}`,
          }}
        >
          {preview}
        </WebStudioDocument>
      </PathnameContext>,
    );

    const header = screen
      .getByRole("heading", { level: 1 })
      .closest<HTMLElement>("header");

    assert(header);
    const place = within(header);
    expect(place.getByText("Alpha Mission")).toBeTruthy();
    expect(place.getByText("give.alpha.example")).toBeTruthy();
    expect(place.getByText("English")).toBeTruthy();
    expect(place.getByText("Test system")).toBeTruthy();
  },
);

describe("Web Studio private menu preview", () => {
  it("gives the main menu the full preview width outside the editor instructions", async () => {
    fixture.findByID.mockResolvedValue({ ...savedMenu, purpose: "primary" });
    menuRead = async () =>
      Response.json({
        name: "Alpha Mission",
        host: "give.alpha.example",
        menu: {
          purpose: "primary",
          items: [{ label: "Our work", href: "/schools" }],
        },
      });

    render(await previewMenu());
    const bar = screen.getByRole("navigation", { name: "Main navigation" });
    expect(bar.closest("header")?.parentElement).toBe(screen.getByRole("main"));
    expect(bar.querySelector("ul")?.classList.contains("p-0")).toBe(true);
  });

  it("shows the screened footer from the editor’s website, including a page moved since the draft was read", async () => {
    fixture.findByID.mockResolvedValue(savedMenu);

    const projected = {
      label: "Teach with us",
      href: "/schools/teachers",
    };

    const requests: unknown[] = [];
    menuRead = async (request) => {
      requests.push(await request.json());

      return Response.json({
        name: "Alpha Mission",
        host: "give.alpha.example",
        menu: {
          purpose: "footer",
          items: [{ label: "Our work", items: [projected] }],
        },
      });
    };

    render(await previewMenu());
    expect(requests).toEqual([
      {
        p_tenant_id: TA,
        p_site_id: ROW,
        p_body: {
          schemaVersion: 2,
          purpose: "footer",
          label: "Further reading",
          items: [
            {
              label: "Our work",
              items: [
                {
                  label: "Teach with us",
                  href: "/training/teachers",
                  pageId: LIVE_PAGE,
                  openInNewTab: false,
                },
              ],
            },
          ],
        },
      },
    ]);
    expect(hostReads).toBe(1);
    expect(
      screen.getByRole("heading", { name: "Footer menu preview" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: projected.label,
        description: projected.href,
      }),
    ).toBeTruthy();
    expect(screen.queryByText("/training/teachers")).toBeNull();
    expect(
      screen.getByText("Our work › Teach with us").nextElementSibling
        ?.textContent,
    ).toBe(projected.href);
    expect(screen.getAllByRole("link")).toHaveLength(1);
  });

  it("distinguishes a confirmed empty menu from a later failed check without showing draft links", async () => {
    fixture.findByID.mockResolvedValue(savedMenu);
    menuRead = async () =>
      Response.json({
        name: "Alpha Mission",
        host: "give.alpha.example",
        menu: { purpose: "footer", items: [] },
      });

    const { rerender } = render(await previewMenu());
    expect(screen.getByText(/won’t see any links/)).toBeTruthy();
    expect(screen.getByRole("note").textContent).toMatch(/left out\.$/);
    expect(screen.queryByText("Teach with us")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    menuRead = async () => Response.json(null);
    rerender(await previewMenu());
    expect(screen.getByRole("alert").textContent).toMatch(/couldn’t check/i);
    expect(screen.getByRole("note").textContent).toMatch(
      /^Private preview.*not public.*last saved menu\.$/,
    );
    expect(screen.queryByText(/won’t see any links/)).toBeNull();
    expect(screen.queryByText("Teach with us")).toBeNull();
  });

  it("reads a saved menu without populating page drafts and withholds it on a tenant mismatch", async () => {
    fixture.findByID.mockResolvedValue({ ...savedMenu, tenant: USER });
    await expect(previewMenu()).rejects.toMatchObject({
      digest: "NEXT_HTTP_ERROR_FALLBACK;404",
    });
    expect(fixture.findByID.mock.calls[0]?.[0]).toMatchObject({
      collection: "navigation",
      id: RELEASE,
      overrideAccess: false,
      depth: 0,
      user: { id: USER, tenantId: TA, assignmentId: ROW },
    });
    expect(hostReads).toBe(0);
  });

  it("never previews a menu of a website that is not selected", async () => {
    fixture.findByID.mockResolvedValue({ ...savedMenu, site: LIVE_PAGE });
    await expect(previewMenu()).rejects.toMatchObject({
      digest: "NEXT_HTTP_ERROR_FALLBACK;404",
    });
    expect(hostReads).toBe(0);
  });

  it("offers to switch the website for a menu of the other website, and shows nothing of the menu", async () => {
    websites = [ROW, LIVE_PAGE];
    state.cookies.set(
      WEB_STUDIO_TENANT_COOKIE,
      await signWebStudioSelection(
        { tenantId: TA, assignmentId: ROW, siteId: ROW },
        SECRET,
      ),
    );
    menuRead = vi.fn(async () => Response.json(null));
    fixture.findByID.mockResolvedValue(null);
    fixture.findMenus.mockResolvedValue({
      docs: [{ id: RELEASE, site: LIVE_PAGE, tenant: TA }],
    });

    await expect(previewMenu()).resolves.toMatchObject({
      props: {
        children: {
          type: LinkedWebsite,
          props: {
            tenantId: TA,
            assignmentId: ROW,
            website: { id: LIVE_PAGE },
            documentId: RELEASE,
            collection: "navigation",
            preview: true,
          },
        },
      },
    });
    expect(menuRead).not.toHaveBeenCalled();
    expect(hostReads).toBe(0);
  });

  it("does not label an unconfirmed preview as a menu with no visible links", async () => {
    hostsAvailable = false;
    fixture.findByID.mockResolvedValue(savedMenu);
    render(await previewMenu());
    expect(screen.getByRole("alert").textContent).toMatch(/couldn’t check/i);
    expect(screen.queryByText("Teach with us")).toBeNull();
    expect(
      screen.getByRole("link", { name: "Back to editor" }).getAttribute("href"),
    ).toBe(`/web-studio/collections/navigation/${RELEASE}`);
  });

  it("shows the other links when a managed page is no longer live", async () => {
    fixture.findByID.mockResolvedValue({
      ...savedMenu,
      items: [
        { kind: "link", label: "Gone", page: USER },
        { id: "deleted", kind: "link", label: "Deleted", page: null },
        ...savedMenu.items,
      ],
    });
    menuRead = async (request) => {
      const { p_body: menu } = z
        .object({ p_body: z.json() })
        .parse(await request.json());

      return Response.json({
        name: "Alpha Mission",
        host: "give.alpha.example",
        menu,
      });
    };

    render(await previewMenu());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("note").textContent).toMatch(
      /pages visitors can’t see are left out.*below/,
    );
    expect(screen.getByText("Our work › Teach with us")).toBeTruthy();
    expect(screen.queryByText("Gone")).toBeNull();
  });

  it("prompts the editor to check a draft with an unfinished link", async () => {
    fixture.findByID.mockResolvedValue({
      ...savedMenu,
      items: [...savedMenu.items, { kind: "link", label: "Unfinished" }],
    });
    render(await previewMenu());
    expect(screen.getByRole("alert").textContent).toMatch(/check the links/i);
    expect(screen.queryByText("Unfinished")).toBeNull();
  });
});

describe("Web Studio private preview page", () => {
  it("previews only a valid form belonging to this website and organization", async () => {
    const own = {
      id: USER,
      site: ROW,
      tenant: TA,
      locale: "en",
      title: "Welcome",
      definition: newPublicForm("general_inquiry"),
    };

    fixture.findByID.mockResolvedValue({
      id: DRAFT_PAGE,
      title: "Contact",
      site: { id: ROW },
      tenant: TA,
      _status: "draft",
      layout: [
        own,
        { ...own, site: LIVE_PAGE, title: "Private website" },
        { ...own, tenant: USER, title: "Private tenant" },
        {
          ...own,
          definition: { ...own.definition, version: 0 },
          title: "Old form",
        },
      ].map((form) => ({ blockType: "form", form })),
    });

    await renderPreview();
    expect(screen.getAllByRole("form")).toHaveLength(1);
    expect(screen.getByRole("form", { name: "Welcome" })).toBeTruthy();
    expect(screen.getAllByText(/This form is missing/)).toHaveLength(3);
    expect(
      screen.queryByText(/Private website|Private tenant|Old form/),
    ).toBeNull();
  });

  it("sets a draft preview title and explains saved private content", async () => {
    await renderPreview();
    expect(previewPage).toHaveProperty("metadata.title", "Draft preview");
    expect(screen.getByText("Private preview")).toBeTruthy();
    expect(previewPage).toHaveProperty("metadata.robots", {
      index: false,
      follow: false,
    });
    expect(screen.getByRole("note").textContent).toContain("not public");
    expect(screen.getByRole("note").textContent).toContain(
      "what anyone will see",
    );
    expect(screen.getByRole("note").textContent).toContain(
      "latest saved version",
    );
    expect(screen.getByRole("note").textContent).toContain("Unsaved changes");
    expect(fixture.findByID).toHaveBeenCalledWith(
      expect.objectContaining({
        draft: true,
        overrideAccess: false,
        collection: "pages",
        id: DRAFT_PAGE,
        user: {
          id: USER,
          email: null,
          createdAt: "",
          updatedAt: "",
          collection: "principal-links",
          _strategy: "principal-links-supabase-session",
          tenantId: TA,
          assignmentId: ROW,
          staffRole: "development",
          isTenantAdmin: false,
          canPublish: true,
          siteId: ROW,
        },
      }),
    );
    expect(fixture.findByID.mock.calls).toMatchObject([
      [
        {
          req: {
            payloadAPI: "local",
            user: { id: USER, tenantId: TA, assignmentId: ROW },
          },
        },
      ],
    ]);
  });

  it("keeps preview CTAs inert, keyboard focusable, and visibly describes destinations", async () => {
    await renderPreview();
    const give = screen.getByRole("button", { name: "Give now" });
    const more = screen.getByRole("button", { name: "Read more" });
    expect(give.getAttribute("aria-disabled")).toBe("true");
    expect(more.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText("Links to /give")).toBeTruthy();
    expect(screen.getByText("Links to https://example.org/about")).toBeTruthy();
    expect(hostReads).toBe(0);
    expect(fundReads).toEqual([]);
    expect(screen.queryByRole("link", { name: "Give now" })).toBeNull();
    expect(give.tabIndex).toBe(0);
    expect(more.tabIndex).toBe(0);
    give.focus();
    expect(document.activeElement).toBe(give);
    fireEvent.keyDown(give, { key: "Enter" });
    fireEvent.click(give);
    expect(document.activeElement).toBe(give);
    more.focus();
    expect(document.activeElement).toBe(more);
  });

  describe("FR-80: the preview shows the buttons visitors will get", () => {
    const FUND = "77777777-7777-4777-8777-777777777777";
    const OTHER_FUND = "78888888-8888-4888-8888-888888888888";
    const note = /couldn’t check whether the funds/;

    const draft = (...actions: [label: string, href: string][]) => ({
      id: DRAFT_PAGE,
      tenant: TA,
      title: "School",
      family: "project",
      fundId: FUND,
      layout: actions.map(([buttonLabel, buttonHref]) => ({
        blockType: "call-to-action",
        headline: `About ${buttonLabel}`,
        buttonLabel,
        buttonHref,
      })),
    });

    const show = async (...actions: [label: string, href: string][]) => {
      fixture.findByID.mockResolvedValue(draft(...actions));
      await renderPreview();
    };

    it("shows an open fund's button with its checkout", async () => {
      openFunds = new Set([FUND]);
      await show(["Give", "/give"], ["Donate", "/give"]);

      expect(screen.getByRole("button", { name: "Give" })).toBeTruthy();
      expect(
        screen.getByText(`Links to /checkout?fund_id=${FUND}`),
      ).toBeTruthy();
      expect(screen.getByText("Links to /give")).toBeTruthy();
      expect(screen.queryByText(note)).toBeNull();
      expect(hostReads).toBe(0);
      expect(fundReads).toEqual([FUND]);
    });

    it("checks a single relative fund link with just the fund RPC", async () => {
      await show(["Give", "/give"]);

      expect(hostReads).toBe(0);
      expect(fundReads).toEqual([FUND]);
      expect(screen.queryByRole("button", { name: "Give" })).toBeNull();
      expect(screen.queryByText(note)).toBeNull();
    });

    it("checks only owned funds when every link is absolute", async () => {
      await show(
        ["Closed", `https://give.alpha.example/checkout?fund_id=${FUND}`],
        ["Partner", `https://partner.example/checkout?fund_id=${OTHER_FUND}`],
      );

      expect(hostReads).toBe(1);
      expect(fundReads).toEqual([FUND]);
      expect(screen.queryByRole("button", { name: "Closed" })).toBeNull();
      expect(screen.getByRole("button", { name: "Partner" })).toBeTruthy();
      expect(screen.queryByText(note)).toBeNull();
    });

    it("removes only the closed card link and keeps the neighboring card", async () => {
      openFunds = new Set([OTHER_FUND]);
      fixture.findByID.mockResolvedValue({
        ...draft(),
        layout: [
          {
            blockType: "cards",
            items: [
              {
                title: "Closed",
                text: "A",
                buttonLabel: "Give",
                buttonHref: "/give",
              },
              {
                title: "Open",
                text: "B",
                buttonLabel: "Help",
                buttonHref: `/checkout?fund_id=${OTHER_FUND}`,
              },
            ],
          },
        ],
      });
      await renderPreview();
      expect(screen.getByText("Closed")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Give" })).toBeNull();
      expect(screen.getByRole("button", { name: "Help" })).toBeTruthy();
      expect([...fundReads].sort()).toEqual([FUND, OTHER_FUND].sort());
    });

    it("hides every button to a closed fund, however it is written, and keeps the block and the other buttons", async () => {
      openFunds = new Set([OTHER_FUND]);
      await show(
        ["Give", "/give"],
        ["Closed", `https://give.alpha.example/checkout?fund_id=${FUND}`],
        ["Partner", `https://partner.example/checkout?fund_id=${FUND}`],
        ["Other", `/checkout?fund_id=${OTHER_FUND.toUpperCase()}`],
        ["Read", "/about"],
      );

      expect(
        ["Give", "Closed", "Partner", "Other", "Read"].filter((name) =>
          screen.queryByRole("button", { name }),
        ),
      ).toEqual(["Partner", "Other", "Read"]);
      expect(screen.getByText("About Give")).toBeTruthy();
      expect(screen.getByText("About Closed")).toBeTruthy();
      expect(screen.queryByText(note)).toBeNull();
      expect(hostReads).toBe(1);
      expect([...fundReads].sort()).toEqual([FUND, OTHER_FUND].sort());
    });

    it("still hides a closed relative fund during a host outage when the absolute link has no fund", async () => {
      hostsAvailable = false;
      await show(["Give", "/give"], ["Read", "https://partner.example/about"]);

      expect(hostReads).toBe(0);
      expect(fundReads).toEqual([FUND]);
      expect(screen.queryByRole("button", { name: "Give" })).toBeNull();
      expect(screen.getByRole("button", { name: "Read" })).toBeTruthy();
      expect(screen.queryByText(note)).toBeNull();
    });

    it("checks each relative fund once and leaves absolute buttons alone when hosts are unavailable", async () => {
      hostsAvailable = false;
      openFunds = new Set([OTHER_FUND]);
      await show(
        ["Give", "/give"],
        ["Again", `/checkout?fund_id=${FUND}`],
        ["Open", `/checkout?fund_id=${OTHER_FUND}`],
        ["Absolute", `https://give.alpha.example/checkout?fund_id=${FUND}`],
        ["Shared", `https://donor.asymmetric.al/checkout?fund_id=${FUND}`],
        ["Partner", `https://partner.example/checkout?fund_id=${ROW}`],
      );

      expect(hostReads).toBe(1);
      expect([...fundReads].sort()).toEqual([FUND, OTHER_FUND].sort());
      expect(screen.queryByRole("button", { name: "Give" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Again" })).toBeNull();
      expect(screen.getByText("About Give")).toBeTruthy();
      expect(screen.getByText("About Again")).toBeTruthy();

      for (const name of ["Open", "Absolute", "Shared", "Partner"]) {
        expect(screen.getByRole("button", { name })).toBeTruthy();
      }

      expect(screen.getByText(note)).toBeTruthy();
    });

    it("keeps absolute buttons and warns without querying funds when hosts are unavailable", async () => {
      hostsAvailable = false;
      await show([
        "Other",
        `https://give.alpha.example/checkout?fund_id=${OTHER_FUND}`,
      ]);

      expect(hostReads).toBe(1);
      expect(fundReads).toEqual([]);
      expect(screen.getByRole("button", { name: "Other" })).toBeTruthy();
      expect(screen.getByText(note)).toBeTruthy();
    });

    it("never treats an absolute link with an invalid host as a relative fund", async () => {
      await show(
        ["Give", "/give"],
        ["Invalid", `https://./checkout?fund_id=${FUND}`],
        ["Long", `https://${"a".repeat(301)}/checkout?fund_id=${OTHER_FUND}`],
      );

      expect(fundReads).toEqual([FUND]);
      expect(screen.queryByRole("button", { name: "Give" })).toBeNull();
      expect(screen.getByRole("button", { name: "Invalid" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Long" })).toBeTruthy();
    });

    it("keeps the layout and warns if the editor session is missing after the draft read", async () => {
      fixture.findByID.mockImplementationOnce(
        ({ req }: { req: { headers: Headers } }) => {
          req.headers.delete("cookie");

          return draft(
            ["Give", "/give"],
            [
              "Other",
              `https://give.alpha.example/checkout?fund_id=${OTHER_FUND}`,
            ],
          );
        },
      );
      await renderPreview();

      expect(hostReads).toBe(0);
      expect(fundReads).toEqual([]);
      expect(screen.getByRole("button", { name: "Give" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Other" })).toBeTruthy();
      expect(screen.getByText(note)).toBeTruthy();
    });

    it.each([403, 500])(
      "keeps the entire layout when a relative fund check returns %i during a host outage",
      async (status) => {
        hostsAvailable = false;
        fundFailure = { id: OTHER_FUND, status };
        await show(
          ["Give", "/give"],
          ["Second", `/checkout?fund_id=${OTHER_FUND}`],
          ["Absolute", `https://give.alpha.example/checkout?fund_id=${FUND}`],
        );

        expect(hostReads).toBe(1);
        expect([...fundReads].sort()).toEqual([FUND, OTHER_FUND].sort());

        for (const name of ["Give", "Second", "Absolute"]) {
          expect(screen.getByRole("button", { name })).toBeTruthy();
          expect(screen.getByText(`About ${name}`)).toBeTruthy();
        }

        expect(screen.getByText(note)).toBeTruthy();
      },
    );

    it("keeps the button and says so when the fund could not be checked", async () => {
      fundFailure = { id: FUND, status: 500 };
      await show(["Give", "/give"]);

      expect(hostReads).toBe(0);
      expect(fundReads).toEqual([FUND]);
      expect(screen.getByRole("button", { name: "Give" })).toBeTruthy();
      expect(screen.getByText(note)).toBeTruthy();
    });
  });

  describe("AL-2671: the header says what visitors get, never what Payload's _status says", () => {
    const LIVE_HEAD = {
      doc_id: LIVE_PAGE,
      status: "live",
      release_id: RELEASE,
      withdrawal_cause: null,
    };

    const standing =
      (
        answer: Partial<
          Record<"served" | "fund_unavailable" | "giving_list_empty", boolean>
        >,
      ) =>
      () =>
        Response.json([
          {
            release_id: RELEASE,
            served: true,
            fund_unavailable: false,
            giving_list_empty: false,
            subject_giving_off: false,
            ...answer,
          },
        ]);

    const down = () => Response.json({ message: "down" }, { status: 500 });

    it.each<
      [
        label: string,
        payloadStatus: string,
        head: () => Response,
        standing: () => Response,
      ]
    >([
      ["Editors only", "published", () => Response.json([]), standing({})],
      ["Public", "draft", () => Response.json([LIVE_HEAD]), standing({})],
      [
        "Public · Giving is off",
        "published",
        () => Response.json([LIVE_HEAD]),
        standing({ fund_unavailable: true }),
      ],
      [
        "Not showing to visitors",
        "published",
        () => Response.json([LIVE_HEAD]),
        standing({ served: false }),
      ],
      [
        "Couldn’t check if visitors see it",
        "published",
        () => Response.json([LIVE_HEAD]),
        down,
      ],
      ["Couldn’t check", "published", down, standing({})],
    ])("shows %s", async (label, payloadStatus, head, answer) => {
      fixture.findByID.mockResolvedValue({
        id: LIVE_PAGE,
        tenant: TA,
        title: "About",
        _status: payloadStatus,
      });
      headRead = head;
      standingRead = answer;
      await renderPreview(undefined, LIVE_PAGE);
      expect(screen.getByText(label, { exact: true })).toBeTruthy();
      expect(screen.queryByText("Published", { exact: true })).toBeNull();
      expect(screen.queryByText("Draft", { exact: true })).toBeNull();
    });
  });

  it("renders every layout block type the editor offers, from the shared registry (D-18: WP6 part 2b media records carry no file, so no image or image caption shows)", async () => {
    const field = createPageLayoutField();

    if (field.type !== "blocks") {
      assert.fail("Expected a blocks field");
    }

    const editorBlockTypes = z
      .array(z.object({ slug: z.string() }))
      .parse(field.blocks)
      .map((block) => block.slug);

    const fixtures = new Map(Object.entries(FILLED_BLOCKS));

    const missingFixtures = editorBlockTypes.filter(
      (type) => !fixtures.has(type),
    );

    expect(missingFixtures).toEqual([]);

    const examples = editorBlockTypes.map((type) => {
      const example = fixtures.get(type);
      assert.isDefined(example, type);

      return { type, ...example };
    });
    // Every editor block type has a registry entry, and the registry declares
    // nothing the editor cannot author.

    expect([...PUBLIC_BLOCK_TYPES, "form"].sort()).toEqual(
      [...editorBlockTypes].sort(),
    );

    fixture.findByID.mockResolvedValue({
      id: DRAFT_PAGE,
      tenant: TA,
      title: "Every block",
      _status: "draft",
      layout: examples.map(({ block }) => block),
    });
    await renderPreview();

    for (const { type, expectText } of examples) {
      for (const text of expectText) {
        expect(screen.getByText(text), `${type}: ${text}`).toBeTruthy();
      }
    }

    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.queryByText("Feature caption")).toBeNull();
    expect(screen.queryByText(/no previewable rich-text or layout/)).toBeNull();
  });

  it("declares no block type of its own: the registry is the only list", async () => {
    const layout = [
      ...Object.values(FILLED_BLOCKS).map(({ block }) => block),
      { blockType: "carousel", headline: "Unknown type" },
    ];

    fixture.findByID.mockResolvedValue({
      id: DRAFT_PAGE,
      tenant: TA,
      title: "Every block",
      _status: "draft",
      layout,
    });
    const registry = vi.fn<typeof renderPublicBlocks>();

    // The page hands the registry every stored block, in order, unknown
    // types included: it filters and dispatches nothing itself.
    await renderPreview(registry);
    expect(registry).toHaveBeenCalledOnce();
    expect(screen.getByText(/cannot show.*carousel/i)).toBeTruthy();
    expect(screen.queryByText("Unknown type")).toBeNull();

    const handed = z
      .array(z.object({ blockType: z.string() }))
      .parse(registry.mock.calls[0]?.[0]);

    expect(handed.map((block) => block.blockType)).toEqual(
      layout.map((block) => block.blockType),
    );
    cleanup();

    // With a registry that renders nothing, the page shows no block at all:
    // no block type has a second renderer in the page.
    registry.mockReturnValueOnce([]);
    await renderPreview(registry);

    expect(registry).toHaveBeenCalledTimes(2);
    expect(registry.mock.calls[1]?.[0]).toEqual(registry.mock.calls[0]?.[0]);

    for (const { expectText } of Object.values(FILLED_BLOCKS)) {
      for (const text of expectText) {
        expect(screen.queryByText(text), text).toBeNull();
      }
    }

    expect(
      screen.getByText(
        "This draft has no previewable rich-text or layout content yet.",
      ),
    ).toBeTruthy();
  });

  const video = pageVideo("A library visit");

  it("does not warn about an empty Body text editor under a section", async () => {
    fixture.findByID.mockResolvedValue({
      id: DRAFT_PAGE,
      tenant: TA,
      title: "Library",
      legacyContentFallback: true,
      content: {
        root: {
          type: "root",
          children: [
            { type: "paragraph", children: [{ type: "text", text: "" }] },
          ],
        },
      },
      layout: [{ blockType: "hero", headline: "Our reading group" }],
    });
    await renderPreview();
    expect(screen.getByText("Our reading group")).toBeTruthy();
    expect(screen.queryByText(/Body text/i)).toBeNull();
  });

  it.each([true, false])(
    "explains why sections replace Body text with fallback=%s",
    async (legacyContentFallback) => {
      fixture.findByID.mockResolvedValue({
        id: DRAFT_PAGE,
        tenant: TA,
        title: "Library",
        legacyContentFallback,
        content: { root: { type: "root", children: [video] } },
        layout: [
          {
            blockType: "rich-text",
            body: {
              root: {
                type: "root",
                children: [pageVideo("In a section", "vimeo")],
              },
            },
          },
        ],
      });
      await renderPreview();
      expect(screen.getByText("In a section")).toBeTruthy();
      expect(screen.queryByText("A library visit")).toBeNull();
      expect(
        screen.getByText(/copy.*Body text.*Rich Text section/i),
      ).toBeTruthy();
      expect(
        screen.getAllByRole("button", { name: /Play video/ }),
      ).toHaveLength(1);
    },
  );

  it("explains how to include Body text when the setting is off and there are no sections", async () => {
    fixture.findByID.mockResolvedValue({
      id: DRAFT_PAGE,
      tenant: TA,
      title: "Library",
      legacyContentFallback: false,
      content: { root: { type: "root", children: [video] } },
      layout: [],
    });
    await renderPreview();
    expect(
      screen.getByText(/Use body text when there are no sections/),
    ).toBeTruthy();
    expect(screen.queryByText("A library visit")).toBeNull();
    expect(screen.queryByText(/no previewable/)).toBeNull();
  });

  describe.each(["body", "section"])("video in the %s", (placement) => {
    async function show(...children: object[]) {
      const content = { root: { type: "root", version: 1, children } };

      fixture.findByID.mockResolvedValue({
        id: DRAFT_PAGE,
        tenant: TA,
        title: "Library",
        _status: "draft",
        ...(placement === "body"
          ? { content, legacyContentFallback: true }
          : { layout: [{ blockType: "rich-text", body: content }] }),
      });

      await renderPreview();
    }

    it("describes the video without enabling the player or a provider link", async () => {
      await show(video);
      expect(screen.getByText("A library visit")).toBeTruthy();
      expect(
        screen.getByText(
          "Plays from YouTube: https://www.youtube.com/watch?v=Qx9_rBdf-H0",
        ),
      ).toBeTruthy();
      const play = screen.getByRole("button", { name: /Play video/ });
      expect(play.getAttribute("aria-disabled")).toBe("true");
      play.focus();
      expect(document.activeElement).toBe(play);
      fireEvent.click(play);
      expect(
        document.querySelector("article iframe, article a[href*=youtube]"),
      ).toBeNull();
    });

    it("shows the repair in place of text with a broken video", async () => {
      await show({ ...video, start: -1 });
      expect(screen.getByText(/Add the video again/)).toBeTruthy();
      expect(screen.queryByRole("button", { name: /Play video/ })).toBeNull();
    });

    it("explains where to put a second video", async () => {
      await show(video, video);
      expect(
        screen.getByText(
          "Use one video here. For more videos, put one in each Rich Text section and copy any Body text into those sections before publishing.",
        ),
      ).toBeTruthy();
      expect(screen.queryByText("A library visit")).toBeNull();
    });
  });

  it("distinguishes an unsupported section from an empty draft", async () => {
    fixture.findByID.mockResolvedValue({
      id: DRAFT_PAGE,
      tenant: TA,
      title: "Empty",
      _status: "draft",
      layout: [{ blockType: "carousel", headline: "Unknown" }],
    });
    await renderPreview();
    expect(screen.queryByText("Unknown")).toBeNull();
    expect(screen.getByText(/cannot show.*carousel/i)).toBeTruthy();
    cleanup();
    fixture.findByID.mockResolvedValue({
      id: DRAFT_PAGE,
      tenant: TA,
      title: "Empty",
      _status: "draft",
      layout: [],
    });
    await renderPreview();
    expect(
      screen.getByText(
        "This draft has no previewable rich-text or layout content yet.",
      ),
    ).toBeTruthy();
  });

  it("redirects signed-out visitors before reading content", async () => {
    expireAfterAdmission = true;
    await expect(renderPreview()).rejects.toMatchObject({
      digest: `NEXT_REDIRECT;replace;/login?next=%2Fweb-studio%2Fpreview%2Fpages%2F${DRAFT_PAGE};307;`,
    });
    expect(userReads).toBe(2);
    expect(fixture.findByID).not.toHaveBeenCalled();
  });

  it.each([
    null,
    { id: DRAFT_PAGE, tenant: USER, title: "Other organization" },
  ])(
    "answers a missing or withheld record %j with the segment's not-found view, rendering nothing of it",
    async (record) => {
      fixture.findByID.mockResolvedValue(record);

      await expect(renderPreview()).rejects.toMatchObject({
        digest: "NEXT_HTTP_ERROR_FALLBACK;404",
      });
      expect(fixture.findByID).toHaveBeenCalledWith(
        expect.objectContaining({ id: DRAFT_PAGE, overrideAccess: false }),
      );
      expect(screen.queryByText("Private preview")).toBeNull();
    },
  );

  it("still renders the draft preview when the optional ancestor trail lookup fails", async () => {
    fixture.findByID.mockResolvedValue({
      id: CHILD_PAGE,
      tenant: TA,
      title: "Team",
      slug: "team",
      site: ROW,
      parentPage: LIVE_PAGE,
      _status: "draft",
      layout: [
        {
          blockType: "hero",
          headline: "Team headline",
        },
      ],
    });
    fixture.findPages.mockRejectedValueOnce(new Error("trail query down"));

    await renderPreview(undefined, CHILD_PAGE);
    expect(screen.getByText("Private preview")).toBeTruthy();
    expect(screen.getByText("Team headline")).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Breadcrumb" })).toBeNull();
  });
});
