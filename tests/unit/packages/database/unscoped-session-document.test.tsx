// @vitest-environment jsdom
import type { JSDOM } from "jsdom";
import { act, cleanup, render, screen } from "@testing-library/react";
import {
  Suspense,
  use,
  useId,
  useInsertionEffect,
  useLayoutEffect,
  useState,
} from "react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

declare const jsdom: JSDOM;

const reload = vi.fn();

const baseline = "original-session-signal";

function setSession(signal: string) {
  jsdom.cookieJar.setCookieSync(`asym-session=${signal}; path=/`, document.URL);
}

beforeEach(() => {
  vi.resetModules();
  reload.mockReset();
  vi.stubGlobal("location", {
    origin: document.location.origin,
    protocol: document.location.protocol,
    host: document.location.host,
    hostname: document.location.hostname,
    search: document.location.search,
    hash: document.location.hash,
    get href() {
      return document.location.href;
    },
    get pathname() {
      return document.location.pathname;
    },
    reload,
  });
  window.sessionStorage.clear();

  setSession(baseline);
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
  Reflect.deleteProperty(window, Symbol.for("asym.webStudio.documentFetch"));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  jsdom.cookieJar.setCookieSync(
    "asym-session=; max-age=0; path=/",
    document.URL,
  );
});

test("retires a document with no tenant on sign-out and refuses subsequent own-API sends", async () => {
  const { SessionDocument, readDocumentScopeForSend } =
    await import("../../../../packages/database/document-scope");

  render(
    <SessionDocument signal={baseline}>
      <p>Private chooser</p>
    </SessionDocument>,
  );
  expect(readDocumentScopeForSend().kind).toBe("unscoped");
  jsdom.cookieJar.setCookieSync(
    "asym-session=; max-age=0; path=/",
    document.URL,
  );
  act(() => {
    window.dispatchEvent(new Event("focus"));
  });
  expect(screen.queryByText("Private chooser")).toBeNull();
  expect(readDocumentScopeForSend().kind).toBe("retired");
  expect(reload).toHaveBeenCalledOnce();
});

test("rejects the server's stale session before showing the enrolment screen", async () => {
  setSession("another");

  const { SessionDocument, readDocumentScopeForSend } =
    await import("../../../../packages/database/document-scope");

  render(
    <SessionDocument signal={baseline}>
      <p>Authenticator setup</p>
    </SessionDocument>,
  );
  expect(screen.queryByText("Authenticator setup")).toBeNull();
  expect(readDocumentScopeForSend().kind).toBe("retired");
});

test("a signed-in person's static page also disappears after a session switch", async () => {
  const { ScopeReloadNotices } =
    await import("../../../../packages/ui/components/scope-reload-notices");

  render(
    <ScopeReloadNotices>
      <p>Switch account</p>
    </ScopeReloadNotices>,
  );
  expect(screen.getByText("Switch account")).toBeTruthy();
  setSession("another");
  act(() => {
    window.dispatchEvent(new Event("focus"));
  });
  expect(screen.queryByText("Switch account")).toBeNull();
});

test("withholds authority when a child initializes from a stale session", async () => {
  setSession("another");

  const { SessionDocument, useDocumentSessionGuard } =
    await import("../../../../packages/database/document-scope");

  const mounted = vi.fn<(blocked: boolean) => void>();

  function Checkout() {
    const isWithheld = useDocumentSessionGuard();

    const [blocked] = useState(isWithheld);

    useLayoutEffect(() => {
      mounted(blocked);
    }, [blocked]);

    return null;
  }

  render(
    <SessionDocument signal={baseline}>
      <Checkout />
    </SessionDocument>,
  );

  expect(mounted).toHaveBeenCalledWith(true);
  expect(mounted).not.toHaveBeenCalledWith(false);
});

test.each([
  { signal: baseline, outer: "browser", reads: true },
  { signal: "previous-session", outer: "browser", reads: false },
  { signal: baseline, outer: "server", reads: false },
])(
  "checkout reads saved payment data at initialization only for the live session ($signal, $outer first)",
  async ({ signal, outer, reads }) => {
    if (outer === "server") {
      setSession("");
    }

    const { BrowserSessionDocument, SessionDocument } =
      await import("../../../../packages/database/document-scope");

    const { CheckoutPageClient } =
      await import("../../../../apps/donor/app/(public)/(solid)/checkout/checkout-client");

    const fetcher = vi.fn(async () => Response.json({}));
    const shared = "asym.checkout.gift-key.v3:existing";

    localStorage.setItem(
      shared,
      JSON.stringify({ mode: "signed_in", owner: baseline }),
    );

    const storage = vi.spyOn(Storage.prototype, "getItem");
    const gifts = vi.spyOn(window.localStorage, "getItem");
    const mounted = vi.fn<(payment: boolean, gift: boolean) => void>();

    vi.stubGlobal("fetch", fetcher);

    function Checkout() {
      useLayoutEffect(() => {
        mounted(
          storage.mock.calls.some(
            ([key]) => key === "asym.checkout.gift-payment.v2",
          ),
          gifts.mock.calls.some(([key]) => key === shared),
        );
      }, []);

      return (
        <CheckoutPageClient
          surface="donor_account"
          link={{
            target: {
              kind: "fund",
              id: "11111111-1111-4111-8111-111111111111",
            },
            amountCents: 2500,
            monthly: false,
            coverFees: false,
            sourceSiteId: null,
            returnUrl: null,
          }}
          signedInUserId="donor"
          signedInEmail="donor@example.test"
          siteId={null}
          accountOrigin={null}
          websiteHost={null}
          websiteHomeName={null}
          accountLinks
          turnstileSiteKey=""
        />
      );
    }

    await act(async () => {
      render(
        outer === "server" ? (
          <SessionDocument signal={signal}>
            <BrowserSessionDocument>
              <Checkout />
            </BrowserSessionDocument>
          </SessionDocument>
        ) : (
          <BrowserSessionDocument>
            <SessionDocument signal={signal}>
              <Checkout />
            </SessionDocument>
          </BrowserSessionDocument>
        ),
      );
    });

    expect(mounted).toHaveBeenCalledExactlyOnceWith(reads, reads);
    expect(fetcher).toHaveBeenCalledTimes(reads ? 1 : 0);
  },
);

test.each([
  { boundary: "session", replace: false, conflict: true },
  { boundary: "scope", replace: false, conflict: true },
  { boundary: "session", replace: true, conflict: true },
  { boundary: "scope", replace: true, conflict: true },
  { boundary: "session", replace: true, conflict: false },
  { boundary: "scope", replace: true, conflict: false },
  { boundary: "nested", replace: false, conflict: true },
  { boundary: "nested", replace: false, conflict: false },
])(
  "outgoing $boundary cleanup respects session authority (replace=$replace, conflict=$conflict)",
  async ({ boundary, replace, conflict }) => {
    const { SessionDocument, DocumentScopeProvider } =
      await import("../../../../packages/database/document-scope");

    const { ownApiFetch } =
      await import("../../../../packages/database/own-api");

    window.history.replaceState(null, "", "/web-studio/collections/pages");

    const sent: Request[] = [];

    const fetcher = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        sent.push(
          new Request(
            input instanceof Request ? input : new URL(input, document.baseURI),
            init,
          ),
        );

        return Response.json({});
      },
    );

    const responses: Promise<Response>[] = [];

    vi.stubGlobal("fetch", fetcher);

    const { installWebStudioDocumentFetch } =
      await import("../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-document-fetch");

    installWebStudioDocumentFetch(window);

    function Outgoing() {
      useLayoutEffect(
        () => () => {
          const init = {
            headers: new Headers({ "x-test": "first" }),
            method: "POST",
            body: "first",
          };

          responses.push(
            ownApiFetch("/api/checkout/config", init),
            window.fetch("/web-studio/api/pages", init),
          );
          init.headers.set("next-action", "save");
          responses.push(window.fetch("/web-studio/collections/pages", init));
          init.headers.set("x-test", "late");
          init.body = "late";
          window.history.replaceState(null, "", "/outside");
        },
        [],
      );

      return null;
    }

    function page(next: boolean) {
      const signal = next && conflict ? "another" : baseline;
      const key = next && replace ? "next" : "first";
      const content = next ? <p>Next</p> : <Outgoing />;

      if (boundary === "nested") {
        return (
          <SessionDocument signal={baseline}>
            {next ? (
              <SessionDocument signal={signal}>{content}</SessionDocument>
            ) : (
              content
            )}
          </SessionDocument>
        );
      }

      return boundary === "scope" ? (
        <SessionDocument signal={baseline}>
          <DocumentScopeProvider
            key={key}
            scope={{
              userId: "user",
              tenantId: "tenant",
              assignmentId: "assignment",
              addressPrefix: "/web-studio",
              generation: 7,
              sessionSignal: signal,
            }}
          >
            {content}
          </DocumentScopeProvider>
        </SessionDocument>
      ) : (
        <SessionDocument key={key} signal={signal}>
          {content}
        </SessionDocument>
      );
    }

    const view = render(page(false));

    await act(async () => view.rerender(page(true)));
    expect(
      (await Promise.all(responses)).map((response) => response.status),
    ).toEqual(conflict ? [401, 401, 401] : [200, 200, 200]);
    expect(fetcher).toHaveBeenCalledTimes(conflict ? 0 : 3);

    for (const request of sent) {
      const headers = request.headers;

      const action =
        new URL(request.url).pathname === "/web-studio/collections/pages";

      expect(headers.get("next-action")).toBe(action ? "save" : null);
      expect(headers.get("x-test")).toBe("first");
      await expect(request.text()).resolves.toBe("first");

      const prefix = action ? "x-asym-web-studio-" : "x-asym-";
      const scoped = boundary === "scope";

      expect(headers.get(`${prefix}tenant`)).toBe(scoped ? "tenant" : null);
      expect(headers.get(`${prefix}assignment`)).toBe(
        scoped ? "assignment" : null,
      );
      expect(
        headers.get(
          action ? "x-asym-web-studio-generation" : "x-asym-scope-generation",
        ),
      ).toBe(scoped ? "7" : null);
    }
  },
);

test("retirement before dispatch cancels every queued document request", async () => {
  const { SessionDocument, retireDocumentScope } =
    await import("../../../../packages/database/document-scope");

  const { ownApiFetch } = await import("../../../../packages/database/own-api");

  const { installWebStudioDocumentFetch } =
    await import("../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-document-fetch");

  const fetcher = vi.fn(async () => Response.json({}));

  vi.stubGlobal("fetch", fetcher);
  window.history.replaceState(null, "", "/web-studio/collections/pages");
  installWebStudioDocumentFetch(window);

  render(<SessionDocument signal={baseline}>Active page</SessionDocument>);

  const responses = [
    ownApiFetch("/api/checkout/config"),
    window.fetch("/web-studio/api/pages"),
    window.fetch("/web-studio/collections/pages", {
      method: "POST",
      headers: { "next-action": "save" },
    }),
  ];

  await act(async () => {
    await Promise.resolve();
    retireDocumentScope();
  });

  expect(fetcher).not.toHaveBeenCalled();
  expect(
    (await Promise.all(responses)).map((response) => response.status),
  ).toEqual([401, 401, 401]);
});

test("a stale inner session blocks even the first insertion and layout sends", async () => {
  const { BrowserSessionDocument, SessionDocument } =
    await import("../../../../packages/database/document-scope");

  const { ownApiFetch } = await import("../../../../packages/database/own-api");

  const fetcher = vi.fn(async () => Response.json({}));
  const responses: Promise<Response>[] = [];
  const previous = "asym.checkout.gift-key.v3:previous";
  const live = "asym.checkout.gift-key.v3:live";
  const saved = JSON.stringify({ mode: "signed_in", owner: baseline });

  localStorage.setItem(
    previous,
    JSON.stringify({ mode: "signed_in", owner: "previous-session" }),
  );
  localStorage.setItem(live, saved);

  vi.stubGlobal("fetch", fetcher);

  function SendOnMount() {
    useInsertionEffect(() => {
      responses.push(ownApiFetch("/api/checkout/config"));
    }, []);
    useLayoutEffect(() => {
      responses.push(ownApiFetch("/api/checkout/config"));
    }, []);

    return null;
  }

  render(
    <BrowserSessionDocument>
      <SessionDocument signal="previous-session">
        <SendOnMount />
      </SessionDocument>
    </BrowserSessionDocument>,
  );

  expect(
    (await Promise.all(responses)).map((response) => response.status),
  ).toEqual([401, 401]);
  expect(fetcher).not.toHaveBeenCalled();
  expect(localStorage.getItem(previous)).toBeNull();
  expect(localStorage.getItem(live)).toBe(saved);
});

test("remounting for the live person cannot adopt a new session or revive a retired document", async () => {
  const { SessionDocument, readDocumentScopeForSend } =
    await import("../../../../packages/database/document-scope");

  const first = render(
    <SessionDocument signal={baseline}>First</SessionDocument>,
  );

  first.unmount();
  setSession("another");

  const next = render(<SessionDocument signal="another">Next</SessionDocument>);

  expect(screen.queryByText("Next")).toBeNull();
  expect(readDocumentScopeForSend().kind).toBe("retired");
  next.unmount();
  setSession(baseline);
  render(<SessionDocument signal={baseline}>First</SessionDocument>);
  expect(screen.queryByText("First")).toBeNull();
  expect(readDocumentScopeForSend().kind).toBe("retired");
});

test("a browser-only binding preserves the server tree's hydration IDs", async () => {
  const { BrowserSessionDocument } =
    await import("../../../../packages/database/document-scope");

  function Field() {
    return <div id={useId()} />;
  }

  setSession("");

  const html = renderToString(
    <BrowserSessionDocument>
      <Field />
    </BrowserSessionDocument>,
  );

  const container = document.createElement("div");
  const errors = vi.spyOn(console, "error");

  setSession(baseline);
  container.innerHTML = html;
  document.body.append(container);
  render(
    <BrowserSessionDocument>
      <Field />
    </BrowserSessionDocument>,
    { container, hydrate: true },
  );

  expect(errors).not.toHaveBeenCalled();
  expect(container.innerHTML).toBe(html);
});

test("a suspended page that never commits cannot retire the active document", async () => {
  const { SessionDocument, readDocumentScopeForSend } =
    await import("../../../../packages/database/document-scope");

  const pending = new Promise<never>(() => {});

  function SuspendedPage() {
    return use(pending);
  }

  const view = render(null);

  await act(async () => {
    view.rerender(
      <Suspense fallback={<p>Loading</p>}>
        <SessionDocument signal="previous-session">
          <SuspendedPage />
        </SessionDocument>
      </Suspense>,
    );
  });

  expect(screen.getByText("Loading")).toBeTruthy();

  await act(async () => {
    view.rerender(
      <SessionDocument signal={baseline}>Live page</SessionDocument>,
    );
  });
  expect(readDocumentScopeForSend().kind).toBe("unscoped");
  expect(screen.getByText("Live page")).toBeTruthy();
  expect(reload).not.toHaveBeenCalled();
});

test.each([
  { signal: null, expected: "retired" },
  { signal: undefined, expected: "unscoped" },
])(
  "a missing server signal and an unreadable one remain distinct ($signal)",
  async ({ signal, expected }) => {
    const { SessionDocument, readDocumentScopeForSend } =
      await import("../../../../packages/database/document-scope");

    render(<SessionDocument signal={signal}>Page</SessionDocument>);
    expect(readDocumentScopeForSend().kind).toBe(expected);
    setSession("another");
    await act(async () => {
      expect(readDocumentScopeForSend().kind).toBe("retired");
    });
  },
);

test.each([
  { signal: baseline, scopeSignal: "previous-session" },
  { signal: null, scopeSignal: baseline },
])(
  "a scope from a different session never initializes its children or fixes the document's tenant ($signal)",
  async ({ signal, scopeSignal }) => {
    const {
      SessionDocument,
      DocumentScopeProvider,
      isDocumentScopeFixed,
      readDocumentScopeForSend,
    } = await import("../../../../packages/database/document-scope");

    const initialize = vi.fn(() => "Private page");

    function Page() {
      const [title] = useState(initialize);

      return <p>{title}</p>;
    }

    await act(async () => {
      render(
        <SessionDocument signal={signal}>
          <DocumentScopeProvider
            scope={{
              userId: "previous-user",
              tenantId: "previous-tenant",
              assignmentId: "previous-assignment",
              addressPrefix: "/previous-tenant",
              sessionSignal: scopeSignal,
            }}
          >
            <Page />
          </DocumentScopeProvider>
        </SessionDocument>,
      );
    });

    expect(initialize).not.toHaveBeenCalled();
    expect(isDocumentScopeFixed()).toBe(false);
    expect(readDocumentScopeForSend().kind).toBe("retired");
  },
);

test("an invalid request still rejects the promise when the document owns a session", async () => {
  const { SessionDocument } =
    await import("../../../../packages/database/document-scope");

  const { ownApiFetch } = await import("../../../../packages/database/own-api");

  render(<SessionDocument signal={baseline}>Live</SessionDocument>);

  await expect(
    ownApiFetch("/api/checkout/config", { method: "GET", body: "invalid" }),
  ).rejects.toThrow(TypeError);
});
