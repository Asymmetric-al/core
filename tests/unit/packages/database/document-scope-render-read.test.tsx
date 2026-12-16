// @vitest-environment jsdom
import type { JSDOM } from "jsdom";
import { act, cleanup, render, screen } from "@testing-library/react";
import { useState, useSyncExternalStore } from "react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

declare const jsdom: JSDOM;

vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();

  return { ...react, useSyncExternalStore: vi.fn(react.useSyncExternalStore) };
});

const reloadDocument = vi.fn();

const TENANT = "00000000-0000-0000-0000-000000000001";
const SIGNAL_A = "session-a-signal-000001";

const SCOPE = {
  userId: "00000000-0000-4000-8000-0000000000a1",
  tenantId: TENANT,
  assignmentId: "00000000-0000-4000-8000-000000000101",
  addressPrefix: `/${TENANT}`,
  sessionSignal: SIGNAL_A,
};

const SIGNAL = "asym-session";

function signalFor(value: string | null) {
  jsdom.cookieJar.setCookieSync(`${SIGNAL}=; max-age=0; path=/`, document.URL);

  if (value !== null) {
    jsdom.cookieJar.setCookieSync(`${SIGNAL}=${value}; path=/`, document.URL);
  }
}

const fetchMock = vi.fn(async () => Response.json({}));
let errors: unknown[][] = [];

beforeEach(() => {
  vi.mocked(useSyncExternalStore).mockClear();
  reloadDocument.mockReset();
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
    reload: reloadDocument,
  });
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  window.sessionStorage.clear();
  window.history.replaceState(null, "", `${SCOPE.addressPrefix}/gifts`);
  errors = [];
  vi.spyOn(console, "error").mockImplementation((...args) => {
    errors.push(args);
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  signalFor(null);
  window.history.replaceState(null, "", "/");
});

describe("AL-2671 N6 PR 1 addendum 2, E1: a render only reads the document's scope", () => {
  it.each([
    { signal: "stays cleared", restored: false },
    { signal: "is restored before the microtask", restored: true },
  ])(
    "a render withholds the scope without notifying listeners, then the document gives way when the signal $signal",
    async ({ restored }) => {
      signalFor(SIGNAL_A);
      vi.resetModules();
      const mod = await import("../../../../packages/database/document-scope");
      const reads: unknown[] = [];
      const hookReads: unknown[] = [];
      let rerender: () => void = () => undefined;

      function GiftsReadingTheScope() {
        const [, setTick] = useState(0);
        rerender = () => setTick((tick) => tick + 1);
        reads.push(mod.getDocumentScope());
        hookReads.push([mod.useDocumentScope(), mod.useFixedDocumentScope()]);

        return <p>gifts of the first person</p>;
      }

      render(
        <mod.DocumentScopeProvider scope={SCOPE}>
          <GiftsReadingTheScope />
        </mod.DocumentScopeProvider>,
      );
      expect(reads.at(-1)).toEqual(SCOPE);
      expect(screen.getByText("gifts of the first person")).toBeTruthy();

      const firstCall = vi.mocked(useSyncExternalStore).mock.calls[0];
      assert.isDefined(firstCall);
      const [subscribe] = firstCall;
      const listener = vi.fn<() => void>();
      const unsubscribe = subscribe(listener);
      signalFor(null);
      act(rerender);
      expect(reads.at(-1)).toBeNull();
      expect.soft(hookReads.at(-1)).toEqual([null, null]);
      expect(listener).not.toHaveBeenCalled();

      if (restored) {
        signalFor(SIGNAL_A);
      }

      await act(async () => {
        await Promise.resolve();
      });
      expect(listener).toHaveBeenCalledOnce();
      unsubscribe();

      expect(
        errors.some((args) =>
          String(args[0]).includes("Cannot update a component"),
        ),
      ).toBe(false);
      expect(reads.at(-1)).toBeNull();
      expect(mod.getDocumentScope()).toBeNull();
      expect(screen.queryByText("gifts of the first person")).toBeNull();
      expect(reloadDocument).toHaveBeenCalledOnce();
    },
  );

  it("withholds the observed scope from another read and an own-API send before the microtask runs", async () => {
    signalFor(SIGNAL_A);
    vi.resetModules();
    const mod = await import("../../../../packages/database/document-scope");

    const { ownApiFetch } =
      await import("../../../../packages/database/own-api");

    render(
      <mod.DocumentScopeProvider scope={SCOPE}>
        gifts
      </mod.DocumentScopeProvider>,
    );

    await act(async () => {
      signalFor(null);
      expect(mod.getDocumentScope()).toBeNull();
      signalFor(SIGNAL_A);
      expect.soft(mod.getDocumentScope()).toBeNull();
      const response = ownApiFetch("/api/donor/portal");
      expect.soft(fetchMock).not.toHaveBeenCalled();
      expect((await response).headers.get("x-asym-scope-refused")).toBe(
        "retired",
      );
    });
    expect(reloadDocument).toHaveBeenCalledOnce();
  });

  it("a request about to be sent after a sign-out elsewhere is still never sent (JR1)", async () => {
    signalFor(SIGNAL_A);
    vi.resetModules();
    const mod = await import("../../../../packages/database/document-scope");
    const ownApi = await import("../../../../packages/database/own-api");
    render(
      <mod.DocumentScopeProvider scope={SCOPE}>
        <p>gifts of the first person</p>
      </mod.DocumentScopeProvider>,
    );
    signalFor(null);
    let response: Response | undefined;
    await act(async () => {
      response = await ownApi.ownApiFetch("/api/donor/portal");
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(response?.status).toBe(401);
    expect(response?.headers.get("x-asym-scope-refused")).toBe("retired");
  });
});
