// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { StudioSiteField } from "../../../../apps/admin/src/cms-ui/web-studio/sites/StudioSiteField";

const SITE = "6a1f3c2e-0d4b-4c8a-9e7f-1b2c3d4e5f60";
const OTHER_SITE = "7b2e4d3f-1e5c-4d9b-8f80-2c3d4e5f6071";

const form = vi.hoisted(() => ({
  setValue: vi.fn<(value: unknown) => void>(),
  value: "" as string | undefined,
  document: { collectionSlug: "pages", id: "page" },
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2671: The Site field reads one value from Payload's document form. Mounting that form would need Payload's server functions and a live document.
vi.mock(
  "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js")
    >()),
    useDocumentInfo: () => form.document,
    useConfig: () => ({
      config: { routes: { api: "/web-studio/api" }, serverURL: "" },
    }),
    useField: () => ({
      path: "site",
      setValue: form.setValue,
      showError: false,
      value: form.value,
      initialValue: form.value,
    }),
  }),
);

afterEach(() => {
  form.document = { collectionSlug: "pages", id: "page" };
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function renderField(value: string | undefined, answer: () => Response) {
  form.value = value;

  const fetchMock = vi.fn<
    (url: string, init?: RequestInit) => Promise<Response>
  >(async () => answer());

  vi.stubGlobal("fetch", fetchMock);

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  const view = render(
    <QueryClientProvider client={client}>
      <StudioSiteField
        field={{
          name: "site",
          label: "Website",
          relationTo: "site-presentations",
          required: true,
        }}
        path="site"
      />
    </QueryClientProvider>,
  );

  const settled = () =>
    waitFor(() => {
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(client.isFetching()).toBe(0);
    });

  return { view, fetchMock, settled };
}

const sites =
  (...list: { id: string; label: string }[]) =>
  () =>
    Response.json({ sites: list });

describe("the Site of a page or menu in its document form", () => {
  it("shows the saved website of a menu without offering to move it to a different website", async () => {
    form.document = { collectionSlug: "navigation", id: "menu" };

    const { view } = renderField(
      SITE,
      sites({ id: SITE, label: "Site 1" }, { id: OTHER_SITE, label: "Site 2" }),
    );

    await waitFor(() => {
      expect(view.container.textContent).toContain("Site 1");
    });
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(form.setValue).not.toHaveBeenCalled();
  });

  it("shows nothing when the organization has one Site, and leaves the stored Site alone", async () => {
    const { view, fetchMock, settled } = renderField(
      SITE,
      sites({ id: SITE, label: "Site 1" }),
    );

    expect(view.container.textContent).toBe("");
    await settled();
    expect(view.container.innerHTML).toBe("");
    expect(form.setValue).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "/web-studio/api/web-studio/sites",
    );
  });

  it("names each of several Sites by its web address or number, never by ID", async () => {
    const { view } = renderField(
      SITE,
      sites(
        { id: SITE, label: "give.example.org" },
        { id: OTHER_SITE, label: "Site 2" },
      ),
    );

    const select = await screen.findByRole("combobox", { name: /^Website/ });
    expect(view.container.textContent).toContain("give.example.org");
    expect(view.container.textContent).not.toContain(SITE);
    fireEvent.keyDown(select, { key: "ArrowDown", keyCode: 40 });
    const options = await screen.findAllByRole("option");
    expect(options.map(({ textContent }) => textContent)).toEqual([
      "give.example.org",
      "Site 2",
    ]);
    fireEvent.click(screen.getByRole("option", { name: "Site 2" }));
    expect(form.setValue).toHaveBeenCalledExactlyOnceWith(OTHER_SITE);
  });

  it("offers the only Site when the document has none yet", async () => {
    renderField(undefined, sites({ id: SITE, label: "Site 1" }));
    await expect(
      screen.findByRole("combobox", { name: /^Website/ }),
    ).resolves.toBeTruthy();
  });

  it("says when the Sites did not load, without showing an ID", async () => {
    const { view } = renderField(SITE, () =>
      Response.json({}, { status: 503 }),
    );

    await expect(
      screen.findByText("Websites didn't load. Reload the page to try again."),
    ).resolves.toBeTruthy();
    expect(view.container.textContent).not.toContain(SITE);
  });

  it("says why nothing can be chosen when the organization has no Site yet (AL-1343)", async () => {
    renderField(undefined, sites());

    await expect(
      screen.findByText(
        "This organization has no website in Web Studio yet, so this cannot be saved.",
      ),
    ).resolves.toBeTruthy();
  });

  it("shows no ID for a Site the list does not hold", async () => {
    const { view } = renderField(
      OTHER_SITE,
      sites({ id: SITE, label: "Site 1" }),
    );

    await screen.findByRole("combobox", { name: /^Website/ });
    expect(view.container.textContent).not.toContain(OTHER_SITE);
  });
});
