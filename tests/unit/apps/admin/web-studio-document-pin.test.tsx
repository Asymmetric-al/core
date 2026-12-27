// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, onTestFinished, assert, expect, test, vi } from "vitest";

import {
  holdDocumentUpdate,
  readPinnedPost,
} from "./web-studio-pinned-preference";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { DocumentPinToggle } from "../../../../apps/admin/src/cms-ui/web-studio/collections/shared/document-workspace/document-pin-toggle";
import { TooltipProvider } from "../../../../packages/ui/components/shadcn/tooltip";

import { ConfigProvider } from "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js";
import { createClientConfig } from "../../../../apps/admin/node_modules/payload/dist/index.js";
import { dashboardRequest } from "./web-studio-dashboard-payload";

const { payload, i18n } = await dashboardRequest();

const config = createClientConfig({
  config: payload.config,
  i18n,
  importMap: {},
  user: true,
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function setup(
  stored: { id: string | number; collectionSlug: string }[],
  save?: Promise<void>,
) {
  let items = stored;

  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    expect(url).toBe("/api/payload-preferences/pinned-documents");
    expect(["GET", "POST"]).toContain(init?.method ?? "GET");

    if (init?.method === "POST") {
      await save;
      items = readPinnedPost(init).value.items;

      return Response.json({});
    }

    return Response.json({ value: { items } });
  });

  vi.stubGlobal("fetch", fetchMock);
  onTestFinished(() => {
    expect(
      fetchMock.mock.settledResults.filter(
        (result) => result.type === "rejected",
      ),
    ).toEqual([]);
  });

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  render(
    <QueryClientProvider client={client}>
      <ConfigProvider
        config={{
          ...config,
          serverURL: "",
          routes: { ...config.routes, api: "/api", admin: "/web-studio" },
        }}
      >
        <TooltipProvider>
          <DocumentPinToggle collectionSlug="pages" documentId={7} />
        </TooltipProvider>
      </ConfigProvider>
    </QueryClientProvider>,
  );

  return { client, fetchMock, items: () => items };
}

test("pins the open document in Payload's pinned-documents preference", async () => {
  const { items } = setup([{ id: "m9", collectionSlug: "media" }]);
  const toggle = screen.getByRole("button", { name: "Pin to Studio home" });
  await waitFor(() => expect(toggle.hasAttribute("disabled")).toBe(false));
  expect(toggle.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(toggle);
  await waitFor(() =>
    expect(items()).toEqual([
      // Stored with Payload's own id type, newest first, like its widget.
      { id: 7, collectionSlug: "pages" },
      { id: "m9", collectionSlug: "media" },
    ]),
  );
  await waitFor(() => expect(toggle.getAttribute("aria-pressed")).toBe("true"));
});

test("unpins a document that is already pinned", async () => {
  const { items } = setup([{ id: 7, collectionSlug: "pages" }]);
  const toggle = screen.getByRole("button", { name: "Pin to Studio home" });
  await waitFor(() => expect(toggle.getAttribute("aria-pressed")).toBe("true"));
  fireEvent.click(toggle);
  await waitFor(() => expect(items()).toEqual([]));
  await waitFor(() =>
    expect(toggle.getAttribute("aria-pressed")).toBe("false"),
  );
});

test("keeps focus on the toggle while the pin saves", async () => {
  const save = holdDocumentUpdate();
  const { fetchMock, items } = setup([], save.promise);
  const toggle = screen.getByRole("button", { name: "Pin to Studio home" });
  await waitFor(() => expect(toggle.hasAttribute("disabled")).toBe(false));
  toggle.focus();
  fireEvent.click(toggle);
  await waitFor(() =>
    expect(toggle.getAttribute("aria-disabled")).toBe("true"),
  );
  expect(toggle.hasAttribute("disabled")).toBe(false);
  expect(document.activeElement).toBe(toggle);
  // A second press while saving does nothing.
  fireEvent.click(toggle);

  await act(async () => save.resolve());
  await waitFor(() => expect(toggle.getAttribute("aria-pressed")).toBe("true"));
  expect(items()).toEqual([{ id: 7, collectionSlug: "pages" }]);
  expect(
    fetchMock.mock.calls.filter(([, init]) => init?.method === "POST"),
  ).toHaveLength(1);
  expect(toggle.getAttribute("aria-disabled")).not.toBe("true");
  expect(document.activeElement).toBe(toggle);
});

test("stays usable on a transient 500 refresh failure over cached pins (no blocking hint)", async () => {
  const fetchMock = vi.fn(async (url: string) => {
    expect(url).toBe("/api/payload-preferences/pinned-documents");

    return Response.json(
      { error: "Server error" },
      { status: 500, statusText: "Server error" },
    );
  });

  vi.stubGlobal("fetch", fetchMock);

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  client.setQueryData(
    [
      "web-studio",
      "pinned-documents",
      "/api/payload-preferences/pinned-documents",
    ],
    [{ id: 7, collectionSlug: "pages" }],
  );

  render(
    <QueryClientProvider client={client}>
      <ConfigProvider
        config={{
          ...config,
          serverURL: "",
          routes: { ...config.routes, api: "/api", admin: "/web-studio" },
        }}
      >
        <TooltipProvider>
          <DocumentPinToggle collectionSlug="pages" documentId={7} />
        </TooltipProvider>
      </ConfigProvider>
    </QueryClientProvider>,
  );

  const toggle = await screen.findByRole("button", {
    name: "Pin to Studio home",
  });

  expect(toggle.getAttribute("aria-pressed")).toBe("true");

  await act(async () => {
    await client.refetchQueries({
      queryKey: ["web-studio", "pinned-documents"],
    });
  });

  expect(toggle.hasAttribute("disabled")).toBe(false);
  expect(toggle.getAttribute("aria-pressed")).toBe("true");
  await screen.findByText(/pins may be out of date/i);
  const retry = screen.getByRole("button", { name: "Retry pins" });
  const pending = Promise.withResolvers<Response>();
  fetchMock.mockReturnValueOnce(pending.promise);
  retry.focus();
  fireEvent.click(retry);
  await waitFor(() => expect(retry.getAttribute("aria-disabled")).toBe("true"));
  expect(document.activeElement).toBe(retry);
  pending.resolve(Response.json({}, { status: 500 }));
  await waitFor(() =>
    expect(retry.getAttribute("aria-disabled")).not.toBe("true"),
  );
  expect(document.activeElement).toBe(retry);

  const before = fetchMock.mock.calls.length;
  fetchMock.mockResolvedValueOnce(Response.json({ value: { items: [] } }));
  fireEvent.click(retry);
  await waitFor(() =>
    expect(toggle.getAttribute("aria-pressed")).toBe("false"),
  );
  expect(fetchMock).toHaveBeenCalledTimes(before + 1);
  expect(screen.queryByText(/pins may be out of date/i)).toBeNull();
  expect(document.activeElement).toBe(toggle);
});

async function renderPinsRetry() {
  const { client, fetchMock } = setup([{ id: 7, collectionSlug: "pages" }]);
  const toggle = screen.getByRole("button", { name: "Pin to Studio home" });
  await waitFor(() => expect(toggle.getAttribute("aria-pressed")).toBe("true"));
  fetchMock.mockResolvedValueOnce(Response.json({}, { status: 500 }));
  await act(async () => {
    await client.refetchQueries({
      queryKey: ["web-studio", "pinned-documents"],
    });
  });
  const retry = await screen.findByRole("button", { name: "Retry pins" });

  return { fetchMock, retry, toggle };
}

test("two quick presses of Retry pins cannot replace a pending refusal", async () => {
  const { fetchMock, retry, toggle } = await renderPinsRetry();
  const before = fetchMock.mock.calls.length;
  const pending = Promise.withResolvers<Response>();
  fetchMock.mockReturnValueOnce(pending.promise);
  retry.focus();
  fireEvent.click(retry);
  fireEvent.click(retry);
  pending.resolve(Response.json({}, { status: 403 }));
  await waitFor(() => expect(retry.isConnected).toBe(false));
  expect(toggle.hasAttribute("disabled")).toBe(true);
  expect(fetchMock).toHaveBeenCalledTimes(before + 1);
});

test("leaves focus where the user moved it while pins retried", async () => {
  const { fetchMock, retry } = await renderPinsRetry();
  const pending = Promise.withResolvers<Response>();
  fetchMock.mockReturnValueOnce(pending.promise);
  retry.focus();
  fireEvent.click(retry);
  await waitFor(() => expect(retry.getAttribute("aria-disabled")).toBe("true"));
  render(<button type="button">Elsewhere</button>);
  const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
  elsewhere.focus();
  pending.resolve(Response.json({ value: { items: [] } }));
  await waitFor(() => expect(retry.isConnected).toBe(false));
  expect(document.activeElement).toBe(elsewhere);
});

test("disables the toggle and shows the unavailable hint on a 403 refusal", async () => {
  const fetchMock = vi.fn(async (url: string) => {
    expect(url).toBe("/api/payload-preferences/pinned-documents");

    return Response.json({ error: "Forbidden" }, { status: 403 });
  });

  vi.stubGlobal("fetch", fetchMock);

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  render(
    <QueryClientProvider client={client}>
      <ConfigProvider
        config={{
          ...config,
          serverURL: "",
          routes: { ...config.routes, api: "/api", admin: "/web-studio" },
        }}
      >
        <TooltipProvider>
          <DocumentPinToggle collectionSlug="pages" documentId={7} />
        </TooltipProvider>
      </ConfigProvider>
    </QueryClientProvider>,
  );

  const toggle = await screen.findByRole("button", {
    name: "Pin to Studio home",
  });

  await waitFor(() => expect(toggle.hasAttribute("disabled")).toBe(true));
});

test("sends Payload only each pinned document's id and collection", async () => {
  const { fetchMock } = setup([{ id: "m9", collectionSlug: "media" }]);
  const toggle = screen.getByRole("button", { name: "Pin to Studio home" });
  await waitFor(() => expect(toggle.hasAttribute("disabled")).toBe(false));
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle.getAttribute("aria-pressed")).toBe("true"));

  const posts = fetchMock.mock.calls.filter(
    ([, init]) => init?.method === "POST",
  );

  expect(posts).toHaveLength(1);

  const post = posts[0];
  assert.isDefined(post);

  const init = post[1];
  assert.isDefined(init);

  const body = readPinnedPost(init);

  expect(Object.keys(body)).toEqual(["value"]);
  expect(Object.keys(body.value)).toEqual(["items"]);

  for (const item of body.value.items) {
    expect(Object.keys(item).sort()).toEqual(["collectionSlug", "id"]);
  }
});
