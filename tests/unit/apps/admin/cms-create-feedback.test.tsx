// @vitest-environment jsdom

import { StudioStarterFamilies } from "../../../../apps/admin/src/cms-ui/web-studio/flows/studio-templates";
import { PAGE_FAMILIES } from "../../../../apps/admin/src/cms/page-family";

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  assert,
  afterEach,
  beforeEach,
  onTestFinished,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  PathnameContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { RouterAdapterContext } from "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js";
import Link from "next/link";
import { z } from "zod";

import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import {
  NO_SITE_NOTE,
  StandardPageFromTemplateView,
} from "../../../../apps/admin/src/cms-ui/web-studio/flows/StandardPageFromTemplateView";

import type { JsonBodyObject } from "../../../../apps/admin/lib/value-guards";

const SITE = "6a1f3c2e-0d4b-4c8a-9e7f-1b2c3d4e5f60";
const OTHER_SITE = "7b2e4d3f-1e5c-4d9b-8f80-2c3d4e5f6071";

const fixture = vi.hoisted(() => ({
  push: vi.fn(),
  search: "template=standard",
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The create flow needs Payload route configuration and rail preferences without loading a live admin user or recent documents.
vi.mock(
  "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js")
    >()),
    useAuth: () => ({ user: null }),
    usePreferences: () => ({
      getPreference: async () => undefined,
      setPreference: vi.fn(),
    }),
    useServerFunctions: () => ({}),
    useConfig: () => ({
      config: {
        admin: { routes: { account: "/account" } },
        routes: { api: "/api/cms", admin: "/web-studio" },
        serverURL: "",
      },
    }),
  }),
);

const router = {
  back: vi.fn(),
  forward: vi.fn(),
  refresh: vi.fn(),
  push: fixture.push,
  replace: vi.fn(),
  prefetch: vi.fn(),
  bfcacheId: "admin-test",
};

const unexpected: string[] = [];

function stubCreateFetch(
  answer: (url: string, init?: RequestInit) => Promise<Response>,
) {
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";

    if (
      (method === "GET" &&
        [
          "/api/cms/web-studio/sites",
          "/api/admin/missionaries?limit=200&offset=0",
          "/api/admin/funds?limit=200&offset=0",
        ].includes(url)) ||
      (method === "POST" && url === "/api/cms/web-studio/create-from-template")
    ) {
      return answer(url, init);
    }

    unexpected.push(`${method} ${url}`);
    throw new Error(`Unexpected request: ${method} ${url}`);
  });
}

beforeEach(() => {
  onTestFinished(() => {
    if (unexpected.length > 0) {
      throw new Error(
        `Unexpected network requests: ${unexpected.splice(0).join(", ")}`,
      );
    }
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );

  if (!("scrollIntoView" in Element.prototype)) {
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      configurable: true,
      value: vi.fn(),
    });
  }
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  fixture.search = "template=standard";
});

function directoryResponse(url: string, sites: string[]) {
  if (url.endsWith("/web-studio/sites")) {
    return Response.json({
      sites: sites.map((id, index) => ({
        id,
        label: index === 0 ? "give.example.org" : `Site ${index + 1}`,
      })),
    });
  }

  return Response.json({
    missionaries: [
      {
        id: "m-1",
        profile: { full_name: "Grace Okafor" },
        location: "Nairobi",
        missionField: "Education",
      },
      {
        id: "m-2",
        profile: { full_name: "Grace Okafor" },
        location: "Lima",
        missionField: "Healthcare",
      },
    ],
    funds: [{ id: "fund-1", name: "Relief fund" }],
  });
}

function newPageAdapter(search: string) {
  return {
    Link,
    pathname: "/web-studio/new",
    params: {},
    searchParams: new URLSearchParams(search),
    router,
  };
}

function renderFlow() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  const adapter = newPageAdapter(fixture.search);

  const view = render(
    <QueryClientProvider client={client}>
      <AppRouterContext.Provider value={router}>
        <PathnameContext.Provider value="/web-studio/new">
          <SearchParamsContext.Provider value={adapter.searchParams}>
            <RouterAdapterContext.Provider value={adapter}>
              <StudioStarterFamilies families={PAGE_FAMILIES}>
                <StandardPageFromTemplateView />
              </StudioStarterFamilies>
            </RouterAdapterContext.Provider>
          </SearchParamsContext.Provider>
        </PathnameContext.Provider>
      </AppRouterContext.Provider>
    </QueryClientProvider>,
  );

  const form = () => {
    const element = view.container.querySelector("form");

    if (!element) {
      throw new Error("Draft form missing");
    }

    return element;
  };

  return { client, view, form };
}

describe("the one create flow (D-18: WP6 part 2b folds the giving, project and update create views into New page, one pages collection with a Site and a starter in code)", () => {
  it("keeps draft input and the request intact through pending, connection failure and retry", async () => {
    const { promise: pending, reject } = Promise.withResolvers<Response>();

    const create = vi
      .fn<(url: string, init: RequestInit) => Promise<Response>>()
      .mockReturnValueOnce(pending)
      .mockResolvedValueOnce(
        Response.json({ id: "page-1", collectionSlug: "pages" }),
      );

    stubCreateFetch(
      vi.fn((url: string, init?: RequestInit) =>
        init?.method === "POST"
          ? create(url, init)
          : Promise.resolve(directoryResponse(url, [SITE])),
      ),
    );
    const { client, form } = renderFlow();
    fireEvent.change(screen.getByRole("textbox", { name: "Title" }), {
      target: { value: "Quarterly update" },
    });
    const submit = screen.getByRole("button", { name: "Create draft" });
    await waitFor(() => expect(submit.hasAttribute("disabled")).toBe(false));
    fireEvent.submit(form());

    const pendingButton = await screen.findByRole("button", {
      name: "Creating draft…",
    });

    expect(pendingButton.hasAttribute("disabled")).toBe(true);
    await act(async () => {
      fireEvent.submit(form());
    });
    expect(create).toHaveBeenCalledOnce();
    const call = create.mock.calls[0];
    assert.isDefined(call);
    const [url, init] = call;
    expect(url).toBe("/api/cms/web-studio/create-from-template");
    expect(init.credentials).toBe("include");
    expect(JSON.parse(z.string().parse(init.body))).toEqual({
      family: "standard",
      starterKey: "standard",
      site: SITE,
      title: "Quarterly update",
      slug: "quarterly-update",
    });
    await act(async () => reject(new TypeError("Connection interrupted")));
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /check your connection and try again/i,
    );
    expect(screen.getByRole("textbox", { name: "Title" })).toHaveProperty(
      "value",
      "Quarterly update",
    );
    fireEvent.submit(form());
    await waitFor(() =>
      expect(fixture.push).toHaveBeenCalledExactlyOnceWith(
        "/web-studio/collections/pages/page-1",
      ),
    );
    expect(create.mock.calls[1]).toEqual(create.mock.calls[0]);
    client.clear();
  });

  it("names same-name missionaries by directory context and sends the chosen one with the giving starter", async () => {
    fixture.search = "template=missionary-giving";

    const fetchMock = vi.fn(async (url: string, init?: RequestInit) =>
      init?.method === "POST"
        ? Response.json({ id: "giving-2", collectionSlug: "pages" })
        : directoryResponse(url, [SITE]),
    );

    stubCreateFetch(fetchMock);
    const { client, form } = renderFlow();

    const selector = await screen.findByRole("combobox", {
      name: "Missionary",
    });

    await waitFor(() => expect(selector.hasAttribute("disabled")).toBe(false));
    fireEvent.click(selector);
    fireEvent.click(
      await screen.findByRole("option", {
        name: "Grace Okafor · Lima · Healthcare",
      }),
    );
    fireEvent.submit(form());
    await waitFor(() =>
      expect(fixture.push).toHaveBeenCalledWith(
        "/web-studio/collections/pages/giving-2",
      ),
    );

    const post = fetchMock.mock.calls.find(
      ([, init]) => init?.method === "POST",
    );

    const body = post?.[1]?.body;
    expect(JSON.parse(z.string().parse(body))).toEqual({
      starterKey: "missionary-giving",
      site: SITE,
      missionaryId: "m-2",
    });
    client.clear();
  });

  it.each([
    {
      search: "template=missionary-giving",
      label: "Missionary",
      message: "Choose a missionary.",
    },
    { search: "template=project", label: "Fund", message: "Choose a fund." },
  ])(
    "marks $label required and reports a missing choice under it",
    async ({ search, label, message }) => {
      fixture.search = search;

      const create = vi.fn<
        (url: string, init: RequestInit) => Promise<Response>
      >(() => {
        throw new Error("Unexpected create request");
      });

      stubCreateFetch(
        vi.fn((url: string, init?: RequestInit) =>
          init?.method === "POST"
            ? create(url, init)
            : Promise.resolve(directoryResponse(url, [SITE])),
        ),
      );
      const { client, form } = renderFlow();

      const selector = await screen.findByRole("combobox", {
        name: label,
      });

      await waitFor(() =>
        expect(selector.hasAttribute("disabled")).toBe(false),
      );
      expect(selector.getAttribute("aria-required")).toBe("true");
      await act(async () => {
        fireEvent.submit(form());
      });
      expect(create).not.toHaveBeenCalled();
      expect(selector.getAttribute("aria-invalid")).toBe("true");
      const describedBy = selector.getAttribute("aria-describedby") ?? "";
      expect(
        describedBy
          .split(" ")
          .map((id) => document.querySelector(`[id="${id}"]`)?.textContent)
          .join(" "),
      ).toContain(message);
      client.clear();
    },
  );

  it("asks for a Site when the organization has two, and sends the one chosen", async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) =>
      init?.method === "POST"
        ? Response.json({ id: "page-2", collectionSlug: "pages" })
        : directoryResponse(url, [SITE, OTHER_SITE]),
    );

    stubCreateFetch(fetchMock);
    const { client, form } = renderFlow();
    fireEvent.change(screen.getByRole("textbox", { name: "Title" }), {
      target: { value: "About us" },
    });

    const site = await screen.findByRole("combobox", {
      name: "Website",
    });

    await waitFor(() => expect(site.hasAttribute("disabled")).toBe(false));
    await act(async () => {
      fireEvent.submit(form());
    });
    expect(document.body.textContent).not.toContain(SITE);
    expect(document.body.textContent).not.toContain(OTHER_SITE);
    expect(
      fetchMock.mock.calls.some(([, init]) => init?.method === "POST"),
    ).toBe(false);
    expect(site.getAttribute("aria-invalid")).toBe("true");
    fireEvent.click(site);
    fireEvent.click(
      await screen.findByRole("option", {
        name: "Site 2",
      }),
    );
    fireEvent.submit(form());
    await waitFor(() =>
      expect(fixture.push).toHaveBeenCalledWith(
        "/web-studio/collections/pages/page-2",
      ),
    );

    const post = fetchMock.mock.calls.find(
      ([, init]) => init?.method === "POST",
    );

    const body = post?.[1]?.body;
    expect(JSON.parse(z.string().parse(body))).toMatchObject({
      site: OTHER_SITE,
    });
    client.clear();
  });

  it("shows no Site field for the organization's only Site, and still sends it", async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) =>
      init?.method === "POST"
        ? Response.json({ id: "page-3", collectionSlug: "pages" })
        : directoryResponse(url, [SITE]),
    );

    stubCreateFetch(fetchMock);
    const { client, form } = renderFlow();
    expect(screen.queryByRole("combobox", { name: "Website" })).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "Title" }), {
      target: { value: "About us" },
    });
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Create draft" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
    expect(screen.queryByRole("combobox", { name: "Website" })).toBeNull();
    expect(document.body.textContent).not.toContain(SITE);
    fireEvent.submit(form());
    await waitFor(() => expect(fixture.push).toHaveBeenCalledOnce());

    const post = fetchMock.mock.calls.find(
      ([, init]) => init?.method === "POST",
    );

    expect(JSON.parse(z.string().parse(post?.[1]?.body))).toMatchObject({
      site: SITE,
    });
    client.clear();
  });

  it("says when the Sites did not load, and offers no create", async () => {
    stubCreateFetch(
      vi.fn(async (url: string) =>
        url.includes("site")
          ? Response.json({}, { status: 503 })
          : directoryResponse(url, []),
      ),
    );
    const { client } = renderFlow();
    await expect(
      screen.findByText("Websites didn't load. Try again."),
    ).resolves.toBeTruthy();
    expect(
      screen
        .getByRole("combobox", { name: "Website" })
        .hasAttribute("disabled"),
    ).toBe(true);
    client.clear();
  });

  const RESERVED = "This address is reserved. Choose another page slug.";

  async function submitRefused(search: string, body: JsonBodyObject) {
    fixture.search = search;
    stubCreateFetch(
      vi.fn(async (url: string, init?: RequestInit) =>
        init?.method === "POST"
          ? Response.json(body, { status: 400 })
          : directoryResponse(url, [SITE]),
      ),
    );
    const flow = renderFlow();

    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Create draft" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );

    if (search === "template=standard") {
      fireEvent.change(screen.getByRole("textbox", { name: "Title" }), {
        target: { value: "Checkout" },
      });
    } else {
      fireEvent.click(screen.getByRole("combobox", { name: "Fund" }));
      fireEvent.click(
        await screen.findByRole("option", { name: "Relief fund" }),
      );
    }

    await act(async () => {
      fireEvent.submit(flow.form());
    });

    return flow;
  }

  it("shows a refused address once, on its field", async () => {
    const { client } = await submitRefused("template=standard", {
      error: RESERVED,
      fieldErrors: { slug: [RESERVED] },
    });

    await expect(screen.findAllByText(RESERVED)).resolves.toHaveLength(1);
    const slug = screen.getByRole("textbox", { name: "URL slug" });
    expect(slug.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(slug);
    expect(slug.getAttribute("aria-describedby")).toContain("slug-error");
    client.clear();
  });

  it("keeps another problem of the same refusal beside the address problem", async () => {
    const { client } = await submitRefused("template=standard", {
      error: "Choose a website of this organization.",
      fieldErrors: { slug: [RESERVED] },
    });

    await expect(screen.findAllByText(RESERVED)).resolves.toHaveLength(1);
    expect(
      screen.getByText("Choose a website of this organization."),
    ).toBeTruthy();
    client.clear();
  });

  it("shows a refused address as the form's problem when the form has no address field", async () => {
    const { client } = await submitRefused("template=project", {
      error: RESERVED,
      fieldErrors: { slug: [RESERVED] },
    });

    expect((await screen.findByRole("alert")).textContent).toContain(RESERVED);
    client.clear();
  });

  it("says why no page can be created when the organization has no Site, and offers no create", async () => {
    stubCreateFetch(vi.fn(async (url: string) => directoryResponse(url, [])));
    const { client } = renderFlow();
    await expect(screen.findByText(NO_SITE_NOTE)).resolves.toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Create draft" })
        .hasAttribute("disabled"),
    ).toBe(true);
    client.clear();
  });
});
