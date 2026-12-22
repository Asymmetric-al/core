// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Council round 1, A13: in Mission Control and the missionary workspace the
 * document scope is the page's tenant for retained drafts; the layout no
 * longer publishes a second copy of it. The donor portal fixes a document
 * scope too (`PortalDocument`), so nothing publishes a copy (JB10).
 */

const sessionRead = () => {
  const pending = Promise.withResolvers<Response>();

  const transport = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      if (input !== "/api/auth/session?profile=1" || init?.method !== "GET") {
        throw new Error("Unexpected retained draft request");
      }

      return await pending.promise;
    },
  );

  vi.stubGlobal("fetch", transport);

  return async () => {
    expect(transport).toHaveBeenCalledExactlyOnceWith(
      "/api/auth/session?profile=1",
      expect.objectContaining({ method: "GET" }),
    );
    await act(async () => {
      pending.resolve(
        Response.json({
          user: { id: "user-one", email: null },
          profile: {
            id: "profile-one",
            user_id: "user-one",
            email: null,
            first_name: null,
            last_name: null,
            display_name: null,
            avatar_url: null,
            tenant_id: "profile-column",
            role: "x",
          },
        }),
      );
    });
    expect(transport).toHaveBeenCalledOnce();
  };
};

const SCOPE = {
  userId: "user-one",
  tenantId: "00000000-0000-0000-0000-000000000001",
  assignmentId: "00000000-0000-4000-8000-000000000101",
  addressPrefix: "/00000000-0000-0000-0000-000000000001",
};

async function load() {
  vi.resetModules();
  const scope = await import("../../../../packages/database/document-scope");
  const drafts = await import("../../../../packages/ui/hooks/retained-draft");

  return { ...scope, ...drafts };
}

function beforeUnload() {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);

  return event.defaultPrevented;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("retained drafts in a document with a scope", () => {
  it("stay owned by the document tenant through another page's failed session retries and recovery", async () => {
    const {
      DocumentScopeProvider,
      SessionRetainedDraftProvider,
      createDraftResource,
      useRetainedDraft,
    } = await load();

    const scopedEditor = createDraftResource<{ text: string }>("scoped-editor");

    function Editor() {
      const draft = useRetainedDraft(scopedEditor);

      return (
        <input
          aria-label="Draft"
          value={draft.value?.text ?? ""}
          onChange={(event) => draft.update({ text: event.target.value })}
        />
      );
    }

    const settleSession = sessionRead();
    render(
      <SessionRetainedDraftProvider>
        <DocumentScopeProvider scope={SCOPE}>
          <Editor />
        </DocumentScopeProvider>
      </SessionRetainedDraftProvider>,
    );
    await settleSession();
    fireEvent.change(screen.getByLabelText("Draft"), {
      target: { value: "In the document's tenant" },
    });

    expect(beforeUnload()).toBe(true);

    const { retryClientAuthState, subscribeToClientAuthState } =
      await import("../../../../packages/auth/client-session");

    const failed = vi.fn<() => void>();
    const outage = vi.fn(async () => new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", outage);

    const stop = subscribeToClientAuthState(vi.fn<() => void>(), {
      onReadFailed: failed,
    });

    try {
      await vi.waitFor(() => expect(failed).toHaveBeenCalledWith(true));
      await act(retryClientAuthState);
      expect(beforeUnload()).toBe(true);
      expect(outage).toHaveBeenCalledTimes(2);

      const recover = sessionRead();
      await act(async () => {
        const retry = retryClientAuthState();
        await recover();
        await retry;
      });
      expect(failed).toHaveBeenLastCalledWith(false);
      expect(screen.getByLabelText("Draft")).toHaveProperty(
        "value",
        "In the document's tenant",
      );
      expect(beforeUnload()).toBe(true);
    } finally {
      stop();
    }
  });

  it("stay unowned when the document scope is another person's", async () => {
    const {
      DocumentScopeProvider,
      SessionRetainedDraftProvider,
      createDraftResource,
      useRetainedDraft,
    } = await load();

    const scopedEditor = createDraftResource<{ text: string }>("scoped-editor");

    function Editor() {
      const draft = useRetainedDraft(scopedEditor);

      return (
        <input
          aria-label="Draft"
          value={draft.value?.text ?? ""}
          onChange={(event) => draft.update({ text: event.target.value })}
        />
      );
    }

    const settleSession = sessionRead();
    render(
      <SessionRetainedDraftProvider>
        <DocumentScopeProvider scope={{ ...SCOPE, userId: "someone-else" }}>
          <Editor />
        </DocumentScopeProvider>
      </SessionRetainedDraftProvider>,
    );
    await settleSession();
    fireEvent.change(screen.getByLabelText("Draft"), {
      target: { value: "Not this person's" },
    });

    expect(beforeUnload()).toBe(false);
  });
});
