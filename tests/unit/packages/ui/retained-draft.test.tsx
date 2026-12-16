// @vitest-environment jsdom

import {
  registerClientSessionCleanup,
  signOutClientSession,
} from "@asym/auth/client-session";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import {
  Activity,
  StrictMode,
  useEffect,
  useLayoutEffect,
  useState,
} from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@asym/ui/components/shadcn/dropdown-menu";
import { assert, afterEach, describe, expect, it, vi } from "vitest";

import {
  RetainedDraftProvider,
  SessionRetainedDraftProvider,
  createDraftResource,
  useRetainedDraft,
} from "../../../../packages/ui/hooks/retained-draft";

import type { RetainedDraftSave } from "../../../../packages/ui/hooks/retained-draft";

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
            role: "admin",
          },
        }),
      );
    });
    expect(transport).toHaveBeenCalledOnce();
  };
};

const owner = {
  userId: "user-one",
  tenantId: "tenant-one",
  contextId: "profile-one",
};

const testEditor = createDraftResource<{ text: string }>("test-editor");

const localEditor = createDraftResource<{ text: string }>("local-editor");

const counter = createDraftResource<number | null>("counter");

let draft: ReturnType<typeof useRetainedDraft<{ text: string }>>;

function Editor() {
  const currentDraft = useRetainedDraft(testEditor);
  useLayoutEffect(() => {
    draft = currentDraft;
  }, [currentDraft]);

  return (
    <input
      aria-label="Draft"
      value={currentDraft.value?.text ?? ""}
      onChange={(event) => currentDraft.update({ text: event.target.value })}
    />
  );
}

function View({
  route = 0,
  user = owner,
  writable = true,
  hidden = false,
}: {
  route?: number;
  user?: typeof owner | null;
  writable?: boolean;
  hidden?: boolean;
}) {
  return (
    <RetainedDraftProvider owner={user} writable={writable}>
      {route === 0 ? (
        <Activity mode={hidden ? "hidden" : "visible"}>
          <Editor />
        </Activity>
      ) : (
        <p>Route {route}</p>
      )}
    </RetainedDraftProvider>
  );
}

function LocalEditor({
  mounted,
  effect,
}: {
  mounted: () => void;
  effect: () => void;
}) {
  const [text, setText] = useState(() => {
    mounted();

    return "";
  });

  useEffect(effect, [effect]);
  const currentDraft = useRetainedDraft(localEditor);
  useLayoutEffect(() => {
    draft = currentDraft;
  }, [currentDraft]);

  return (
    <input
      aria-label="Local text"
      value={text}
      onChange={(event) => setText(event.target.value)}
    />
  );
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

describe("provider-owned retained drafts", () => {
  // The page's tenant for drafts is the document scope (AL-2675); the
  // portal's published copy, RetainedDraftPageTenant, is gone (JB10). With a
  // fixed scope, ownership is retained-draft-document-scope.test.tsx's case.
  it("leaves session drafts unowned without a document scope", async () => {
    const settleSession = sessionRead();
    render(
      <SessionRetainedDraftProvider>
        <Editor />
      </SessionRetainedDraftProvider>,
    );
    await settleSession();
    act(() => draft.update({ text: "Unscoped" }));
    expect(beforeUnload()).toBe(false);
  });

  it("preserves the editor, focus and effects when the initial owner resolves", () => {
    const mounted = vi.fn<() => void>();
    const effect = vi.fn<() => void>();
    const editor = <LocalEditor mounted={mounted} effect={effect} />;

    const view = render(
      <RetainedDraftProvider owner={null}>{editor}</RetainedDraftProvider>,
    );

    const input = screen.getByLabelText<HTMLInputElement>("Local text");
    input.focus();
    fireEvent.change(input, { target: { value: "Typed before resolution" } });
    const unowned = draft;
    act(() => unowned.update({ text: input.value }));
    expect(unowned.active).toBe(false);
    expect(unowned.read()).toBeNull();
    expect(unowned.beginSave()).toBeNull();
    view.rerender(
      <RetainedDraftProvider owner={owner}>{editor}</RetainedDraftProvider>,
    );
    expect(mounted).toHaveBeenCalledOnce();
    expect(effect).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(input);
    expect(screen.getByLabelText("Local text")).toBe(input);
    expect(input.value).toBe("Typed before resolution");
    expect(draft.active).toBe(true);
    act(() => unowned.update({ text: "stale callback" }));
    expect(draft.read()).toBeNull();
    act(() => draft.update({ text: input.value }));
    let save: RetainedDraftSave<{ text: string }> | null = null;
    act(() => {
      save = draft.beginSave();
    });
    expect(save).toMatchObject({ value: { text: "Typed before resolution" } });
  });

  it.each([
    ["person", { ...owner, userId: "other-user" }],
    ["organization", { ...owner, tenantId: "other-tenant" }],
    ["profile", { ...owner, contextId: "other-profile" }],
    ["sign-out", null],
  ] as const)(
    "clears local state and fences pending saves at a known owner change: %s",
    async (_change, next) => {
      const mounted = vi.fn<() => void>();
      const effect = vi.fn<() => void>();
      const editor = <LocalEditor mounted={mounted} effect={effect} />;

      const view = render(
        <RetainedDraftProvider owner={owner}>{editor}</RetainedDraftProvider>,
      );

      const input = screen.getByLabelText<HTMLInputElement>("Local text");
      fireEvent.change(input, {
        target: { value: "Private to original owner" },
      });
      const old = draft;

      const save = await act(() => {
        old.update({ text: input.value });

        return old.beginSave();
      });

      expect(save).not.toBeNull();
      assert.isNotNull(save);
      expect(beforeUnload()).toBe(true);
      view.rerender(
        <RetainedDraftProvider owner={next}>{editor}</RetainedDraftProvider>,
      );
      expect(screen.getByLabelText("Local text")).toHaveProperty("value", "");
      expect(mounted).toHaveBeenCalledTimes(2);
      expect(effect).toHaveBeenCalledTimes(2);
      expect(old.read()).toBeNull();
      expect(save.canDispatch()).toBe(false);
      act(() => {
        old.update({ text: "late" });
        assert.isNotNull(save);
        expect(old.finishSave(save, true)).toBe(false);
      });
      expect(draft.read()).toBeNull();
      expect(draft.active).toBe(next !== null);
      expect(beforeUnload()).toBe(false);
    },
  );

  it("keeps the account menu open when the initial owner resolves", async () => {
    const menu = (
      <DropdownMenu>
        <DropdownMenuTrigger>Account</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>Sign out</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    );

    const view = render(
      <RetainedDraftProvider owner={null}>{menu}</RetainedDraftProvider>,
    );

    const trigger = screen.getByRole("button", { name: "Account" });
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    const item = await screen.findByRole("menuitem", { name: "Sign out" });
    view.rerender(
      <RetainedDraftProvider owner={owner}>{menu}</RetainedDraftProvider>,
    );
    expect(screen.queryByRole("menuitem", { name: "Sign out" })).toBe(item);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
  });

  it("restores after unmount and five intervening SPA routes", () => {
    const view = render(<View />);
    fireEvent.change(screen.getByLabelText("Draft"), {
      target: { value: "Keep this" },
    });

    for (let route = 1; route <= 5; route += 1) {
      view.rerender(<View route={route} />);
    }

    expect(beforeUnload()).toBe(true);
    view.rerender(<View />);
    expect(screen.getByLabelText("Draft")).toHaveProperty("value", "Keep this");
  });

  it("retains nullable and structured values independently while a save rebases newer edits", async () => {
    const { result } = renderHook(
      () => ({
        note: useRetainedDraft(testEditor),
        count: useRetainedDraft(counter),
      }),
      {
        wrapper: ({ children }) => (
          <RetainedDraftProvider owner={owner}>
            {children}
          </RetainedDraftProvider>
        ),
      },
    );

    act(() => {
      result.current.note.update({ text: "first" });
      result.current.count.update(null);
    });

    const { note, count } = await act(() => ({
      note: result.current.note.beginSave(),
      count: result.current.count.beginSave(),
    }));

    expect(note?.value).toStrictEqual({ text: "first" });
    expect(count?.value).toBeNull();
    expect(result.current.count.dirty).toBe(true);

    act(() => {
      result.current.note.update({ text: "newer" });
      result.current.count.update(0);
    });

    const saved = await act(() => ({
      note:
        note &&
        result.current.note.finishSave(note, true, (value) => ({
          text: `${value.text}!`,
        })),
      count: count && result.current.count.finishSave(count, true),
    }));

    expect(saved).toStrictEqual({ note: false, count: false });
    expect(result.current.note.read()).toStrictEqual({ text: "newer!" });
    expect(result.current.count.read()).toBe(0);
    expect(result.current.count.dirty).toBe(true);
    act(() => result.current.note.revokeRead());
    expect(result.current.note.read()).toBeNull();
    expect(result.current.count.read()).toBe(0);
  });

  it("protects hidden Activity drafts and saving after explicit discard", () => {
    const view = render(<View />);
    expect(beforeUnload()).toBe(false);
    act(() => draft.update({ text: "Unsaved" }));
    let save: RetainedDraftSave<{ text: string }> | null = null;
    act(() => {
      save = draft.beginSave();
      draft.discard();
    });
    view.rerender(<View hidden />);
    expect(beforeUnload()).toBe(true);
    act(() => {
      assert.isNotNull(save);
      draft.finishSave(save, false);
    });
    expect(beforeUnload()).toBe(false);
  });

  it.each(["userId", "tenantId", "contextId"] as const)(
    "purges on %s changes and rejects late owner writes",
    (field) => {
      const view = render(<View />);
      act(() => draft.update({ text: "Private" }));
      const oldDraft = draft;
      let save: RetainedDraftSave<{ text: string }> | null = null;
      act(() => {
        save = draft.beginSave();
      });
      view.rerender(<View user={{ ...owner, [field]: "other" }} />);
      act(() => draft.update({ text: "New owner" }));
      act(() => {
        oldDraft.update({ text: "Late" });
        assert.isNotNull(save);
        oldDraft.finishSave(save, true);
      });
      expect(screen.getByLabelText("Draft")).toHaveProperty(
        "value",
        "New owner",
      );
      view.rerender(<View />);
      expect(screen.getByLabelText("Draft")).toHaveProperty("value", "");
    },
  );

  it("purges when read context disappears while unmounted", () => {
    const view = render(<View />);
    act(() => draft.update({ text: "Private" }));
    view.rerender(<View route={4} user={null} />);
    expect(beforeUnload()).toBe(false);
    view.rerender(<View />);
    expect(screen.getByLabelText("Draft")).toHaveProperty("value", "");
  });

  it("keeps clean composer context without prompting and fences automatic saves after rights loss", () => {
    const view = render(<View />);
    act(() => draft.update({ text: "Saved context" }, { dirty: false }));
    expect(beforeUnload()).toBe(false);
    act(() => draft.update({ text: "Edited" }));
    view.rerender(<View writable={false} />);
    view.rerender(<View route={4} />);
    view.rerender(<View />);
    expect(draft.beginSave({ automatic: true })).toBeNull();
    act(() => draft.update({ text: "Explicit edit" }));
    let save: RetainedDraftSave<{ text: string }> | null = null;
    act(() => {
      save = draft.beginSave({ automatic: true });
    });
    expect(save).not.toBeNull();
    act(() => {
      assert.isNotNull(save);
      draft.finishSave(save, true, undefined, { retain: true });
    });
    expect(draft.value).toEqual({ text: "Explicit edit" });
    expect(draft.dirty).toBe(false);
    expect(beforeUnload()).toBe(false);
  });

  it("clears read-revoked content and refuses late responses", async () => {
    render(<View />);
    act(() => draft.update({ text: "Private" }));

    const save = await act(() => {
      const started = draft.beginSave();
      draft.revokeRead();

      return started;
    });

    assert.isNotNull(save);
    expect(draft.canRead).toBe(false);
    expect(draft.value).toBeNull();
    expect(save.isCurrent()).toBe(false);
    act(() => {
      assert.isNotNull(save);
      draft.finishSave(save, true);
    });
    expect(beforeUnload()).toBe(false);
  });

  it("says whether a session owns the store, apart from one resource's read access", async () => {
    // No owner while auth loads.
    const view = render(<View user={null} />);
    expect(draft.active).toBe(false);

    view.rerender(<View />);
    expect(draft.active).toBe(true);
    act(() => draft.revokeRead());
    expect(draft.canRead).toBe(false);
    expect(draft.active).toBe(true);

    // Auth clears the owner.
    view.rerender(<View user={null} />);
    expect(draft.active).toBe(false);

    // Sign-out ends the session in place.
    view.rerender(<View />);
    expect(draft.active).toBe(true);
    await act(async () => {
      await signOutClientSession({
        signOutOnServer: async () => ({ ok: true }),
        logger: { warn: vi.fn<() => void>() },
        redirect: vi.fn<() => void>(),
      });
    });
    expect(draft.active).toBe(false);
  });

  it("allows manual publish behind autosave but not duplicate manual saves after eviction", () => {
    const view = render(<View />);
    act(() => draft.update({ text: "Writing" }));
    let autosave: RetainedDraftSave<{ text: string }> | null = null;
    let manual: RetainedDraftSave<{ text: string }> | null = null;
    act(() => {
      autosave = draft.beginSave({ automatic: true });
      manual = draft.beginSave();
    });
    expect(manual).not.toBeNull();
    view.rerender(<View route={4} />);
    view.rerender(<View />);
    expect(draft.beginSave()).toBeNull();
    act(() => {
      assert.isNotNull(autosave);
      draft.finishSave(autosave, false);
      assert.isNotNull(manual);
      draft.finishSave(manual, false);
    });
  });

  it("keeps failed or conflicted saves", () => {
    render(<View />);
    act(() => draft.update({ text: "Conflict" }));
    let save: RetainedDraftSave<{ text: string }> | null = null;
    act(() => {
      save = draft.beginSave();
    });
    act(() => {
      assert.isNotNull(save);
      draft.finishSave(save, false);
    });
    expect(screen.getByLabelText("Draft")).toHaveProperty("value", "Conflict");
    expect(beforeUnload()).toBe(true);
  });

  it("acknowledges only the saved revision, never newer edits", () => {
    render(<View />);
    act(() => draft.update({ text: "One" }));
    let save: RetainedDraftSave<{ text: string }> | null = null;
    act(() => {
      save = draft.beginSave();
      draft.update({ text: "Two" });
    });
    act(() => {
      assert.isNotNull(save);
      draft.finishSave(save, true);
    });
    expect(screen.getByLabelText("Draft")).toHaveProperty("value", "Two");
    act(() => {
      const latest = draft.beginSave();
      assert.isNotNull(latest);
      draft.finishSave(latest, true);
    });
    expect(beforeUnload()).toBe(false);
  });

  it("protects newer edits reverted to an older baseline while saving", () => {
    render(<View />);
    act(() => draft.update({ text: "Saving" }));
    let save: RetainedDraftSave<{ text: string }> | null = null;
    act(() => {
      save = draft.beginSave();
      draft.update({ text: "Original" }, { dirty: false });
    });
    act(() => {
      assert.isNotNull(save);
      draft.finishSave(save, true);
    });
    expect(screen.getByLabelText("Draft")).toHaveProperty("value", "Original");
    expect(draft.dirty).toBe(true);
    expect(beforeUnload()).toBe(true);
  });

  it("fences explicit discard and replacement from late save completion", async () => {
    render(<View />);
    act(() => draft.update({ text: "Discarded" }));

    const save = await act(() => {
      const started = draft.beginSave();
      draft.discard();
      draft.update({ text: "Replacement" });

      return started;
    });

    assert.isNotNull(save);
    expect(save.isCurrent()).toBe(false);
    act(() => {
      assert.isNotNull(save);
      draft.finishSave(save, true);
    });
    expect(screen.getByLabelText("Draft")).toHaveProperty(
      "value",
      "Replacement",
    );
  });

  it("disables submission on lost rights without submitting on regain", async () => {
    const view = render(<View />);
    act(() => draft.update({ text: "Readable" }));
    const pending = await act(() => draft.beginSave());
    assert.isNotNull(pending);
    expect(pending.canDispatch()).toBe(true);
    view.rerender(<View writable={false} />);
    expect(pending.canDispatch()).toBe(false);
    expect(draft.canWrite).toBe(false);
    expect(draft.beginSave()).toBeNull();
    expect(screen.getByLabelText("Draft")).toHaveProperty("value", "Readable");
    view.rerender(<View />);
    expect(pending.canDispatch()).toBe(false);
    expect(draft.isSaving).toBe(false);
    expect(screen.getByLabelText("Draft")).toHaveProperty("value", "Readable");
  });

  it("purges synchronously before the sign-out redirect (D-18, AL-2671 N6 PR 1: the server clears the HttpOnly cookie, so no browser clean-up follows)", async () => {
    render(<View />);
    act(() => draft.update({ text: "Private" }));

    const redirect = vi.fn(() => {
      expect(beforeUnload()).toBe(false);
      expect(draft.read()).toBeNull();
    });

    await act(async () => {
      await signOutClientSession({
        signOutOnServer: async () => ({ ok: true }),
        logger: { warn: vi.fn<() => void>() },
        redirect,
      });
    });
    expect(redirect).toHaveBeenCalledOnce();
    act(() => draft.update({ text: "Late" }));
    expect(draft.value).toBeNull();
  });

  it("does not let a previous owner logout purge the new owner", async () => {
    const view = render(<View />);
    let resolveSignOut!: (result: { ok: true }) => void;
    const redirect = vi.fn<() => void>();

    const pending = signOutClientSession({
      signOutOnServer: () =>
        new Promise((resolve) => {
          resolveSignOut = resolve;
        }),
      redirect,
      logger: { warn: vi.fn<() => void>() },
    });

    view.rerender(<View user={{ ...owner, userId: "new-user" }} />);
    act(() => draft.update({ text: "New owner" }));
    await act(async () => {
      resolveSignOut({ ok: true });
      await pending;
    });
    expect(screen.getByLabelText("Draft")).toHaveProperty("value", "New owner");
    expect(redirect).not.toHaveBeenCalled();
  });

  it("lets a cleanup that owns nothing run without overruling an owner that changed during sign-out (WP6 rest, pull request 2, fix round F1)", async () => {
    const ownsNothing = vi.fn();
    const unregister = registerClientSessionCleanup(() => ownsNothing);

    try {
      const view = render(<View />);
      let resolveSignOut!: (result: { ok: true }) => void;
      const redirect = vi.fn<() => void>();

      const pending = signOutClientSession({
        signOutOnServer: () =>
          new Promise((resolve) => {
            resolveSignOut = resolve;
          }),
        redirect,
        logger: { warn: vi.fn<() => void>() },
      });

      view.rerender(<View user={{ ...owner, userId: "new-user" }} />);
      await act(async () => {
        resolveSignOut({ ok: true });
        await pending;
      });
      expect(ownsNothing).toHaveBeenCalledOnce();
      expect(redirect).not.toHaveBeenCalled();
    } finally {
      unregister();
    }
  });

  it("keeps failed server logout drafts and survives StrictMode", async () => {
    render(
      <StrictMode>
        <View />
      </StrictMode>,
    );
    act(() => draft.update({ text: "Still here" }));
    await act(async () => {
      await signOutClientSession({
        signOutOnServer: async () => ({ ok: false }),
        notify: vi.fn<() => void>(),
      });
    });
    expect(screen.getByLabelText("Draft")).toHaveProperty(
      "value",
      "Still here",
    );
  });
});
