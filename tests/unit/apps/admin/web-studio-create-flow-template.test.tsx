// @vitest-environment jsdom

import { StudioStarterFamilies } from "../../../../apps/admin/src/cms-ui/web-studio/flows/studio-templates";
import { PAGE_FAMILIES } from "../../../../apps/admin/src/cms/page-family";
import type { PageFamily } from "../../../../apps/admin/src/cms/page-family";

import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  PathnameContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterEach,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { webStudioRefusalResponse } from "../../../../apps/admin/src/cms/auth/web-studio-refusal";
import { z } from "zod";
import { Activity } from "react";

import { hasUnsavedWork } from "@asym/database/unsaved-work";
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { StandardPageFromTemplateView } from "../../../../apps/admin/src/cms-ui/web-studio/flows/StandardPageFromTemplateView";
import { WebStudioDocument } from "../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-document";
import { documentCreates } from "../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-document-create";
import { hasUnsavedForm } from "../../../../apps/admin/src/cms/web-studio-document-load";
import { dropFocusLikeABrowser } from "./drop-focus-like-a-browser";
import { createLibraryServer } from "./web-studio-library-server";
import type { LibraryServer } from "./web-studio-library-server";

const SITE = "6a1f3c2e-0d4b-4c8a-9e7f-1b2c3d4e5f60";

const fixture = vi.hoisted(() => ({
  push: vi.fn(),
  search: "",
  api: "/api/cms",
  getPreference: async () => null,
  setPreference: async () => undefined,
  serverFunction: async () => ({ items: [] }),
  collections: [{ slug: "pages" }],
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Supply the Payload site configuration, account and rail preferences without a running admin server or recent-document RPC.
vi.mock(
  "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js")
    >()),
    Link: ({ href, children, ...props }: React.ComponentProps<"a">) => (
      <a href={href} {...props}>
        {children}
      </a>
    ),
    useAuth: () => ({ user: null }),
    usePreferences: () => ({
      getPreference: fixture.getPreference,
      setPreference: fixture.setPreference,
    }),
    useRouter: () => ({ push: fixture.push }),
    useServerFunctions: () => ({ serverFunction: fixture.serverFunction }),
    useConfig: () => ({
      config: {
        admin: { routes: { account: "/account", logout: "/logout" } },
        collections: fixture.collections,
        routes: { api: fixture.api, admin: "/web-studio" },
        serverURL: "",
      },
    }),
  }),
);

const router = {
  bfcacheId: "initial",
  back: vi.fn(),
  forward: vi.fn(),
  prefetch: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
  push: fixture.push,
};

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };

  if (!Object.hasOwn(Element.prototype, "scrollIntoView")) {
    Element.prototype.scrollIntoView = () => {};
  }
});

const unexpected: string[] = [];

let offeredFamilies: readonly PageFamily[] = PAGE_FAMILIES;

afterEach(() => {
  offeredFamilies = PAGE_FAMILIES;
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  fixture.search = "";
  fixture.api = "/api/cms";
  Reflect.deleteProperty(window, Symbol.for("asym.webStudio.documentFetch"));

  if (unexpected.length > 0) {
    throw new Error(unexpected.splice(0).join(", "));
  }
});

function renderFlow(
  directory: (url: string) => Response | Promise<Response> = () =>
    Response.json({}),
  client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  }),
  library?: LibraryServer,
) {
  const create = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(
    async () => Response.json({ id: "page-9", collectionSlug: "pages" }),
  );

  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (
      init?.method === "POST" &&
      url === "/api/cms/web-studio/create-from-template"
    ) {
      return await create(url, init);
    }

    if (
      (init?.method ?? "GET") === "GET" &&
      url === `${fixture.api}/web-studio/sites`
    ) {
      return Response.json({
        sites: library?.sites ?? [{ id: SITE, label: "Site 1" }],
      });
    }

    if (library && url.startsWith("/api/cms/web-studio/folders?")) {
      return await library.respond(new URL(url, "http://localhost"), init);
    }

    if (
      (init?.method ?? "GET") === "GET" &&
      (url.startsWith("/api/cms/pages?") ||
        url.startsWith("/api/cms/web-studio/page-publication?") ||
        [
          "/api/admin/missionaries?limit=200&offset=0",
          "/api/admin/missionaries?limit=200&offset=200",
          "/api/admin/funds?limit=200&offset=0",
          "/api/admin/funds?limit=200&offset=200",
        ].includes(url))
    ) {
      return await directory(url);
    }

    unexpected.push(url);
    throw new Error(url);
  });

  vi.stubGlobal("fetch", fetchMock);

  const starter = (mode: "visible" | "hidden") => (
    <QueryClientProvider client={client}>
      <AppRouterContext value={router}>
        <PathnameContext value="/web-studio/pages/new-from-template">
          <SearchParamsContext value={new URLSearchParams(fixture.search)}>
            <StudioStarterFamilies families={offeredFamilies}>
              <Activity mode={mode}>
                <StandardPageFromTemplateView />
              </Activity>
            </StudioStarterFamilies>
          </SearchParamsContext>
        </PathnameContext>
      </AppRouterContext>
    </QueryClientProvider>
  );

  const view = render(starter("visible"));

  const back = () => {
    view.rerender(starter("hidden"));
    view.rerender(starter("visible"));
  };

  const form = () => {
    const element = view.container.querySelector("form");
    assert.isNotNull(element);

    return element;
  };

  return { create, fetchMock, form, client, back };
}

const GRACE = {
  missionaries: [{ id: "m-1", profile: { full_name: "Grace" } }],
  funds: [{ id: "f-1", name: "Grace" }],
};

async function chooseGrace(label: string) {
  const field = screen.getByRole("combobox", { name: label });
  await waitFor(() => expect(field.hasAttribute("disabled")).toBe(false));
  fireEvent.click(field);
  fireEvent.click(await screen.findByRole("option", { name: "Grace" }));

  return field;
}

function rememberedCreate(deliver: (request: Request) => Promise<Response>) {
  return (url: string, init?: RequestInit) =>
    documentCreates.send({
      scope: "church",
      request: new Request(new URL(url, "https://example.org"), init),
      deliver,
    });
}

describe("New page from a starter (D-18: WP6 part 2b replaces the page-templates collection with starters in code and adds the Site)", () => {
  it.each(["standard", "article"])(
    "starts another %s after Back without submitting the old title",
    async (template) => {
      fixture.search = `template=${template}`;
      const { create, form, client, back } = renderFlow();
      const title = () => screen.getByRole("textbox", { name: "Title" });

      const submit = async (text: string) => {
        fireEvent.change(title(), { target: { value: text } });
        const save = screen.getByRole("button", { name: "Create draft" });
        await waitFor(() => expect(save.hasAttribute("disabled")).toBe(false));
        fireEvent.click(save);
        await waitFor(() => expect(title()).toHaveProperty("readOnly", true));
      };

      await submit("First");
      fireEvent.submit(form());
      back();
      expect(title()).toHaveProperty("readOnly", false);
      expect(title()).toHaveProperty("value", "");
      expect(hasUnsavedWork()).toBe(false);
      expect(create).toHaveBeenCalledOnce();
      await submit("Second");
      expect(create).toHaveBeenCalledTimes(2);
      expect(
        JSON.parse(z.string().parse(create.mock.calls[1]?.[1]?.body)),
      ).toMatchObject({
        title: "Second",
        slug: "second",
        family: template,
      });
      expect(
        screen
          .getByRole("link", { name: "Open saved draft" })
          .getAttribute("href"),
      ).toBe("/web-studio/collections/pages/page-9");
      client.clear();
    },
  );

  it.each([
    { role: "textbox", name: "Title", ends: "moves to the direct link" },
    { role: "button", name: "Create draft", ends: "moves to the direct link" },
    { role: "link", name: "Cancel", ends: "stays there" },
  ] as const)(
    "when opening a starter draft stalls, the keyboard on $name $ends",
    async ({ role, name, ends }) => {
      fixture.search = "template=standard";
      const { client } = renderFlow();

      fireEvent.change(screen.getByRole("textbox", { name: "Title" }), {
        target: { value: "My page" },
      });

      const button = screen.getByRole("button", { name: "Create draft" });
      await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
      const holder = screen.getByRole(role, { name });
      holder.focus();
      vi.useFakeTimers();

      try {
        fireEvent.click(button);
        await act(() => vi.advanceTimersByTimeAsync(500));
        const link = screen.getByRole("link", { name: "Open saved draft" });

        expect(
          screen.getByText("Saved. Opening your draft.").getAttribute("role"),
        ).toBe("status");
        expect(document.activeElement).toBe(holder);
        await act(() => vi.advanceTimersByTimeAsync(30_000));
        expect(document.activeElement).toBe(
          ends === "stays there" ? holder : link,
        );
      } finally {
        vi.useRealTimers();
        client.clear();
      }
    },
  );

  it.each([
    { move: "before the reply", back: false },
    { move: "after the link appears", back: false },
    { move: "and back to Title", back: true },
  ])(
    "keeps a deliberate move to URL slug $move when opening a starter stalls",
    async ({ move, back }) => {
      fixture.search = "template=standard";
      const { client, create, form } = renderFlow();
      const reply = Promise.withResolvers<Response>();
      create.mockReturnValueOnce(reply.promise);
      const title = screen.getByRole("textbox", { name: "Title" });
      const slug = screen.getByRole("textbox", { name: "URL slug" });
      fireEvent.change(title, { target: { value: "My page" } });
      const button = screen.getByRole("button", { name: "Create draft" });
      await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
      title.focus();
      vi.useFakeTimers();

      try {
        fireEvent.submit(form());
        await act(() => vi.advanceTimersByTimeAsync(100));
        expect(title).toHaveProperty("readOnly", true);
        expect(slug).toHaveProperty("readOnly", true);

        if (move === "before the reply") {
          slug.focus();
        }

        reply.resolve(Response.json({ id: "page-9", collectionSlug: "pages" }));
        await act(() => vi.advanceTimersByTimeAsync(500));
        expect(
          screen.getByRole("link", { name: "Open saved draft" }),
        ).toBeTruthy();

        if (move !== "before the reply") {
          slug.focus();
        }

        if (back) {
          title.focus();
        }

        const chosen = back ? title : slug;
        expect(document.activeElement).toBe(chosen);
        await act(() => vi.advanceTimersByTimeAsync(30_000));
        expect(document.activeElement).toBe(chosen);
      } finally {
        vi.useRealTimers();
        client.clear();
      }
    },
  );

  it.each([
    { title: "a dated article", chosen: "2024-02-29", sent: "2024-02-29" },
    { title: "an article without a date", chosen: "", sent: null },
  ])(
    "starts $title without a template choice or a subject lookup",
    async ({ chosen, sent }) => {
      fixture.search = "template=article";
      const { create, form, client } = renderFlow();
      expect(screen.getByRole("heading", { name: "New article" })).toBeTruthy();
      expect(screen.queryByRole("combobox", { name: "Template" })).toBeNull();
      fireEvent.change(screen.getByRole("textbox", { name: "Title" }), {
        target: { value: "New school" },
      });
      const date = screen.getByLabelText<HTMLInputElement>("Article date");
      expect([date.min, date.max]).toEqual(["0001-01-01", "9999-12-31"]);
      fireEvent.change(date, { target: { value: chosen } });
      await waitFor(() =>
        expect(
          screen
            .getByRole("button", { name: "Create draft" })
            .hasAttribute("disabled"),
        ).toBe(false),
      );

      await act(async () => {
        fireEvent.submit(form());
      });
      await waitFor(() => expect(create).toHaveBeenCalledOnce());
      expect(
        JSON.parse(z.string().parse(create.mock.calls[0]?.[1]?.body)),
      ).toEqual({
        site: SITE,
        family: "article",
        starterKey: "article",
        title: "New school",
        slug: "new-school",
        articleDate: sent,
      });
      client.clear();
    },
  );

  it("confirms the same dated article after sign-in even when its Site has left the list", async () => {
    fixture.search = "template=article";
    const { create, fetchMock, client } = renderFlow();

    const deliver = vi
      .fn<(request: Request) => Promise<Response>>()
      .mockResolvedValueOnce(webStudioRefusalResponse("no_session"))
      .mockResolvedValueOnce(
        Response.json({ id: SITE, collectionSlug: "pages" }),
      );

    create.mockImplementation(rememberedCreate(deliver));
    fireEvent.change(screen.getByRole("textbox", { name: "Title" }), {
      target: { value: "New school" },
    });
    const date = screen.getByLabelText<HTMLInputElement>("Article date");
    fireEvent.change(date, { target: { value: "2024-02-29" } });
    const start = screen.getByRole("button", { name: "Create draft" });
    await waitFor(() => expect(start.hasAttribute("disabled")).toBe(false));
    fireEvent.click(start);

    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(date.disabled).toBe(true);
    fetchMock.mockResolvedValueOnce(Response.json({ sites: [] }));
    await act(async () => {
      await client.refetchQueries({ queryKey: ["web-studio", "sites"] });
    });

    await screen.findByText(/This organization has no website/);
    fireEvent.click(retry);
    await waitFor(() => expect(fixture.push).toHaveBeenCalledOnce());
    expect(deliver).toHaveBeenCalledTimes(2);
    const [first, again] = deliver.mock.calls.map(([request]) => request);
    assert(first && again);
    const key = first.headers.get("x-asym-web-studio-save-key");
    expect(key).toBeTruthy();
    expect(again.headers.get("x-asym-web-studio-save-key")).toBe(key);
    const original = await first.text();
    expect(JSON.parse(original)).toMatchObject({
      family: "article",
      site: SITE,
      articleDate: "2024-02-29",
    });
    await expect(again.text()).resolves.toBe(original);
    client.clear();
  });

  it.each(["missionary-giving", "project"])(
    "explains an unavailable %s link without loading people or funds",
    async (key) => {
      fixture.search = `template=${key}`;
      offeredFamilies = ["standard", "article"];

      const { fetchMock, create } = renderFlow();

      await expect(
        screen.findByText(/this template is unavailable/i),
      ).resolves.toBeTruthy();

      fireEvent.click(screen.getByRole("combobox", { name: "Template" }));
      expect(
        (await screen.findAllByRole("option")).map(
          (option) => option.textContent,
        ),
      ).toEqual(["Page"]);
      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
        "/api/cms/web-studio/sites",
      ]);
      expect(create).not.toHaveBeenCalled();
    },
  );

  it("offers the three starters without loading a template list, and creates from the one chosen", async () => {
    const { create, fetchMock, form, client } = renderFlow();
    const template = screen.getByRole("combobox", { name: "Template" });
    fireEvent.click(template);
    expect(
      (await screen.findAllByRole("option")).map(
        (option) => option.textContent,
      ),
    ).toEqual(["Page", "Missionary giving page", "Project page"]);
    fireEvent.click(screen.getByRole("option", { name: "Page" }));
    expect(
      fetchMock.mock.calls.some(([url]) => url.includes("page-templates")),
    ).toBe(false);
    expect(
      screen.getByRole("link", { name: "Cancel" }).getAttribute("href"),
    ).toBe("/web-studio/collections/pages");
    fireEvent.change(screen.getByRole("textbox", { name: "Title" }), {
      target: { value: "Spring Gala" },
    });
    expect(screen.getByRole("textbox", { name: "URL slug" })).toHaveProperty(
      "value",
      "spring-gala",
    );
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Create draft" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
    await act(async () => {
      fireEvent.submit(form());
    });
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    const firstCall = create.mock.calls[0];
    assert.isDefined(firstCall);
    expect(JSON.parse(z.string().parse(firstCall[1]?.body))).toEqual({
      starterKey: "standard",
      family: "standard",
      site: SITE,
      title: "Spring Gala",
      slug: "spring-gala",
    });
    await waitFor(() =>
      expect(fixture.push).toHaveBeenCalledExactlyOnceWith(
        "/web-studio/collections/pages/page-9",
      ),
    );

    for (const name of ["Title", "URL slug"]) {
      expect(screen.getByRole("textbox", { name })).toHaveProperty(
        "readOnly",
        true,
      );
    }

    client.clear();
  });

  it("keeps a typed title unsaved after switching to a project template", async () => {
    const { client } = renderFlow(() => Response.json(GRACE));
    const template = screen.getByRole("combobox", { name: "Template" });

    fireEvent.change(screen.getByRole("textbox", { name: "Title" }), {
      target: { value: "Spring Gala" },
    });
    expect(hasUnsavedForm()).toBe(true);

    fireEvent.click(template);
    fireEvent.click(
      await screen.findByRole("option", { name: "Project page" }),
    );
    await screen.findByRole("combobox", { name: "Fund" });
    expect({ form: hasUnsavedForm(), work: hasUnsavedWork() }).toEqual({
      form: true,
      work: true,
    });

    fireEvent.click(template);
    fireEvent.click(await screen.findByRole("option", { name: "Page" }));
    expect(screen.getByRole("textbox", { name: "Title" })).toHaveProperty(
      "value",
      "Spring Gala",
    );
    client.clear();
  });

  it("FR-179: holds a typed title or address until its draft is created, so leaving asks", async () => {
    fixture.search = "template=standard";
    const { create, form, client } = renderFlow();

    const asks = () => {
      const unload = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(unload);

      return { back: hasUnsavedForm(), load: unload.defaultPrevented };
    };

    const write = (name: string, value: string) =>
      fireEvent.change(screen.getByRole("textbox", { name }), {
        target: { value },
      });

    const button = screen.getByRole("button", { name: "Create draft" });
    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
    expect(asks()).toEqual({ back: false, load: false });

    write("Title", "Spring Gala");
    expect(asks()).toEqual({ back: true, load: true });
    write("Title", "");
    expect(asks()).toEqual({ back: false, load: false });
    write("URL slug", "gala");
    expect(asks()).toEqual({ back: true, load: true });

    write("Title", "Spring Gala");
    create.mockResolvedValueOnce(
      Response.json({ error: "Busy" }, { status: 503 }),
    );
    await act(async () => {
      fireEvent.submit(form());
    });
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    expect(asks()).toEqual({ back: true, load: true });

    await act(async () => {
      fireEvent.submit(form());
    });
    await waitFor(() => expect(fixture.push).toHaveBeenCalledOnce());
    expect(asks()).toEqual({ back: false, load: false });
    client.clear();
  });

  it.each([
    ["missionary-giving", "Missionary"],
    ["project", "Fund"],
  ])(
    "keeps the %s form guarded and its choices frozen until a retry opens one draft",
    async (starter, label) => {
      fixture.search = `template=${starter}`;

      const { create, form, client } = renderFlow(() => Response.json(GRACE));
      const field = await chooseGrace(label);
      const first = Promise.withResolvers<Response>();

      const deliver = vi
        .fn<(request: Request) => Promise<Response>>()
        .mockReturnValueOnce(first.promise)
        .mockResolvedValueOnce(
          Response.json({ id: SITE, collectionSlug: "pages" }),
        );

      create.mockImplementation(rememberedCreate(deliver));

      expect(hasUnsavedWork()).toBe(false);
      fireEvent.submit(form());
      await waitFor(() => expect(deliver).toHaveBeenCalledOnce());
      expect(hasUnsavedWork()).toBe(true);
      first.resolve(webStudioRefusalResponse("no_session"));

      const retry = await screen.findByRole("button", { name: "Try again" });
      await expect(
        screen.findByText(/This was not created.*sign in again/i),
      ).resolves.toBeTruthy();
      expect(hasUnsavedWork()).toBe(true);
      expect(field.hasAttribute("disabled")).toBe(true);
      expect(hasUnsavedForm()).toBe(true);
      expect(fixture.push).not.toHaveBeenCalled();
      fireEvent.click(retry);
      await waitFor(() => expect(fixture.push).toHaveBeenCalledOnce());
      expect(hasUnsavedForm()).toBe(false);
      expect(hasUnsavedWork()).toBe(false);
      const header = "x-asym-web-studio-save-key";
      const key = deliver.mock.calls[0]?.[0].headers.get(header);
      expect(key).toBeTruthy();
      expect(deliver.mock.calls[1]?.[0].headers.get(header)).toBe(key);
      client.clear();
    },
  );

  it.each([
    ["missionary-giving", "Missionary", "admin-missionaries"],
    ["project", "Fund", "admin-funds"],
  ])(
    "asks again about the same %s draft after its choice and its Site left the lists",
    async (starter, label, directory) => {
      fixture.search = `template=${starter}`;

      const { create, fetchMock, form, client } = renderFlow(() =>
        Response.json(GRACE),
      );

      const field = await chooseGrace(label);

      const deliver = vi
        .fn<(request: Request) => Promise<Response>>()
        .mockResolvedValueOnce(webStudioRefusalResponse("no_session"))
        .mockResolvedValueOnce(
          Response.json({ id: SITE, collectionSlug: "pages" }),
        );

      create.mockImplementation(rememberedCreate(deliver));
      fireEvent.submit(form());
      const retry = await screen.findByRole("button", { name: "Try again" });

      fetchMock.mockResolvedValueOnce(
        Response.json({ missionaries: [], funds: [] }),
      );
      await act(async () => {
        await client.refetchQueries({ queryKey: ["web-studio", directory] });
      });
      fetchMock.mockResolvedValueOnce(Response.json({ sites: [] }));
      await act(async () => {
        await client.refetchQueries({ queryKey: ["web-studio", "sites"] });
      });
      await screen.findByRole("combobox", { name: "Website" });
      expect(field.textContent).toContain("Grace");
      expect(field.hasAttribute("disabled")).toBe(true);

      fireEvent.click(retry);
      await waitFor(() => expect(fixture.push).toHaveBeenCalledOnce());
      expect(deliver).toHaveBeenCalledTimes(2);

      const [first, again] = await Promise.all(
        deliver.mock.calls.map(([request]) => request.text()),
      );

      expect(first).toContain(SITE);
      expect(again).toBe(first);
      client.clear();
    },
  );

  it.each([
    [
      401,
      "no_session",
      /Sign in again.*Check the list before you create it again\./,
    ],
    [
      409,
      "scope_mismatch",
      /original organization.*You won't get a second one\./,
    ],
    [409, "site_mismatch", /original website.*You won't get a second one\./],
    [
      403,
      "no_selection",
      /original organization.*You won't get a second one\./,
    ],
  ] as const)(
    "keeps the form open after losing the reply and receiving %i %s",
    async (status, refusal, instruction) => {
      fixture.search = "template=project";
      fixture.api = "/web-studio/api";
      window.history.replaceState(
        null,
        "",
        "/web-studio/pages/new-from-template",
      );

      const { form, client, fetchMock } = renderFlow(() =>
        Response.json(GRACE),
      );

      await chooseGrace("Fund");

      const sent: {
        key: string | null;
        website: string | null;
        body: string;
      }[] = [];

      const deliver = async (input: RequestInfo | URL, init?: RequestInit) => {
        if (!(input instanceof Request)) {
          return await fetchMock(input.toString(), init);
        }

        sent.push({
          body: await input.text(),
          key: input.headers.get("x-asym-web-studio-save-key"),
          website: input.headers.get("x-asym-web-studio-site"),
        });

        if (sent.length === 1) {
          throw new Error("Lost reply");
        }

        if (sent.length === 2) {
          return new Response(null, {
            status,
            headers: { "x-asym-web-studio-refusal": refusal },
          });
        }

        return Response.json({ id: SITE, collectionSlug: "pages" });
      };

      vi.stubGlobal("fetch", deliver);
      render(
        <WebStudioDocument
          scope={{
            userId: "editor",
            tenantId: "tenant",
            assignmentId: "row",
            addressPrefix: "",
            webStudioSiteId: SITE,
          }}
          organization={{
            name: "Alpha",
            canSwitch: true,
            missionControlHref: "/",
          }}
        >
          <span />
        </WebStudioDocument>,
      );
      fireEvent.submit(form());

      const dialog = await screen.findByRole(
        "alertdialog",
        {},
        { timeout: 3000 },
      );

      expect(dialog.textContent).toMatch(instruction);
      expect(
        within(dialog).queryByRole("button", { name: "Reload" }),
      ).toBeNull();

      const keep = within(dialog).getByRole("button", {
        name: "Keep form open",
      });

      await waitFor(() => expect(document.activeElement).toBe(keep));
      fireEvent.click(keep);
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
      expect(screen.queryByRole("button", { name: "Reload" })).toBeNull();
      const retry = screen.getByRole("button", { name: "Try again" });
      await waitFor(() => expect(document.activeElement).toBe(retry));
      fireEvent.click(retry);
      await waitFor(() => expect(fixture.push).toHaveBeenCalledOnce());
      expect(sent).toHaveLength(3);
      expect(sent[0]?.key).toBeTruthy();
      expect(sent[0]?.website).toBe(SITE);
      expect(sent[1]).toEqual(sent[0]);
      expect(sent[2]).toEqual(sent[0]);
      expect(hasUnsavedWork()).toBe(false);
      client.clear();
    },
  );

  it("releases a locked template after the receipt lookup confirms the website is unavailable", async () => {
    fixture.search = "template=project";
    const { create, form, client } = renderFlow(() => Response.json(GRACE));
    const field = await chooseGrace("Fund");

    const deliver = vi
      .fn<(request: Request) => Promise<Response>>()
      .mockResolvedValueOnce(webStudioRefusalResponse("no_session"))
      .mockResolvedValueOnce(
        Response.json(
          { code: "website_unavailable", error: "Choose another website." },
          { status: 403 },
        ),
      );

    create.mockImplementation(rememberedCreate(deliver));
    fireEvent.submit(form());
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await screen.findByText("Choose another website.");
    expect(field.hasAttribute("disabled")).toBe(false);
    expect(screen.getByRole("button", { name: "Create draft" })).toBeTruthy();
    client.clear();
  });

  it("asks for a new choice once the server has refused the draft that was waiting", async () => {
    fixture.search = "template=project";

    const { create, fetchMock, form, client } = renderFlow(() =>
      Response.json(GRACE),
    );

    const field = await chooseGrace("Fund");

    const deliver = vi
      .fn<(request: Request) => Promise<Response>>()
      .mockResolvedValueOnce(webStudioRefusalResponse("no_session"))
      .mockResolvedValueOnce(
        Response.json({ error: "This fund is closed." }, { status: 422 }),
      );

    create.mockImplementation(rememberedCreate(deliver));
    fireEvent.submit(form());
    const retry = await screen.findByRole("button", { name: "Try again" });
    fetchMock.mockResolvedValueOnce(Response.json({ funds: [] }));
    await act(async () => {
      await client.refetchQueries({ queryKey: ["web-studio", "admin-funds"] });
    });
    fireEvent.click(retry);

    await screen.findByText("This fund is closed.");
    expect(field.hasAttribute("disabled")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Create draft" }));
    await screen.findByText("Choose a fund.");
    expect(deliver).toHaveBeenCalledTimes(2);
    client.clear();
  });

  it("selects and submits a missionary from a later directory page", async () => {
    fixture.search = "template=missionary-giving&missionaryId=m-201";

    const { create, fetchMock, form, client } = renderFlow((url) => {
      const offset = new URLSearchParams(url.split("?")[1]).get("offset");

      return Response.json({
        missionaries:
          offset === "200"
            ? [{ id: "m-201", profile: { full_name: "Grace Last" } }]
            : Array.from({ length: 200 }, (_, i) => ({
                id: `m-${i}`,
                profile: { full_name: `Missionary ${i}` },
              })),
      });
    });

    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "Missionary" }).textContent,
      ).toContain("Grace Last"),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/admin/missionaries?limit=200&offset=200",
      expect.objectContaining({ credentials: "include" }),
    );
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Create draft" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
    await act(async () => {
      fireEvent.submit(form());
    });
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    const firstCall1 = create.mock.calls[0];
    assert.isDefined(firstCall1);
    expect(JSON.parse(z.string().parse(firstCall1[1]?.body))).toEqual({
      starterKey: "missionary-giving",
      site: SITE,
      missionaryId: "m-201",
    });
    client.clear();
  });

  it("blocks creation if a later directory page fails", async () => {
    fixture.search = "template=missionary-giving&missionaryId=m-1";

    const { create, form, client } = renderFlow((url) =>
      new URLSearchParams(url.split("?")[1]).get("offset") === "200"
        ? Response.json({}, { status: 503 })
        : Response.json({
            missionaries: Array.from({ length: 200 }, (_, i) => ({
              id: `m-${i}`,
            })),
          }),
    );

    await expect(
      screen.findByText("The missionary directory didn't load. Try again."),
    ).resolves.toBeTruthy();
    expect(
      screen
        .getByRole("combobox", { name: "Missionary" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(
      screen
        .getByRole("button", { name: "Create draft" })
        .hasAttribute("disabled"),
    ).toBe(true);
    await act(async () => {
      fireEvent.submit(form());
    });
    expect(create).not.toHaveBeenCalled();
    client.clear();
  });

  it("chooses and submits a fund from a later directory page", async () => {
    fixture.search = "template=project";

    const { create, form, client } = renderFlow((url) =>
      Response.json({
        funds:
          new URLSearchParams(url.split("?")[1]).get("offset") === "200"
            ? [{ id: "f-201", name: "Water Wells" }]
            : Array.from({ length: 200 }, (_, i) => ({
                id: `f-${i}`,
                name: `Fund ${i}`,
              })),
      }),
    );

    const fund = screen.getByRole("combobox", { name: "Fund" });
    await waitFor(() => expect(fund.hasAttribute("disabled")).toBe(false));
    fireEvent.click(fund);
    fireEvent.click(await screen.findByRole("option", { name: "Water Wells" }));
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Create draft" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
    await act(async () => {
      fireEvent.submit(form());
    });
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    const call = create.mock.calls[0];
    assert.isDefined(call);
    expect(JSON.parse(z.string().parse(call[1]?.body))).toEqual({
      starterKey: "project",
      site: SITE,
      fundId: "f-201",
    });
    client.clear();
  });

  it("blocks creation and says so when a later page of funds fails", async () => {
    fixture.search = "template=project";

    const { create, form, client } = renderFlow((url) =>
      new URLSearchParams(url.split("?")[1]).get("offset") === "200"
        ? Response.json({}, { status: 503 })
        : Response.json({
            funds: Array.from({ length: 200 }, (_, i) => ({ id: `f-${i}` })),
          }),
    );

    await expect(
      screen.findByText("Funds didn't load. Try again."),
    ).resolves.toBeTruthy();
    expect(
      screen.getByRole("combobox", { name: "Fund" }).hasAttribute("disabled"),
    ).toBe(true);
    expect(
      screen
        .getByRole("button", { name: "Create draft" })
        .hasAttribute("disabled"),
    ).toBe(true);
    await act(async () => {
      fireEvent.submit(form());
    });
    expect(create).not.toHaveBeenCalled();
    client.clear();
  });

  it("marks required fields and ties each problem to its field", async () => {
    const { create, form, client } = renderFlow();
    const template = screen.getByRole("combobox", { name: "Template" });
    const title = screen.getByRole("textbox", { name: "Title" });
    const slug = screen.getByRole("textbox", { name: "URL slug" });
    expect(template.getAttribute("aria-required")).toBe("true");
    expect(title).toHaveProperty("required", true);
    expect(slug).toHaveProperty("required", true);
    const submit = screen.getByRole("button", { name: "Create draft" });
    await waitFor(() => expect(submit.hasAttribute("disabled")).toBe(true));
    fireEvent.click(template);
    fireEvent.click(await screen.findByRole("option", { name: "Page" }));
    await waitFor(() => expect(submit.hasAttribute("disabled")).toBe(false));
    await act(async () => {
      fireEvent.submit(form());
    });
    expect(create).not.toHaveBeenCalled();

    const errorFor = (control: HTMLElement) => {
      expect(control.getAttribute("aria-invalid")).toBe("true");
      const ids = control.getAttribute("aria-describedby")?.split(" ") ?? [];

      return ids
        .map((id) => document.querySelector(`[id="${id}"]`)?.textContent ?? "")
        .join(" ");
    };

    expect(errorFor(title)).toContain("Enter a title.");
    expect(errorFor(slug)).toContain("Enter a URL slug.");
    expect(document.activeElement).toBe(title);
    fireEvent.change(title, { target: { value: "Spring Gala" } });
    expect(title.getAttribute("aria-invalid")).toBeNull();
    expect(slug.getAttribute("aria-invalid")).toBeNull();
    await act(async () => {
      fireEvent.submit(form());
    });
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    client.clear();
  });

  it("shows the normalized address while leaving the typed slug editable", () => {
    const { client } = renderFlow();
    const slug = screen.getByRole("textbox", { name: "URL slug" });
    fireEvent.change(slug, { target: { value: " About Us! " } });
    expect(screen.getByText("Web address: /about-us")).toBeTruthy();
    expect(slug).toHaveProperty("value", " About Us! ");
    fireEvent.change(slug, { target: { value: "!!!" } });
    expect(screen.queryByText("Web address: /")).toBeNull();
    client.clear();
  });

  it("names the starter chosen in the gallery so it can be confirmed or changed", () => {
    fixture.search = "template=project";
    const { client } = renderFlow(() => Response.json({ funds: [] }));
    const chosen = screen.getByText("Project page");
    expect(chosen.closest("[data-chosen-template]")?.textContent).toContain(
      "Project page template",
    );
    expect(screen.queryByRole("combobox", { name: "Template" })).toBeNull();
    expect(
      screen.getByRole("link", { name: "Change" }).getAttribute("href"),
    ).toBe("/web-studio/templates");
    expect(screen.getByRole("combobox", { name: "Fund" })).toBeTruthy();
    client.clear();
  });

  it("ignores an unknown starter in the address and asks for one", () => {
    fixture.search = "template=retired-template-id";
    const { client } = renderFlow();
    expect(screen.getByRole("combobox", { name: "Template" })).toBeTruthy();
    expect(document.querySelector("[data-chosen-template]")).toBeNull();
    client.clear();
  });

  it("keeps the loaded Sites field usable on a transient 500 refresh with an honest retained notice", async () => {
    const twoSites = [
      { id: SITE, label: "Site 1" },
      { id: "second", label: "Site 2" },
    ];

    let sitesCallCount = 0;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url === "/api/cms/web-studio/sites") {
          sitesCallCount += 1;

          return sitesCallCount === 2
            ? Response.json({ error: "Server error" }, { status: 500 })
            : Response.json({ sites: twoSites });
        }

        return Response.json({});
      }),
    );

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={client}>
        <AppRouterContext value={router}>
          <PathnameContext value="/web-studio/pages/new-from-template">
            <SearchParamsContext value={new URLSearchParams("")}>
              <StudioStarterFamilies families={PAGE_FAMILIES}>
                <StandardPageFromTemplateView />
              </StudioStarterFamilies>
            </SearchParamsContext>
          </PathnameContext>
        </AppRouterContext>
      </QueryClientProvider>,
    );

    const site = await screen.findByRole("combobox", { name: "Website" });

    await act(async () => {
      await client.refetchQueries({ queryKey: ["web-studio", "sites"] });
    });

    await waitFor(() =>
      expect(
        screen.getByText(
          "Couldn't refresh the websites. The choices shown may be out of date.",
        ),
      ).toBeTruthy(),
    );
    expect(screen.queryByText("Websites didn't load. Try again.")).toBeNull();
    expect(site.hasAttribute("disabled")).toBe(false);
    const retry = screen.getByRole("button", { name: "Retry websites" });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(retry.isConnected).toBe(false));
    expect(document.activeElement).toBe(site);
    client.clear();
  });

  it.each([
    ["refuses access", 403],
    ["returns no Sites", 200],
  ] as const)(
    "returns focus to New page when Retry websites %s",
    async (_, status) => {
      const { client, fetchMock } = renderFlow();
      const queryKey = ["web-studio", "sites", "/api/cms"];
      await waitFor(() => expect(client.getQueryData(queryKey)).toBeDefined());
      fetchMock.mockResolvedValueOnce(
        Response.json({
          sites: [
            { id: SITE, label: "Site 1" },
            { id: "second", label: "Site 2" },
          ],
        }),
      );
      await act(async () => {
        await client.refetchQueries({ queryKey });
      });
      const site = await screen.findByRole("combobox", { name: "Website" });
      fetchMock.mockResolvedValueOnce(Response.json({}, { status: 500 }));
      await act(async () => {
        await client.refetchQueries({ queryKey });
      });

      const retry = await screen.findByRole("button", {
        name: "Retry websites",
      });

      fetchMock.mockResolvedValueOnce(Response.json({ sites: [] }, { status }));
      retry.focus();
      fireEvent.click(retry);
      await waitFor(() => expect(retry.isConnected).toBe(false));
      expect(site.hasAttribute("disabled")).toBe(true);
      expect(document.activeElement).toBe(
        screen.getByRole("heading", { name: "New page" }),
      );
      client.clear();
    },
  );

  it.each([
    ["Website", "refused", "standard", "sites"],
    ["Website", "empty", "standard", "sites"],
    ["Website", "single", "standard", "sites"],
    ["Fund", "refused", "project", "funds"],
    ["Missionary", "refused", "missionary-giving", "missionaries"],
  ] as const)(
    "returns focus from %s to New page if a pending retry makes the picker unavailable (%s)",
    async (name, outcome, template, directory) => {
      fixture.search = `template=${template}`;

      const { client, fetchMock } = renderFlow(() =>
        Response.json({ [directory]: [{ id: "first" }] }),
      );

      const queryKey = [
        "web-studio",
        directory === "sites" ? "sites" : `admin-${directory}`,
      ];

      await waitFor(() => expect(client.isFetching()).toBe(0));
      const first = { id: SITE, label: "Site 1" };

      if (directory === "sites") {
        fetchMock.mockResolvedValueOnce(
          Response.json({ sites: [first, { id: "second", label: "Site 2" }] }),
        );
        await act(async () => {
          await client.refetchQueries({ queryKey });
        });
      }

      fetchMock.mockResolvedValueOnce(Response.json({}, { status: 500 }));
      await act(async () => {
        await client.refetchQueries({ queryKey });
      });

      const retry = await screen.findByRole("button", {
        name: `Retry ${directory === "sites" ? "websites" : directory}`,
      });

      const picker = screen.getByRole("combobox", { name });
      const pending = Promise.withResolvers<Response>();
      fetchMock.mockReturnValueOnce(pending.promise);
      retry.focus();
      fireEvent.click(retry);
      await waitFor(() =>
        expect(retry.getAttribute("aria-disabled")).toBe("true"),
      );
      expect(document.activeElement).toBe(retry);
      picker.focus();
      expect(document.activeElement).toBe(picker);
      pending.resolve(
        outcome === "refused"
          ? Response.json({}, { status: 403 })
          : Response.json({ sites: outcome === "single" ? [first] : [] }),
      );
      await waitFor(() => expect(retry.isConnected).toBe(false));
      expect(document.activeElement).toBe(
        screen.getByRole("heading", { name: "New page" }),
      );
      client.clear();
    },
  );

  it.each([
    ["Website", "refused", "standard", "sites"],
    ["Website", "empty", "standard", "sites"],
    ["Website", "single", "standard", "sites"],
    ["Fund", "refused", "project", "funds"],
    ["Missionary", "refused", "missionary-giving", "missionaries"],
  ] as const)(
    "closes an open %s popup and lands focus on New page if a pending retry makes the picker unavailable (%s)",
    async (name, outcome, template, directory) => {
      fixture.search = `template=${template}`;

      const { client, fetchMock } = renderFlow(() =>
        Response.json({ [directory]: [{ id: "first" }] }),
      );

      const queryKey = [
        "web-studio",
        directory === "sites" ? "sites" : `admin-${directory}`,
      ];

      await waitFor(() => expect(client.isFetching()).toBe(0));
      const first = { id: SITE, label: "Site 1" };

      if (directory === "sites") {
        fetchMock.mockResolvedValueOnce(
          Response.json({ sites: [first, { id: "second", label: "Site 2" }] }),
        );
        await act(async () => {
          await client.refetchQueries({ queryKey });
        });
      }

      fetchMock.mockResolvedValueOnce(Response.json({}, { status: 500 }));
      await act(async () => {
        await client.refetchQueries({ queryKey });
      });

      const retry = await screen.findByRole("button", {
        name: `Retry ${directory === "sites" ? "websites" : directory}`,
      });

      const picker = screen.getByRole("combobox", { name });

      fireEvent.click(picker);

      const initialSearch = await screen.findByRole("combobox", {
        name: `Search ${name.toLowerCase()}`,
      });

      fireEvent.keyDown(initialSearch, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(picker));

      const pending = Promise.withResolvers<Response>();
      fetchMock.mockReturnValueOnce(pending.promise);
      retry.focus();
      fireEvent.click(retry);
      await waitFor(() =>
        expect(retry.getAttribute("aria-disabled")).toBe("true"),
      );

      if (template === "standard") {
        screen.getByRole("textbox", { name: "Title" }).focus();
      }

      fireEvent.click(picker);

      const search = await screen.findByRole("combobox", {
        name: `Search ${name.toLowerCase()}`,
      });

      await waitFor(() => expect(document.activeElement).toBe(search));

      pending.resolve(
        outcome === "refused"
          ? Response.json({}, { status: 403 })
          : Response.json({ sites: outcome === "single" ? [first] : [] }),
      );

      await waitFor(() => expect(retry.isConnected).toBe(false));
      await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
      expect(
        screen.queryByRole("combobox", {
          name: `Search ${name.toLowerCase()}`,
        }),
      ).toBeNull();
      await waitFor(() =>
        expect(document.activeElement).toBe(
          screen.getByRole("heading", { name: "New page" }),
        ),
      );
      client.clear();
    },
  );

  it("drops a removed Site and removed Fund choice after refresh instead of submitting stale IDs", async () => {
    fixture.search = "template=standard";
    const { create, fetchMock, form, client } = renderFlow();
    const sitesKey = ["web-studio", "sites", "/api/cms"];
    await waitFor(() => expect(client.getQueryData(sitesKey)).toBeDefined());
    const first = { id: SITE, label: "Site 1" };
    fetchMock.mockResolvedValueOnce(
      Response.json({ sites: [first, { id: "second", label: "Site 2" }] }),
    );
    await act(async () => {
      await client.refetchQueries({ queryKey: sitesKey });
    });

    const sitePicker = await screen.findByRole("combobox", { name: "Website" });
    fireEvent.click(sitePicker);
    fireEvent.click(await screen.findByRole("option", { name: "Site 2" }));
    expect(sitePicker.textContent).toContain("Site 2");

    fetchMock.mockResolvedValueOnce(Response.json({ sites: [first] }));
    await act(async () => {
      await client.refetchQueries({ queryKey: sitesKey });
    });
    await waitFor(() =>
      expect(screen.queryByRole("combobox", { name: "Website" })).toBeNull(),
    );

    fireEvent.change(screen.getByRole("textbox", { name: "Title" }), {
      target: { value: "About us" },
    });
    await act(async () => {
      fireEvent.submit(form());
    });
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    const siteCall = create.mock.calls[0];
    assert.isDefined(siteCall);
    expect(JSON.parse(z.string().parse(siteCall[1]?.body))).toEqual({
      starterKey: "standard",
      family: "standard",
      site: SITE,
      title: "About us",
      slug: "about-us",
    });
    client.clear();
    cleanup();

    fixture.search = "template=project";

    const project = renderFlow(() =>
      Response.json({
        funds: [
          { id: "f-1", name: "Water Wells" },
          { id: "f-2", name: "Clinics" },
        ],
      }),
    );

    const fundPicker = screen.getByRole("combobox", { name: "Fund" });
    await waitFor(() =>
      expect(fundPicker.hasAttribute("disabled")).toBe(false),
    );
    fireEvent.click(fundPicker);
    fireEvent.click(await screen.findByRole("option", { name: "Clinics" }));
    expect(fundPicker.textContent).toContain("Clinics");

    project.fetchMock.mockResolvedValueOnce(
      Response.json({ funds: [{ id: "f-1", name: "Water Wells" }] }),
    );
    await act(async () => {
      await project.client.refetchQueries({
        queryKey: ["web-studio", "admin-funds"],
      });
    });
    await waitFor(() =>
      expect(fundPicker.textContent).toContain("Choose a fund"),
    );

    await act(async () => {
      fireEvent.submit(project.form());
    });
    expect(project.create).not.toHaveBeenCalled();
    expect(screen.getByText("Choose a fund.")).toBeTruthy();
    project.client.clear();
  });

  it("keeps the loaded missionary picker usable on a transient 500 refresh with an honest retained notice", async () => {
    fixture.search = "template=missionary-giving";

    const { client, fetchMock } = renderFlow(() =>
      Response.json({
        missionaries: [{ id: "m1", profile: { full_name: "Avery" } }],
      }),
    );

    const combo = await screen.findByRole("combobox", { name: "Missionary" });
    await waitFor(() => expect(combo.hasAttribute("disabled")).toBe(false));

    fetchMock.mockResolvedValueOnce(
      Response.json({ error: "Server error" }, { status: 500 }),
    );

    await act(async () => {
      await client.refetchQueries({
        queryKey: ["web-studio", "admin-missionaries"],
      });
    });

    await waitFor(() =>
      expect(
        screen.getByText(
          "Couldn't refresh the missionary directory. The choices shown may be out of date.",
        ),
      ).toBeTruthy(),
    );
    expect(combo.hasAttribute("disabled")).toBe(false);
    const retry = screen.getByRole("button", { name: "Retry missionaries" });
    const pending = Promise.withResolvers<Response>();
    fetchMock.mockReturnValueOnce(pending.promise);
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() =>
      expect(retry.getAttribute("aria-disabled")).toBe("true"),
    );
    const cancel = screen.getByRole("link", { name: "Cancel" });
    cancel.focus();
    pending.resolve(Response.json({ missionaries: [] }));
    await waitFor(() => expect(retry.isConnected).toBe(false));
    expect(document.activeElement).toBe(cancel);
    client.clear();
  });

  it.each([
    ["standard", "sites", "Retry websites", "heading", "New page"],
    [
      "missionary-giving",
      "admin-missionaries",
      "Retry missionaries",
      "combobox",
      "Missionary",
    ],
    ["project", "admin-funds", "Retry funds", "combobox", "Fund"],
  ])(
    "can retry only the failed %s directory even with a single Site",
    async (template, directory, label, role, name) => {
      fixture.search = `template=${template}`;

      const { client, fetchMock } = renderFlow(() =>
        Response.json({ missionaries: [], funds: [] }),
      );

      const queryKey = ["web-studio", directory];
      await waitFor(() =>
        expect(client.getQueriesData({ queryKey })[0]?.[1]).toBeDefined(),
      );
      await waitFor(() => expect(client.isFetching()).toBe(0));
      expect(screen.queryByRole("combobox", { name: "Website" })).toBeNull();
      fetchMock.mockResolvedValueOnce(
        Response.json({ error: "Offline" }, { status: 500 }),
      );
      await act(async () => {
        await client.refetchQueries({ queryKey });
      });
      const retry = await screen.findByRole("button", { name: label });
      expect(screen.getByText(/choices shown may be out of date/)).toBeTruthy();
      const pending = Promise.withResolvers<Response>();
      fetchMock.mockReturnValueOnce(pending.promise);
      retry.focus();
      fireEvent.click(retry);
      await waitFor(() =>
        expect(retry.getAttribute("aria-disabled")).toBe("true"),
      );
      expect(document.activeElement).toBe(retry);
      pending.resolve(Response.json({}, { status: 500 }));
      await waitFor(() =>
        expect(retry.getAttribute("aria-disabled")).not.toBe("true"),
      );
      expect(document.activeElement).toBe(retry);
      const before = fetchMock.mock.calls.length;
      fireEvent.click(retry);
      fireEvent.click(retry);
      await waitFor(() =>
        expect(
          screen.queryByText(/choices shown may be out of date/),
        ).toBeNull(),
      );
      expect(fetchMock).toHaveBeenCalledTimes(before + 1);
      expect(document.activeElement).toBe(screen.getByRole(role, { name }));
      client.clear();
    },
  );

  it("two quick presses of Retry funds cannot replace a pending refusal", async () => {
    fixture.search = "template=project";

    const { client, fetchMock } = renderFlow(() =>
      Response.json({ funds: [{ id: "f-1", name: "Water wells" }] }),
    );

    const fund = screen.getByRole("combobox", { name: "Fund" });
    await waitFor(() => expect(fund.hasAttribute("disabled")).toBe(false));
    fetchMock.mockResolvedValueOnce(Response.json({}, { status: 500 }));
    await act(async () => {
      await client.refetchQueries({ queryKey: ["web-studio", "admin-funds"] });
    });
    const retry = await screen.findByRole("button", { name: "Retry funds" });
    const before = fetchMock.mock.calls.length;
    const pending = Promise.withResolvers<Response>();
    fetchMock.mockReturnValueOnce(pending.promise);
    retry.focus();
    fireEvent.click(retry);
    fireEvent.click(retry);
    pending.resolve(Response.json({}, { status: 403 }));
    await waitFor(() => expect(retry.isConnected).toBe(false));
    expect(fund.hasAttribute("disabled")).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(before + 1);
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "New page" }),
    );
    client.clear();
  });

  it("retries a broken second page, retains the last complete fund list and withdraws it on refusal", async () => {
    fixture.search = "template=project";
    const client = getQueryClient();
    const previous = client.getDefaultOptions();
    const queryKey = ["web-studio", "admin-funds"];
    const first = "/api/admin/funds?limit=200&offset=0";
    const second = "/api/admin/funds?limit=200&offset=200";
    const funds = [{ id: "well", name: "Village well" }];

    const directory = vi.fn<(url: string) => Response>(() =>
      Response.json({ funds }),
    );

    client.clear();
    client.setDefaultOptions({
      ...previous,
      queries: { ...previous.queries, retryDelay: 0 },
    });

    try {
      renderFlow(directory, client);
      const picker = screen.getByRole("combobox", { name: "Fund" });
      await waitFor(() => expect(picker.hasAttribute("disabled")).toBe(false));
      expect(directory).toHaveBeenCalledExactlyOnceWith(first);

      const partial = Array.from({ length: 200 }, (_, i) => ({ id: `f-${i}` }));
      directory
        .mockClear()
        .mockImplementation((url) =>
          url === first
            ? Response.json({ funds: partial })
            : Response.json({ funds: [{ id: 42 }] }),
        );
      await act(async () => {
        await client.refetchQueries({ queryKey });
      });
      expect(directory.mock.calls.flat()).toEqual(
        Array.from({ length: 4 }, () => [first, second]).flat(),
      );
      expect(client.getQueryData(queryKey)).toEqual(funds);
      expect(picker.hasAttribute("disabled")).toBe(false);
      const retry = await screen.findByRole("button", { name: "Retry funds" });

      directory.mockClear().mockReturnValue(new Response("{", { status: 403 }));
      fireEvent.click(retry);
      await waitFor(() => expect(picker.hasAttribute("disabled")).toBe(true));
      expect(directory).toHaveBeenCalledExactlyOnceWith(first);
      expect(client.getQueryData(queryKey)).toBeUndefined();

      directory
        .mockClear()
        .mockReturnValue(new Response(null, { status: 503 }));
      await act(async () => {
        await client.refetchQueries({ queryKey });
      });
      expect(directory).toHaveBeenCalledTimes(4);
      expect(client.getQueryData(queryKey)).toBeUndefined();
      expect(picker.hasAttribute("disabled")).toBe(true);
      expect(screen.queryByRole("button", { name: "Retry funds" })).toBeNull();
    } finally {
      client.setDefaultOptions(previous);
      client.clear();
    }
  });

  it("withdraws refused Sites and missionary directory data so a later 500 never restores them", async () => {
    fixture.search = "template=missionary-giving";

    let sitesPhase: "ok" | "forbidden" | "transient" = "ok";
    let missionariesPhase: "ok" | "forbidden" | "transient" = "ok";

    const twoSites = [
      { id: SITE, label: "Site 1" },
      { id: "second", label: "Site 2" },
    ];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url === "/api/cms/web-studio/sites") {
          if (sitesPhase === "ok") {
            return Response.json({ sites: twoSites });
          }

          return Response.json(
            { error: sitesPhase === "forbidden" ? "Forbidden" : "Down" },
            { status: sitesPhase === "forbidden" ? 403 : 500 },
          );
        }

        if (url.startsWith("/api/admin/missionaries")) {
          if (missionariesPhase === "ok") {
            return Response.json({
              missionaries: [{ id: "m1", profile: { full_name: "Avery" } }],
            });
          }

          return Response.json(
            {
              error: missionariesPhase === "forbidden" ? "Forbidden" : "Down",
            },
            { status: missionariesPhase === "forbidden" ? 403 : 500 },
          );
        }

        return Response.json({});
      }),
    );

    const client = getQueryClient();
    const previousDefaults = client.getDefaultOptions();
    client.clear();
    client.setDefaultOptions({
      ...previousDefaults,
      queries: { ...previousDefaults.queries, retry: false },
    });

    try {
      render(
        <QueryProvider>
          <AppRouterContext value={router}>
            <PathnameContext value="/web-studio/pages/new-from-template">
              <SearchParamsContext
                value={new URLSearchParams("template=missionary-giving")}
              >
                <StudioStarterFamilies families={PAGE_FAMILIES}>
                  <StandardPageFromTemplateView />
                </StudioStarterFamilies>
              </SearchParamsContext>
            </PathnameContext>
          </AppRouterContext>
        </QueryProvider>,
      );

      const siteCombo = await screen.findByRole("combobox", {
        name: "Website",
      });

      const missionaryCombo = await screen.findByRole("combobox", {
        name: "Missionary",
      });

      await waitFor(() => {
        expect(siteCombo.hasAttribute("disabled")).toBe(false);
        expect(missionaryCombo.hasAttribute("disabled")).toBe(false);
      });

      missionariesPhase = "forbidden";
      sitesPhase = "forbidden";

      await act(async () => {
        await client.refetchQueries({
          queryKey: ["web-studio", "admin-missionaries"],
        });
        await client.refetchQueries({ queryKey: ["web-studio", "sites"] });
      });

      await waitFor(() => {
        expect(missionaryCombo.hasAttribute("disabled")).toBe(true);
        expect(siteCombo.hasAttribute("disabled")).toBe(true);
      });

      missionariesPhase = "transient";
      sitesPhase = "transient";

      await act(async () => {
        await client.refetchQueries({
          queryKey: ["web-studio", "admin-missionaries"],
        });
        await client.refetchQueries({ queryKey: ["web-studio", "sites"] });
      });

      await waitFor(() => {
        expect(missionaryCombo.hasAttribute("disabled")).toBe(true);
        expect(siteCombo.hasAttribute("disabled")).toBe(true);
      });
      expect(
        screen.queryByText(
          "Couldn't refresh the missionary directory. The choices shown may be out of date.",
        ),
      ).toBeNull();
      expect(
        screen.queryByText(
          "Couldn't refresh the websites. The choices shown may be out of date.",
        ),
      ).toBeNull();
    } finally {
      client.setDefaultOptions(previousDefaults);
      client.clear();
    }
  });

  it("lets a new ordinary page choose a parent, previews the full address, and posts parentPage", async () => {
    const aboutId = "7a1f3c2e-0d4b-4c8a-9e7f-1b2c3d4e5f61";
    fixture.search = "template=standard";

    const { create } = renderFlow((url) => {
      if (url.startsWith("/api/cms/pages?")) {
        return Response.json({
          docs: [
            {
              id: aboutId,
              title: "About",
              slug: "about",
              family: "standard",
              parentPage: null,
              updatedAt: "2026-12-01T00:00:00.000Z",
            },
          ],
          hasNextPage: false,
          nextPage: null,
        });
      }

      if (url.startsWith("/api/cms/web-studio/page-publication?")) {
        return Response.json({
          states: { [aboutId]: "public" },
          visibility: { [aboutId]: "shown" },
          paths: { [aboutId]: "/about" },
        });
      }

      return Response.json({});
    });

    const parentTrigger = await screen.findByRole("button", {
      name: "Where should this page go? Top level",
    });

    await waitFor(() => {
      expect(parentTrigger.hasAttribute("disabled")).toBe(false);
    });
    expect(parentTrigger.textContent).toContain("Top level");
    fireEvent.click(parentTrigger);

    const aboutOption = await screen.findByRole("option", { name: /About/ });
    fireEvent.click(aboutOption);
    expect(
      screen.getByRole("button", {
        name: "Where should this page go? About (/about)",
      }),
    ).toBe(parentTrigger);

    fireEvent.change(screen.getByLabelText(/^Title/), {
      target: { value: "Team" },
    });

    await expect(
      screen.findByText("Web address: /about/team"),
    ).resolves.toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Create draft" }));

    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    expect(
      JSON.parse(z.string().parse(create.mock.calls[0]?.[1]?.body)),
    ).toMatchObject({
      site: SITE,
      parentPage: aboutId,
      title: "Team",
      slug: "team",
    });
  });

  it("plans a new page’s address from the parent’s live path and warns when the parent is unpublished", async () => {
    const renamedId = "7a1f3c2e-0d4b-4c8a-9e7f-1b2c3d4e5f62";
    const draftParentId = "7a1f3c2e-0d4b-4c8a-9e7f-1b2c3d4e5f63";
    fixture.search = "template=standard";

    renderFlow((url) => {
      if (url.startsWith("/api/cms/pages?")) {
        return Response.json({
          docs: [
            {
              id: renamedId,
              title: "About us",
              slug: "who-we-are",
              family: "standard",
              parentPage: null,
              updatedAt: "2026-12-01T00:00:00.000Z",
            },
            {
              id: draftParentId,
              title: "Draft section",
              slug: "draft-section",
              family: "standard",
              parentPage: null,
              updatedAt: "2026-12-01T00:00:00.000Z",
            },
          ],
          hasNextPage: false,
          nextPage: null,
        });
      }

      if (url.startsWith("/api/cms/web-studio/page-publication?")) {
        return Response.json({
          states: {
            [renamedId]: "older_version_public",
            [draftParentId]: "editors_only",
          },
          visibility: { [renamedId]: "shown" },
          paths: { [renamedId]: "/about" },
        });
      }

      return Response.json({});
    });

    const parentTrigger = await screen.findByRole("button", {
      name: "Where should this page go? Top level",
    });

    await waitFor(() => {
      expect(parentTrigger.hasAttribute("disabled")).toBe(false);
    });

    fireEvent.click(parentTrigger);
    fireEvent.click(await screen.findByRole("option", { name: /About us/ }));
    expect(
      screen.getByRole("button", {
        name: "Where should this page go? About us (/who-we-are)",
      }),
    ).toBe(parentTrigger);

    fireEvent.change(screen.getByLabelText(/^Title/), {
      target: { value: "Team" },
    });

    await expect(
      screen.findByText("Web address: /about/team"),
    ).resolves.toBeTruthy();
    expect(screen.queryByText("Web address: /who-we-are/team")).toBeNull();

    fireEvent.click(parentTrigger);
    fireEvent.click(
      await screen.findByRole("option", { name: /Draft section/ }),
    );

    await expect(
      screen.findByText(
        "Publish “Draft section” first before publishing this page.",
      ),
    ).resolves.toBeTruthy();
  });
});

describe("New page from an open folder", () => {
  const CAMPAIGN = "aaaaaaaa-aaaa-4aaa-8aaa-000000000001";
  const YOUTH = "22222222-2222-4222-8222-222222222222";

  const bodySchema = z.object({
    title: z.string(),
    site: z.string(),
    folderId: z.string().optional(),
    expectedGeneration: z.guid().optional(),
  });

  async function openFromFolder() {
    const library = createLibraryServer({
      sites: [
        { id: SITE, label: "Main" },
        { id: YOUTH, label: "Youth" },
      ],
      folders: [{ id: CAMPAIGN, name: "Campaign", parentId: null }],
      pages: [],
    });

    fixture.search = `template=standard&folder=${CAMPAIGN}&site=${SITE}`;

    const { create, form, client } = renderFlow(undefined, undefined, library);
    onTestFinished(() => client.clear());

    const sent = () =>
      create.mock.calls.map(([, init]) =>
        bodySchema.parse(JSON.parse(z.string().parse(init?.body))),
      );

    create.mockImplementation(async () => {
      const wanted = sent().at(-1)?.folderId;

      return wanted === undefined ||
        library.folders.some(({ id }) => id === wanted)
        ? Response.json({ id: "page-9", collectionSlug: "pages" })
        : Response.json(
            { error: "That folder isn’t available on this website." },
            { status: 404 },
          );
    });
    await screen.findByText("This page will be in “Campaign”.");
    fireEvent.change(screen.getByRole("textbox", { name: "Title" }), {
      target: { value: "Spring Gala" },
    });

    const submit = async () => {
      const before = create.mock.calls.length;

      await act(async () => {
        fireEvent.submit(form());
      });
      await waitFor(() =>
        expect(create.mock.calls.length).toBeGreaterThan(before),
      );
    };

    return { create, library, sent, submit };
  }

  it("sends the same page to the same folder again after sign-in, even when the folder has gone from the list", async () => {
    const { create, library, submit } = await openFromFolder();

    const deliver = vi
      .fn<(request: Request) => Promise<Response>>()
      .mockResolvedValueOnce(webStudioRefusalResponse("no_session"))
      .mockResolvedValueOnce(
        Response.json({ id: SITE, collectionSlug: "pages" }),
      );

    create.mockImplementation(rememberedCreate(deliver));
    await submit();
    await screen.findByRole("button", { name: "Try again" });

    const choice = screen.getByRole("button", {
      name: "Don’t use the folder",
    });

    expect(choice.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(choice);
    expect(screen.getByText("This page will be in “Campaign”.")).toBeTruthy();
    library.folders.length = 0;
    await submit();
    await waitFor(() => expect(fixture.push).toHaveBeenCalledOnce());

    const [first, again] = deliver.mock.calls.map(([request]) => request);
    assert(first && again);
    const original = await first.text();

    expect(JSON.parse(original)).toMatchObject({
      site: SITE,
      folderId: CAMPAIGN,
    });
    await expect(again.text()).resolves.toBe(original);
    expect(again.headers.get("x-asym-web-studio-save-key")).toBe(
      first.headers.get("x-asym-web-studio-save-key"),
    );
  });

  it("says that a folder belongs to another website when the selected website is a different one", async () => {
    const library = createLibraryServer({
      sites: [{ id: YOUTH, label: "Youth" }],
      pages: [],
    });

    fixture.search = `template=standard&folder=${CAMPAIGN}&site=${SITE}`;

    const { create, fetchMock, form, client } = renderFlow(
      undefined,
      undefined,
      library,
    );

    onTestFinished(() => client.clear());
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([url]) =>
          url.startsWith("/api/cms/web-studio/folders?"),
        ),
      ).toBe(true),
    );
    await screen.findByText(
      "The folder belongs to another website, so this page won’t be in a folder.",
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Title" }), {
      target: { value: "Spring Gala" },
    });
    await act(async () => {
      fireEvent.submit(form());
    });
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    expect(
      screen.getByText(
        "The folder belongs to another website, so this page won’t be in a folder.",
      ),
    ).toBeTruthy();
    expect(
      bodySchema.parse(
        JSON.parse(z.string().parse(create.mock.calls[0]?.[1]?.body)),
      ),
    ).toEqual({ title: "Spring Gala", site: YOUTH });
  });

  const changedFolder = () =>
    Response.json(
      { code: "folder_generation_changed", error: "Check the folder again." },
      { status: 409 },
    );

  async function changeList(
    library: LibraryServer,
    change: "rename" | "move" | "other",
  ) {
    const archive = "aaaaaaaa-aaaa-4aaa-8aaa-000000000002";

    library.folders.push({
      id: archive,
      site: SITE,
      name: "Archive",
      parentId: null,
      revision: 1,
    });

    const response = await library.respond(
      new URL("http://localhost/folders"),
      {
        body: JSON.stringify({
          siteId: SITE,
          requestKey: crypto.randomUUID(),
          folderId: change === "other" ? archive : CAMPAIGN,
          expectedGeneration: library.generation(),
          expectedRevision: 1,
          ...(change === "move"
            ? { action: "moveFolder", targetParentId: archive }
            : { action: "rename", name: "Winter" }),
        }),
      },
    );

    expect(response.status).toBe(200);
  }

  it.each([
    ["changed folder", "button", "Create draft"],
    ["missing folder", "button", "Create draft"],
    ["lost connection", "button", "Create draft"],
    ["server refusal", "button", "Create draft"],
    ["unavailable list", "button", "Try again"],
    ["invalid slug", "textbox", "URL slug"],
    ["deliberate move", "textbox", "Title"],
  ] as const)(
    "keeps a keyboard landing after a refused draft (%s)",
    async (outcome, role, name) => {
      const { create, library } = await openFromFolder();
      onTestFinished(dropFocusLikeABrowser());
      const reply = Promise.withResolvers<Response>();
      create.mockReturnValueOnce(reply.promise);

      if (outcome === "changed folder") {
        await changeList(library, "rename");
      } else if (outcome === "missing folder") {
        library.folders.length = 0;
      } else if (outcome === "unavailable list") {
        library.control.intercept = () => Response.json({}, { status: 503 });
      }

      const button = screen.getByRole<HTMLButtonElement>("button", {
        name: "Create draft",
      });

      button.focus();
      fireEvent.click(button);
      await waitFor(() => expect(button.disabled).toBe(true));
      expect(document.activeElement).toBe(document.body);

      if (outcome === "deliberate move") {
        screen.getByRole("textbox", { name: "Title" }).focus();
      }

      if (outcome === "lost connection") {
        reply.reject(new TypeError("Connection closed"));
      } else if (outcome === "missing folder") {
        reply.resolve(
          Response.json({ error: "Folder missing" }, { status: 404 }),
        );
      } else if (
        outcome === "changed folder" ||
        outcome === "unavailable list"
      ) {
        reply.resolve(changedFolder());
      } else if (outcome === "invalid slug") {
        reply.resolve(
          Response.json(
            { fieldErrors: { slug: ["Slug taken"] } },
            { status: 400 },
          ),
        );
      } else {
        reply.resolve(Response.json({ error: "Busy" }, { status: 503 }));
      }

      await screen.findByRole("button", { name: "Create draft" });
      const next = await screen.findByRole(role, { name });
      expect(document.activeElement).toBe(next);
      expect(screen.getByDisplayValue("Spring Gala")).toBeTruthy();
    },
  );

  it.each(["Title", "URL slug"])(
    "moves the keyboard from %s to Try again when the answer to Enter is lost",
    async (name) => {
      const { create } = await openFromFolder();
      create.mockImplementation(
        rememberedCreate(() =>
          Promise.reject(new TypeError("Connection closed")),
        ),
      );

      const field = screen.getByRole("textbox", { name });
      const form = z.instanceof(HTMLFormElement).parse(field.closest("form"));
      field.focus();
      vi.useFakeTimers();

      try {
        fireEvent.submit(form);
        await act(() => vi.advanceTimersByTimeAsync(40_000));
        const retry = screen.getByRole("button", { name: "Try again" });
        expect(field.matches(":disabled")).toBe(true);
        expect(document.activeElement).toBe(retry);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("keeps focus on Cancel if the draft needs another try after sign-in", async () => {
    const { create } = await openFromFolder();
    onTestFinished(dropFocusLikeABrowser());
    const reply = Promise.withResolvers<Response>();
    create.mockImplementation(rememberedCreate(() => reply.promise));
    const button = screen.getByRole("button", { name: "Create draft" });
    const cancel = screen.getByRole("link", { name: "Cancel" });
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(document.activeElement).toBe(document.body));
    cancel.focus();
    reply.resolve(new Response(null, { status: 401 }));
    await screen.findByRole("button", { name: "Try again" });
    expect(document.activeElement).toBe(cancel);
  });

  it("retries a changed folder list once with the new generation for an unchanged path", async () => {
    const { create, library, sent, submit } = await openFromFolder();
    const before = library.generation();
    await changeList(library, "other");

    const deliver = vi
      .fn<(request: Request) => Promise<Response>>()
      .mockResolvedValueOnce(changedFolder())
      .mockResolvedValueOnce(
        Response.json({ id: SITE, collectionSlug: "pages" }),
      );

    create.mockImplementation(rememberedCreate(deliver));
    await submit();
    await waitFor(() => expect(fixture.push).toHaveBeenCalledOnce());
    expect(sent().map((body) => body.expectedGeneration)).toEqual([
      before,
      library.generation(),
    ]);
    expect(sent()[1]).toEqual({
      ...sent()[0],
      expectedGeneration: library.generation(),
    });
    expect(deliver).toHaveBeenCalledTimes(2);
  });

  it("stops after a second folder conflict, keeping the typed title", async () => {
    const { create, library, sent, submit } = await openFromFolder();
    await changeList(library, "other");

    create
      .mockResolvedValueOnce(changedFolder())
      .mockResolvedValueOnce(changedFolder());
    await submit();
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(fixture.push).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue("Spring Gala")).toBeTruthy();
    await submit();
    await waitFor(() => expect(fixture.push).toHaveBeenCalledOnce());
    expect(sent()).toHaveLength(3);
  });

  it.each([
    { change: "move", path: "Archive / Campaign" },
    { change: "rename", path: "Winter" },
  ] as const)(
    "shows the changed folder path before creating the draft after a $change",
    async ({ change, path }) => {
      const { create, library, sent, submit } = await openFromFolder();
      const before = library.generation();
      await changeList(library, change);
      create.mockResolvedValueOnce(changedFolder());
      await submit();
      await screen.findByText(`This page will be in “${path}”.`);
      expect(fixture.push).not.toHaveBeenCalled();
      expect(sent()).toHaveLength(1);
      expect(sent()[0]?.expectedGeneration).toBe(before);
      expect(screen.getByDisplayValue("Spring Gala")).toBeTruthy();
      await submit();
      await waitFor(() => expect(fixture.push).toHaveBeenCalledOnce());
      expect(sent()[1]).toEqual({
        title: "Spring Gala",
        site: SITE,
        folderId: CAMPAIGN,
        expectedGeneration: library.generation(),
      });
    },
  );

  const checkFailure =
    "Couldn’t check the folder. Try again or create this page without it.";

  it.each([
    ["available", "This page will be in “Campaign”.", "Don’t use the folder"],
    [
      "gone",
      "The folder is no longer there, so this page won’t be in a folder.",
      "Create draft",
    ],
    ["failed", checkFailure, "Try again"],
    ["focus moved", "This page will be in “Campaign”.", "Title"],
  ] as const)(
    "keeps focus through a folder retry when the result is %s",
    async (outcome, expected, nextName) => {
      const { create, library, submit } = await openFromFolder();

      library.control.intercept = () => Response.json({}, { status: 503 });
      create.mockResolvedValueOnce(changedFolder());
      await submit();
      const message = await screen.findByText(checkFailure);
      const status = message.closest('[role="status"]');
      const retry = screen.getByRole("button", { name: "Try again" });
      const reply = Promise.withResolvers<boolean>();

      library.control.intercept = async (_request, answer) => {
        await reply.promise;

        return outcome === "failed"
          ? Response.json({}, { status: 503 })
          : answer();
      };

      if (outcome === "gone") {
        library.folders.length = 0;
      }

      retry.focus();
      fireEvent.click(retry);
      await screen.findByText("Checking the folder…");
      expect(retry.isConnected).toBe(true);
      expect(retry.getAttribute("aria-disabled")).toBe("true");
      expect(document.activeElement).toBe(retry);
      const title = screen.getByRole("textbox", { name: "Title" });

      if (outcome === "focus moved") {
        title.focus();
      }

      reply.resolve(true);

      const result = await screen.findByText(expected);
      expect(result.closest('[role="status"]')).toBe(status);
      expect(retry.isConnected).toBe(outcome === "failed");

      const next =
        nextName === "Title"
          ? title
          : screen.getByRole("button", { name: nextName });

      expect(next.getAttribute("aria-disabled")).not.toBe("true");
      expect(document.activeElement).toBe(next);
    },
  );

  it("never submits an unversioned folder when the fresh list is unavailable", async () => {
    const { create, library, sent, submit } = await openFromFolder();
    library.control.intercept = () => Response.json({}, { status: 503 });
    create.mockResolvedValueOnce(changedFolder());
    await submit();
    await screen.findByText(
      "Couldn’t check the folder. Try again or create this page without it.",
    );
    const button = screen.getByRole("button", { name: "Create draft" });
    fireEvent.click(button);
    expect(sent()).toHaveLength(1);
    fireEvent.click(
      screen.getByRole("button", { name: "Don’t use the folder" }),
    );
    await submit();
    await waitFor(() => expect(fixture.push).toHaveBeenCalledOnce());
    expect(sent()[1]).toEqual({ title: "Spring Gala", site: SITE });
  });

  it("names the folder in one line and puts the page there", async () => {
    const { sent, submit, library } = await openFromFolder();

    await submit();
    expect(sent()).toEqual([
      {
        title: "Spring Gala",
        site: SITE,
        folderId: CAMPAIGN,
        expectedGeneration: library.generation(),
      },
    ]);
  });

  it("leaves the folder out when somebody asks for that", async () => {
    const { sent, submit } = await openFromFolder();

    const choice = screen.getByRole("button", {
      name: "Don’t use the folder",
    });

    choice.focus();
    fireEvent.click(choice);
    expect(screen.getByText("This page won’t be in a folder.")).toBeTruthy();
    expect(document.activeElement).toBe(choice);
    expect(choice.textContent).toBe("Use the folder");
    await submit();
    expect(sent()).toEqual([{ title: "Spring Gala", site: SITE }]);
  });

  it("does not send the folder of another website", async () => {
    const { sent, submit } = await openFromFolder();

    fireEvent.click(screen.getByRole("combobox", { name: "Website" }));
    fireEvent.click(await screen.findByRole("option", { name: "Youth" }));
    expect(
      screen.getByText(
        "“Campaign” belongs to another website, so this page won’t be in a folder.",
      ),
    ).toBeTruthy();
    await submit();
    expect(sent()).toEqual([{ title: "Spring Gala", site: YOUTH }]);
  });

  it("keeps the typed title when the folder is gone, and makes the page without it", async () => {
    const { library, sent, submit } = await openFromFolder();

    library.folders.length = 0;
    await submit();
    await screen.findByText(
      "The folder is no longer there, so this page won’t be in a folder.",
    );
    expect(
      screen.getByRole<HTMLInputElement>("textbox", { name: "Title" }).value,
    ).toBe("Spring Gala");
    expect(fixture.push).not.toHaveBeenCalled();
    await submit();
    expect(sent().map(({ folderId }) => folderId)).toEqual([
      CAMPAIGN,
      undefined,
    ]);
    await waitFor(() => expect(fixture.push).toHaveBeenCalledOnce());
  });
});
