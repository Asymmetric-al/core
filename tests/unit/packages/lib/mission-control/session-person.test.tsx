// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

import { browserSessionCookiePolicy } from "../../../../../packages/database/session-cookie";
import { DOCUMENT_RELOAD_CLAIM_KEYS } from "../../../../../packages/database/document-reload-claim";
import type { PropsWithChildren } from "react";

/**
 * Council on the joined release, JB1 (a): Mission Control's client context
 * must not keep the person it was rendered for when the browser's session
 * becomes someone else's (another tab signed in as another person). It drops
 * that person and retires the document's scope, which reloads the document
 * once through the shared bounded claim (JB2).
 */

const failures: unknown[] = [];
let session = Promise.withResolvers<Response>();

const FIRST = "00000000-0000-4000-9000-0000000000a1";
const SECOND = "00000000-0000-4000-9000-0000000000b2";

async function renderMissionControl(bindDocument = true, role = "admin") {
  const { createMCBootstrapState } =
    await import("../../../../../packages/lib/mission-control/bootstrap");

  const { MCProvider, useMC } =
    await import("../../../../../packages/lib/mission-control/context");

  const { SessionDocument, readDocumentScopeForSend } =
    await import("../../../../../packages/database/document-scope");

  const writes = vi.spyOn(Storage.prototype, "setItem");

  const claims = () =>
    writes.mock.calls.filter(
      ([key]) => key === DOCUMENT_RELOAD_CLAIM_KEYS.refused,
    );

  if (bindDocument) {
    const { claimDocumentReload } =
      await import("../../../../../packages/database/document-reload-claim");

    assert.isTrue(claimDocumentReload("refused"));
    writes.mockClear();
    const addedToWindow = vi.spyOn(window, "addEventListener");
    const addedToDocument = vi.spyOn(document, "addEventListener");
    render(<SessionDocument signal={null}>{null}</SessionDocument>);

    const watchers = addedToWindow.mock.calls.filter(
      ([type]) => type === "focus" || type === "pageshow",
    );

    const visibility = addedToDocument.mock.calls.filter(
      ([type]) => type === "visibilitychange",
    );

    addedToWindow.mockRestore();
    addedToDocument.mockRestore();
    onTestFinished(() => {
      for (const [type, listener, options] of watchers) {
        window.removeEventListener(type, listener, options);
      }

      for (const [type, listener, options] of visibility) {
        document.removeEventListener(type, listener, options);
      }
    });
  }

  const initialState = createMCBootstrapState({
    userId: FIRST,
    tenantId: "00000000-0000-0000-0000-000000000001",
    email: "first@example.test",
    firstName: "First",
    lastName: "Person",
    role,
    capabilities: ["care.access", "people.manage_members"],
    canManageMembers: true,
    currentMembershipId: "00000000-0000-4000-9000-0000000000m1",
    tenant: null,
  });

  const wrapper = ({ children }: PropsWithChildren) => (
    <MCProvider initialState={initialState}>{children}</MCProvider>
  );

  const hook = renderHook(() => useMC(), { wrapper });

  return { ...hook, claims, readDocumentScopeForSend };
}

async function publishState(user: { id: string } | null) {
  await act(async () => {
    session.resolve(
      user
        ? Response.json({ user: { ...user, email: null } })
        : Response.json({ user: null }, { status: 401 }),
    );
    await session.promise;
  });
}

function signalName() {
  const policy = browserSessionCookiePolicy();

  if (!policy) {
    throw new Error("Missing session cookie policy");
  }

  return policy.signalName;
}

beforeEach(() => {
  vi.resetModules();
  session = Promise.withResolvers<Response>();
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      try {
        const request =
          input instanceof Request
            ? input
            : new Request(new URL(input, window.location.href), init);

        assert.equal(
          request.url,
          new URL("/api/auth/session", window.location.href).href,
        );
        assert.equal(request.method, "GET");
      } catch (error) {
        failures.push(error);
        throw error;
      }

      return await session.promise;
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  sessionStorage.removeItem(DOCUMENT_RELOAD_CLAIM_KEYS.refused);
  assert.deepEqual(failures.splice(0), []);
});

describe("Mission Control when the session's person changes", () => {
  it("keeps the person while the session is theirs", async () => {
    const { result, claims, readDocumentScopeForSend } =
      await renderMissionControl();

    await publishState({ id: FIRST });

    expect(result.current.user?.id).toBe(FIRST);
    expect(result.current.capabilities).toEqual([
      "care.access",
      "people.manage_members",
    ]);
    expect(result.current.canManageMembers).toBe(true);
    expect(result.current.currentMembershipId).toBe(
      "00000000-0000-4000-9000-0000000000m1",
    );
    expect(readDocumentScopeForSend().kind).toBe("unscoped");
    expect(claims()).toHaveLength(0);
  });

  it("drops the first person, clears capabilities, and retires the document's scope when another person's session arrives", async () => {
    const { result, claims, readDocumentScopeForSend } =
      await renderMissionControl();

    expect(result.current.user?.id).toBe(FIRST);

    await publishState({ id: SECOND });

    expect(result.current.user).toBeNull();
    expect(result.current.capabilities).toEqual([]);
    expect(result.current.canManageMembers).toBe(false);
    expect(result.current.currentMembershipId).toBeNull();
    expect(readDocumentScopeForSend().kind).toBe("retired");
    expect(claims()).toHaveLength(1);
    expect(screen.getByRole("status").textContent).toBe(
      "This page could not load again.",
    );
  });

  it("clears capabilities when an active browser session signs out", async () => {
    const { result } = await renderMissionControl(false);

    await publishState({ id: FIRST });
    expect(result.current.capabilities).toEqual([
      "care.access",
      "people.manage_members",
    ]);

    session = Promise.withResolvers<Response>();
    vi.spyOn(document, "cookie", "get").mockReturnValue(
      `${signalName()}=signed-out`,
    );
    window.dispatchEvent(new Event("focus"));
    await publishState(null);

    expect(result.current.user).toBeNull();
    expect(result.current.capabilities).toEqual([]);
    expect(result.current.canManageMembers).toBe(false);
    expect(result.current.currentMembershipId).toBeNull();
  });

  it("preserves server-bootstrapped capabilities when no browser session existed (httpOnly E2E bypass)", async () => {
    const { result } = await renderMissionControl(false);

    await publishState(null);

    expect(result.current.user).toBeNull();
    expect(result.current.capabilities).toEqual([
      "care.access",
      "people.manage_members",
    ]);
    expect(result.current.canManageMembers).toBe(true);
    expect(result.current.currentMembershipId).toBe(
      "00000000-0000-4000-9000-0000000000m1",
    );
  });
});

type SessionAnswer = typeof session;

const unavailable = (answer: SessionAnswer) =>
  answer.resolve(Response.json({ user: null }, { status: 503 }));

const UNREAD: [string, (answer: SessionAnswer) => void][] = [
  ["is a 503", unavailable],
  [
    "is a 429",
    (answer) => answer.resolve(Response.json({ user: null }, { status: 429 })),
  ],
  [
    "is cut off",
    (answer) => answer.resolve(new Response('{"user":', { status: 200 })),
  ],
  [
    "is lost with the connection",
    (answer) => answer.reject(new TypeError("Failed to fetch")),
  ],
];

async function answerSession(give: (answer: SessionAnswer) => void) {
  await act(async () => {
    give(session);
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
}

describe("the shell when a session answer could not be read (FR-172)", () => {
  it.each(UNREAD)(
    "keeps the person, role and rights the server gave it when the answer %s",
    async (_answer, give) => {
      const { result, claims, readDocumentScopeForSend } =
        await renderMissionControl(true, "staff");

      const before = result.current;
      expect(before.user?.id).toBe(FIRST);
      expect(before.role).toBe("staff");

      await answerSession(give);

      expect(result.current).toEqual(before);
      expect(readDocumentScopeForSend().kind).toBe("unscoped");
      expect(claims()).toHaveLength(0);
    },
  );

  it.each([401, 403])("drops the person on a refusal (%i)", async (status) => {
    const { result } = await renderMissionControl(false);

    await answerSession((answer) =>
      answer.resolve(Response.json({ user: null }, { status })),
    );

    expect(result.current.user).toBeNull();
  });

  it("still retires the document when the session changed and its answer could not be read", async () => {
    const { claims, readDocumentScopeForSend } = await renderMissionControl();
    await publishState({ id: FIRST });

    session = Promise.withResolvers<Response>();
    vi.spyOn(document, "cookie", "get").mockReturnValue(
      `${signalName()}=changed`,
    );
    window.dispatchEvent(new Event("focus"));
    await answerSession(unavailable);

    expect(readDocumentScopeForSend().kind).toBe("retired");
    expect(claims()).toHaveLength(1);
  });

  it.each([
    ["nobody", null, null, ["care.access", "people.manage_members"]],
    ["another person", { id: SECOND }, null, []],
    [
      "the same person",
      { id: FIRST },
      FIRST,
      ["care.access", "people.manage_members"],
    ],
  ])(
    "asks again when the browser's session changes, and then follows an answer that names %s",
    async (_person, user, shown, capabilities) => {
      const { result } = await renderMissionControl(false);
      await answerSession(unavailable);
      expect(result.current.user?.id).toBe(FIRST);

      session = Promise.withResolvers<Response>();
      vi.spyOn(document, "cookie", "get").mockReturnValue(
        `${signalName()}=changed`,
      );
      window.dispatchEvent(new Event("focus"));
      await publishState(user);

      expect(result.current.user?.id ?? null).toBe(shown);
      expect(result.current.capabilities).toEqual(capabilities);
    },
  );
});

describe("what a page loaded and its person typed when the first session answer comes late (FR-172)", () => {
  async function typeBeforeTheAnswer() {
    const { MCProvider, useMC } =
      await import("../../../../../packages/lib/mission-control/context");

    const { createMCBootstrapState } =
      await import("../../../../../packages/lib/mission-control/bootstrap");

    const { SessionDocument } =
      await import("../../../../../packages/database/document-scope");

    const { getQueryClient, QueryProvider } =
      await import("../../../../../packages/database/providers");

    const { useQuery } =
      await import("../../../../../packages/database/node_modules/@tanstack/react-query/build/modern/index.js");

    const load = vi
      .fn<() => Promise<string>>()
      .mockResolvedValueOnce("Quinn Reed")
      .mockReturnValue(Promise.withResolvers<string>().promise);

    const late = Promise.withResolvers<string>();

    function Page() {
      const { user } = useMC();

      const person = useQuery({ queryKey: ["person"], queryFn: load });

      const gifts = useQuery({
        queryKey: ["gifts"],
        queryFn: () => late.promise,
      });

      return person.data ? (
        <label>
          {person.data}
          <textarea key={user?.id} />
          <output>{gifts.data ?? "Loading gifts"}</output>
        </label>
      ) : (
        "Loading"
      );
    }

    render(
      <SessionDocument signal={null}>
        <QueryProvider>
          <MCProvider
            initialState={createMCBootstrapState({
              userId: FIRST,
              tenantId: "00000000-0000-0000-0000-000000000001",
              email: "first@example.test",
              firstName: "First",
              lastName: "Person",
              role: "admin",
              capabilities: [],
              canManageMembers: true,
              currentMembershipId: null,
              tenant: null,
            })}
          >
            <Page />
          </MCProvider>
        </QueryProvider>
      </SessionDocument>,
    );

    fireEvent.change(await screen.findByRole("textbox"), {
      target: { value: "Wrong file" },
    });

    return {
      load,
      late,
      kept: () => getQueryClient().getQueryData(["person"]),
    };
  }

  it("keeps both, and lets an open read finish, when it confirms the same person", async () => {
    const { load, late, kept } = await typeBeforeTheAnswer();
    const box = screen.getByRole("textbox");

    await publishState({ id: FIRST });
    late.resolve("3 gifts");

    await expect(screen.findByText("3 gifts")).resolves.toBeTruthy();
    expect(screen.getByRole("textbox")).toBe(box);
    expect(box).toHaveProperty("value", "Wrong file");
    expect(kept()).toBe("Quinn Reed");
    expect(load).toHaveBeenCalledOnce();
  });

  it.each([
    ["names another person", { user: { id: SECOND, email: null } }, 200],
    ["says that the session ended", { user: null }, 200],
    ["refuses the session", { user: null }, 401],
  ])("drops both when it %s", async (_answer, body, status) => {
    const { kept } = await typeBeforeTheAnswer();
    const box = screen.getByRole("textbox");

    await act(async () => {
      session.resolve(Response.json(body, { status }));
      await session.promise;
    });

    expect(box.isConnected).toBe(false);
    expect(screen.queryByDisplayValue("Wrong file")).toBeNull();
    expect(kept()).toBeUndefined();
  });

  it.each(UNREAD)("keeps both when the answer %s", async (_answer, give) => {
    const { kept } = await typeBeforeTheAnswer();
    const box = screen.getByRole("textbox");

    await answerSession(give);

    expect(screen.getByRole("textbox")).toBe(box);
    expect(box).toHaveProperty("value", "Wrong file");
    expect(kept()).toBe("Quinn Reed");
  });

  async function readAgainAfterAFailure(
    body: { user: { id: string; email: null } | null },
    status = 200,
  ) {
    const page = await typeBeforeTheAnswer();
    const box = screen.getByRole("textbox");

    const { retryClientAuthState } =
      await import("../../../../../packages/auth/client-session");

    await answerSession(unavailable);
    session = Promise.withResolvers<Response>();
    await act(async () => {
      session.resolve(Response.json(body, { status }));
      await retryClientAuthState();
    });

    return { ...page, box };
  }

  it("keeps both when a failed read is followed by the same person", async () => {
    const { box, kept, load } = await readAgainAfterAFailure({
      user: { id: FIRST, email: null },
    });

    expect(screen.getByRole("textbox")).toBe(box);
    expect(box).toHaveProperty("value", "Wrong file");
    expect(kept()).toBe("Quinn Reed");
    expect(load).toHaveBeenCalledOnce();
  });

  it.each([
    ["another person", { user: { id: SECOND, email: null } }, 200],
    ["nobody", { user: null }, 200],
    ["a refusal", { user: null }, 401],
  ])(
    "drops both when a failed read is followed by %s",
    async (_answer, body, status) => {
      const { box, kept } = await readAgainAfterAFailure(body, status);

      expect(box.isConnected).toBe(false);
      expect(screen.queryByDisplayValue("Wrong file")).toBeNull();
      expect(kept()).toBeUndefined();
    },
  );
});
