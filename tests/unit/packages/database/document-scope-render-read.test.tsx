// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const reloadDocument = vi.hoisted(() => vi.fn());
vi.mock(
  "../../../../packages/database/document-reload",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    reloadDocument,
    loadDocument: vi.fn(),
  }),
);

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
  document.cookie = `${SIGNAL}=; max-age=0; path=/`;
  if (value !== null) document.cookie = `${SIGNAL}=${value}; path=/`;
}

const fetchMock = vi.fn(async () => Response.json({}));
let errors: unknown[][] = [];

beforeEach(() => {
  reloadDocument.mockReset();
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
  it("a render that reads the scope after a sign-out elsewhere changes nothing while it renders, and the document then gives way", async () => {
    signalFor(SIGNAL_A);
    vi.resetModules();
    const mod = await import("../../../../packages/database/document-scope");
    const reads: unknown[] = [];
    let rerender: () => void = () => undefined;

    function GiftsReadingTheScope() {
      const [, setTick] = useState(0);
      rerender = () => setTick((tick) => tick + 1);
      reads.push(mod.getDocumentScope());
      return <p>gifts of the first person</p>;
    }

    render(
      <mod.DocumentScopeProvider scope={SCOPE}>
        <GiftsReadingTheScope />
      </mod.DocumentScopeProvider>,
    );
    expect(reads.at(-1)).toEqual(SCOPE);
    expect(screen.getByText("gifts of the first person")).toBeTruthy();

    signalFor(null);
    await act(async () => {
      rerender();
    });

    expect(
      errors.some((args) => /Cannot update a component/.test(String(args[0]))),
    ).toBe(false);
    expect(reads.at(-1)).toBeNull();
    expect(mod.getDocumentScope()).toBeNull();
    expect(screen.queryByText("gifts of the first person")).toBeNull();
    expect(reloadDocument).toHaveBeenCalledTimes(1);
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
