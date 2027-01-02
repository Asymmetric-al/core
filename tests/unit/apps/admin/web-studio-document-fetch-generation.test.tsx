// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";

import { act, cleanup, render, renderHook } from "@testing-library/react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { webStudioRefusalResponse } from "../../../../apps/admin/src/cms/auth/web-studio-refusal";

const TA = "00000000-0000-0000-0000-000000000001";
const USER = "00000000-0000-4000-8000-0000000000c1";
const ROW = "00000000-0000-4000-8000-0000000000a1";
const CLAIM = "x-asym-scope-generation";
const FUNCTION_CLAIM = "x-asym-web-studio-generation";

const sent: { url: string; headers: Headers }[] = [];
const ORIGINAL_FETCH = window.fetch;

function underlyingFetch() {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : input.toString();

    sent.push({
      url,
      headers: new Headers(
        input instanceof Request ? input.headers : init?.headers,
      ),
    });

    return new Response("{}", { status: 200 });
  });
}

function forgetInstall() {
  Reflect.deleteProperty(window, Symbol.for("asym.webStudio.documentFetch"));
}

async function openStudio(
  generation: number | undefined,
  webStudioSiteId?: string,
  fetch = underlyingFetch(),
) {
  vi.resetModules();
  forgetInstall();
  window.fetch = fetch;

  const { DocumentScopeProvider, SessionDocument } =
    await import("../../../../packages/database/document-scope");

  const { WEB_STUDIO_SEGMENT } =
    await import("../../../../packages/auth/web-studio");

  const { installWebStudioDocumentFetch } =
    await import("../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-document-fetch");

  render(
    <DocumentScopeProvider
      scope={{
        userId: USER,
        tenantId: TA,
        assignmentId: ROW,
        addressPrefix: "",
        ...(webStudioSiteId === undefined ? undefined : { webStudioSiteId }),
        ...(generation === undefined ? undefined : { generation }),
      }}
      segment={WEB_STUDIO_SEGMENT}
    >
      <SessionDocument signal={null}>
        <p>Studio</p>
      </SessionDocument>
    </DocumentScopeProvider>,
  );
  installWebStudioDocumentFetch(window);
}

beforeEach(() => {
  sent.length = 0;
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  forgetInstall();
  window.fetch = ORIGINAL_FETCH;
});

describe("on: the Web Studio document sends the name's generation", () => {
  beforeEach(() => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
    vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
    window.history.replaceState(
      null,
      "",
      "/admin/web-studio/collections/pages",
    );
  });

  const preference =
    "/admin/web-studio/api/payload-preferences/collection-pages-1";

  it("lets the form finish a save after a preference read lost its connection", async () => {
    const fetch = underlyingFetch();
    fetch.mockRejectedValueOnce(new TypeError("Offline"));
    fetch.mockResolvedValueOnce(new Response('{"value":'));
    fetch.mockResolvedValueOnce(Response.json({ value: { collapsed: true } }));
    await openStudio(7, "first", fetch);

    for (const url of [preference, `${preference}?depth=0`]) {
      const unavailable = await window.fetch(url);
      expect(unavailable.status).toBe(200);
      await expect(unavailable.json()).resolves.toEqual({ errors: [] });
    }

    const restored = await window.fetch(preference);
    await expect(restored.json()).resolves.toEqual({
      value: { collapsed: true },
    });
  });

  it("asks the person about a refused preference read, and passes on failed writes, pins and unrelated reads", async () => {
    const fetch = underlyingFetch();

    const refused = Response.json(
      { errors: [] },
      {
        status: 409,
        headers: { "x-asym-web-studio-refusal": "scope_mismatch" },
      },
    );

    fetch.mockResolvedValueOnce(refused);
    fetch.mockRejectedValue(new TypeError("Offline"));
    await openStudio(7, "first", fetch);

    const { useWebStudioRefusalNotice } =
      await import("../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-refusal-notice");

    const notice = renderHook(() => useWebStudioRefusalNotice());
    const answer = await act(() => window.fetch(preference));
    await expect(answer.json()).resolves.toEqual({ errors: [] });
    expect(notice.result.current).toBe("scope_mismatch");

    await expect(window.fetch(preference, { method: "POST" })).rejects.toThrow(
      "Offline",
    );
    await expect(
      window.fetch(
        "/admin/web-studio/api/payload-preferences/pinned-documents",
      ),
    ).rejects.toThrow("Offline");
    await expect(window.fetch("/admin/web-studio/api/pages")).rejects.toThrow(
      "Offline",
    );
    await expect(
      window.fetch("/admin/web-studio/api/pages/1/payload-preferences/key"),
    ).rejects.toThrow("Offline");
  });

  it("never confirms the former website's create on the new website", async () => {
    await openStudio(7, "first");

    const { sendDocumentCreate } =
      await import("../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-document-create");

    const delivered: { key: string | null; body: string }[] = [];

    const submit = (webStudioSiteId: string) =>
      sendDocumentCreate({
        request: new Request(
          "https://admin.example.org/web-studio/api/navigation",
          {
            method: "POST",
            body: JSON.stringify({ site: webStudioSiteId }),
          },
        ),
        location: window.location,
        scope: {
          userId: USER,
          tenantId: TA,
          assignmentId: ROW,
          addressPrefix: "",
          webStudioSiteId,
        },
        send: async (request) => {
          delivered.push({
            key: request.headers.get("x-asym-web-studio-save-key"),
            body: await request.text(),
          });

          return webStudioRefusalResponse("no_session");
        },
        refused: () => new Response(null, { status: 409 }),
      });

    await submit("first");
    await submit("second");
    expect(delivered.map(({ body }) => body)).toEqual([
      JSON.stringify({ site: "first" }),
      JSON.stringify({ site: "second" }),
    ]);
    expect(delivered[0]?.key).toBeTruthy();
    expect(delivered[1]?.key).not.toBe(delivered[0]?.key);
  });

  it("drops a queued save for a different website even on the same assignment", async () => {
    await openStudio(7, "second");

    const { sendDocumentSave } =
      await import("../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-document-save");

    const send = vi.fn(async () => new Response("{}"));

    const answer = await sendDocumentSave(
      { key: "pages/one", autosave: false },
      {
        request: new Request(
          "https://admin.example.org/web-studio/api/pages/one",
          { method: "PATCH", body: "{}" },
        ),
        scope: {
          userId: USER,
          tenantId: TA,
          assignmentId: ROW,
          addressPrefix: "",
          webStudioSiteId: "first",
        },
        sentText: null,
        send,
        onAccepted: () => undefined,
        withoutMessage: (response) => response,
      },
    );

    expect(send).not.toHaveBeenCalled();
    expect(answer.status).toBe(409);
  });

  it.each(["chosen-website", undefined])(
    "sends only the document's website (%s) on REST and server functions",
    async (website) => {
      await openStudio(7, website);
      const claim = "x-asym-web-studio-site";
      const headers = { [claim]: "other-website" };
      await window.fetch("/admin/web-studio/api/pages", { headers });

      await window.fetch("/admin/web-studio/collections/pages/1", {
        method: "POST",
        headers: { ...headers, "next-action": "act1" },
      });

      await window.fetch("/admin/web-studio/api/pages/1", {
        method: "PATCH",
        headers,
      });

      await window.fetch("/admin/api/profile");
      await window.fetch("https://other.example/web-studio/api/pages");

      expect(sent.map((call) => call.headers.get(claim))).toEqual([
        website ?? null,
        website ?? null,
        website ?? null,
        null,
        null,
      ]);
    },
  );

  it("sends 7 on a REST call, replacing a caller's 6 (base: none sent, the caller's kept)", async () => {
    await openStudio(7);
    await window.fetch("/admin/web-studio/api/pages?limit=10", {
      headers: { [CLAIM]: "6" },
    });
    await window.fetch("/admin/web-studio/api/pages/1", { method: "PATCH" });
    expect(sent.map(({ headers }) => headers.get(CLAIM))).toEqual(["7", "7"]);
    const sent1 = sent[0];
    assert.isDefined(sent1);
    expect(sent1.headers.get("x-asym-tenant")).toBe(TA);
    const sent2 = sent[0];
    assert.isDefined(sent2);
    expect(sent2.headers.get("x-asym-assignment")).toBe(ROW);
  });

  it("sends 7 on a server function under Web Studio's own name, replacing a caller's 6 (base: none sent)", async () => {
    await openStudio(7);
    await window.fetch("/admin/web-studio/collections/pages/1", {
      method: "POST",
      headers: { "next-action": "act1", [FUNCTION_CLAIM]: "6" },
    });
    expect(sent).toHaveLength(1);
    const sent3 = sent[0];
    assert.isDefined(sent3);
    expect(sent3.headers.get(FUNCTION_CLAIM)).toBe("7");
    const sent4 = sent[0];
    assert.isDefined(sent4);
    expect(sent4.headers.get("x-asym-web-studio-tenant")).toBe(TA);
  });
});

describe("the release of an edit lock leaves with the page (AL-2671 FR-183)", () => {
  const LOCKS = "/web-studio/api/payload-locked-documents";

  const callServer = async () =>
    await window.fetch("/web-studio/collections/pages/1", {
      method: "POST",
      headers: { "next-action": "act1" },
    });

  const release = async () =>
    await window.fetch(`${LOCKS}?where[user.value][equals]=1`, {
      keepalive: true,
      method: "DELETE",
    });

  const numbersSent = () =>
    sent.map(({ headers }) => ({
      call: headers.get("x-asym-web-studio-editor-call"),
      left: headers.get("x-asym-web-studio-editor-left"),
    }));

  beforeEach(() => {
    window.history.replaceState(null, "", "/web-studio/collections/pages/1");
  });

  it("is on its way, with the document's own headers, before the caller goes on", async () => {
    await openStudio(7);

    const answered = window.fetch(`${LOCKS}?where[user.value][equals]=1`, {
      keepalive: true,
      method: "DELETE",
    });

    expect(
      sent.map(({ headers, url }) => ({
        assignment: headers.get("x-asym-assignment"),
        generation: headers.get(CLAIM),
        tenant: headers.get("x-asym-tenant"),
        url,
      })),
    ).toEqual([
      {
        assignment: ROW,
        generation: "7",
        tenant: TA,
        url: `${LOCKS}?where[user.value][equals]=1`,
      },
    ]);
    await answered;
  });

  it("counts after every server function this page sent before it, so the server can tell them apart", async () => {
    await openStudio(7);
    await callServer();
    await release();
    await callServer();

    const calls = numbersSent();
    const page = calls[0]?.call?.split(":")[0];
    expect(page).toMatch(/^[\da-f-]{36}$/);
    expect(calls).toEqual([
      { call: `${page}:1`, left: null },
      { call: null, left: `${page}:2` },
      { call: `${page}:3`, left: null },
    ]);
  });

  it.each([
    [
      "places a server function a closing page still sends before its release",
      false,
      0,
    ],
    ["counts on for a page the browser may bring back", true, 3],
  ])("%s", async (_case, persisted, order) => {
    await openStudio(7);
    await callServer();
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted }));
    await release();
    await callServer();

    const calls = numbersSent();
    const page = calls[0]?.call?.split(":")[0];
    expect(calls).toEqual([
      { call: `${page}:1`, left: null },
      { call: null, left: `${page}:2` },
      { call: `${page}:${order}`, left: null },
    ]);
  });

  it.each([
    ["one lock by its id", `${LOCKS}/1`, { keepalive: true, method: "DELETE" }],
    ["a release that need not outlive the page", LOCKS, { method: "DELETE" }],
    ["a change of a lock", LOCKS, { keepalive: true, method: "PATCH" }],
    [
      "another collection",
      "/web-studio/api/media",
      { keepalive: true, method: "DELETE" },
    ],
  ])("still waits for the session check with %s", async (_case, url, init) => {
    await openStudio(7);
    const answered = window.fetch(url, init);
    expect(sent).toEqual([]);
    await answered;
    expect(sent).toHaveLength(1);
  });
});

describe("off: nothing is read or sent (guard)", () => {
  it("adds no generation to a REST call or a server function", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");
    vi.stubEnv("CORE_APP_BASE_PATH", "");
    window.history.replaceState(null, "", "/web-studio/collections/pages");
    await openStudio(undefined);
    await window.fetch("/web-studio/api/pages/1", { method: "PATCH" });
    await window.fetch("/web-studio/collections/pages/1", {
      method: "POST",
      headers: { "next-action": "act1" },
    });
    expect(sent).toHaveLength(2);
    const sent5 = sent[0];
    assert.isDefined(sent5);
    expect(sent5.headers.has(CLAIM)).toBe(false);
    const sent6 = sent[1];
    assert.isDefined(sent6);
    expect(sent6.headers.has(FUNCTION_CLAIM)).toBe(false);
  });
});

describe("the stock API view's link to the REST address", () => {
  async function marker(generation: number | undefined) {
    vi.resetModules();
    window.fetch = underlyingFetch();

    const { WebStudioDocument } =
      await import("../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-document");

    const { container } = render(
      <WebStudioDocument
        scope={{
          userId: USER,
          tenantId: TA,
          assignmentId: ROW,
          addressPrefix: "",
          ...(generation === undefined ? undefined : { generation }),
        }}
        organization={{
          name: "Alpha Mission",
          canSwitch: false,
          missionControlHref: "/",
        }}
      >
        <p>Studio</p>
      </WebStudioDocument>,
    );

    return container.querySelector("[data-web-studio-scope]");
  }

  it("is not offered with the switch on: the document is marked, and the stylesheet hides the link there (base: offered)", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
    vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
    window.history.replaceState(
      null,
      "",
      "/admin/web-studio/collections/pages/1/api",
    );
    expect((await marker(7))?.getAttribute("data-web-studio-generation")).toBe(
      "7",
    );

    const css = readFileSync(
      path.join(
        process.cwd(),
        "apps/admin/src/cms-ui/web-studio/shell/studio-stock-views.css",
      ),
      "utf-8",
    ).replaceAll(/\s+/g, " ");

    expect(css).toContain(
      ":root:has([data-web-studio-generation]) .query-inspector__api-url-open-button { display: none; }",
    );
  });

  it("is offered with the switch off: no mark (guard)", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");
    window.history.replaceState(
      null,
      "",
      "/web-studio/collections/pages/1/api",
    );
    expect(
      (await marker(undefined))?.hasAttribute("data-web-studio-generation"),
    ).toBe(false);
  });
});
