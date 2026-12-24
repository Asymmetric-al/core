// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import type { JSDOM } from "jsdom";
import { useLayoutEffect } from "react";
import type { ReactNode } from "react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";

import type { useWorkerFeedPageView } from "../../../../../apps/missionary/app/feed/use-worker-feed-page-view";
import type { useProfilePageView } from "../../../../../apps/missionary/app/profile/use-profile-page-view";

declare const jsdom: JSDOM;

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const AUTOSAVE = 31 * SECOND;
const TYPED = "<p>The well is dug</p>";
const TYPED_LATER = "<p>The well is dug and tested</p>";

const SCOPE = {
  userId: "00000000-0000-4000-8000-0000000000a1",
  tenantId: "00000000-0000-0000-0000-000000000001",
  assignmentId: "00000000-0000-4000-8000-000000000101",
  addressPrefix: "/00000000-0000-0000-0000-000000000001",
  sessionSignal: "signal-a",
};

const OWNER = {
  userId: SCOPE.userId,
  tenantId: SCOPE.tenantId,
  contextId: "profile-one",
};

const DRAFT = {
  id: "post-draft",
  title: "",
  content: "<p>The well</p>",
  post_type: "Update",
  visibility: "public",
  status: "draft",
  media: [],
  created_at: "2026-12-20T12:00:00Z",
  updated_at: "2026-12-20T12:00:00Z",
};

const PROFILE = {
  public_revision: { id: "revision-one", state: "submitted" },
  first_name: "Ada",
  last_name: "Lovelace",
  email: "ada@example.org",
  avatar_url: "",
  missionary: {
    phone: "",
    location: "London",
    tagline: "",
    bio: "",
    cover_url: "",
    social_links: {},
  },
};

const WITHDRAW = "/api/profile/withdraw";

const written = z.looseObject({
  content: z.string().optional(),
  status: z.string().optional(),
  location: z.string().optional(),
});

let writes: z.output<typeof written>[] = [];
let reviewState: "draft" | "submitted" = "submitted";
let answerWrite: () => Response | Promise<Response>;
let cookieStore: EventTarget;

const saved = () =>
  Response.json({
    post: { ...DRAFT, updated_at: `2026-12-20T12:00:0${writes.length}Z` },
    profile: PROFILE,
  });

const failed = () => Response.json({ error: "Unavailable" }, { status: 503 });

const noAnswer = () => {
  throw new TypeError("Failed to fetch");
};

const refused = () =>
  Response.json(
    { code: "SESSION_EXPIRED", error: "Sign in again." },
    { status: 401 },
  );

function setCookie(text: string) {
  jsdom.cookieJar.setCookieSync(text, document.URL);
  cookieStore.dispatchEvent(new Event("change"));
}

function endSession() {
  setCookie(`asym-session-end=expired.signal-a.${Date.now()}; path=/`);
  setCookie("asym-session=; max-age=0; path=/");
}

function expiresNow() {
  endSession();

  return refused();
}

async function answer(request: Request): Promise<Response> {
  const { pathname, searchParams } = new URL(request.url);

  if (request.method === "PATCH" || pathname === WITHDRAW) {
    writes.push(written.parse(await request.json()));

    return await answerWrite();
  }

  switch (pathname) {
    case "/api/assignment": {
      return Response.json({ state: "live", isTenantAdmin: false });
    }

    case "/api/profile": {
      return Response.json({
        profile: {
          ...PROFILE,
          public_revision: { id: "revision-one", state: reviewState },
        },
      });
    }

    case "/api/follower-requests": {
      return Response.json({ requests: [] });
    }

    case "/api/posts": {
      const drafts = searchParams.get("status") === "draft";

      return Response.json({ posts: drafts ? [DRAFT] : [] });
    }

    default: {
      throw new Error(`No answer for ${request.method} ${pathname}`);
    }
  }
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  writes = [];
  reviewState = "submitted";
  answerWrite = saved;
  cookieStore = new EventTarget();
  Object.defineProperty(window, "cookieStore", {
    configurable: true,
    get: () => cookieStore,
  });
  setCookie("asym-session=signal-a; path=/");
  setCookie("asym-session-end=; max-age=0; path=/");
  window.history.replaceState(null, "", `${SCOPE.addressPrefix}/feed`);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
    answer(
      input instanceof Request
        ? input
        : new Request(new URL(input, document.URL), init),
    ),
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function elapse(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function openPage(children: ReactNode) {
  const { DocumentScopeProvider, SessionDocument } =
    await import("../../../../../packages/database/document-scope");

  const { AssignmentWatch } =
    await import("../../../../../packages/database/assignment-watch");

  const { holdTypedPage } =
    await import("../../../../../packages/database/held-page");

  const { hasUnconfirmedChange, isSessionHeld } =
    await import("../../../../../packages/database/session-hold");

  const { QueryProvider } =
    await import("../../../../../packages/database/providers/query-provider");

  const { RetainedDraftProvider } =
    await import("../../../../../packages/ui/hooks/retained-draft");

  holdTypedPage({
    cover: () => undefined,
    stayCovered: () => undefined,
    resume: () => undefined,
  });
  render(
    <SessionDocument signal={SCOPE.sessionSignal}>
      <DocumentScopeProvider scope={SCOPE}>
        <AssignmentWatch />
        <QueryProvider>
          <RetainedDraftProvider owner={OWNER}>
            {children}
          </RetainedDraftProvider>
        </QueryProvider>
      </DocumentScopeProvider>
    </SessionDocument>,
  );
  await elapse(0);

  return {
    hasUnconfirmedChange,
    expire: async () => {
      endSession();
      await elapse(0);
      expect(isSessionHeld()).toBe(true);
    },
    comeBack: async () => {
      expect(isSessionHeld()).toBe(true);
      setCookie("asym-session=signal-b; path=/");
      await elapse(0);
      expect(isSessionHeld()).toBe(false);
    },
  };
}

async function openDraft() {
  let feed: ReturnType<typeof useWorkerFeedPageView> | null = null;

  const { useWorkerFeedPageView: useFeed } =
    await import("../../../../../apps/missionary/app/feed/use-worker-feed-page-view");

  function Feed() {
    const view = useFeed();
    useLayoutEffect(() => {
      feed = view;
    }, [view]);

    return null;
  }

  const page = await openPage(<Feed />);

  const current = () => {
    assert.isNotNull(feed);

    return feed;
  };

  const type = (text: string) => act(() => current().setPostContent(text));

  act(() => {
    const [draft] = current().drafts;
    assert.isDefined(draft);
    current().handleEditDraft(draft);
  });
  type(TYPED);

  return { ...page, current, type };
}

function answerLater() {
  const { promise, resolve, reject } = Promise.withResolvers<Response>();
  answerWrite = () => promise;

  return async (respond: () => Response) => {
    answerWrite = saved;

    try {
      resolve(respond());
    } catch (error) {
      promise.catch(() => undefined);
      reject(error);
    }

    await elapse(0);
  };
}

const sentWords = () => writes.map(({ content }) => content);

describe("an update's autosave that met the end of the session", () => {
  async function sentAfterTheReturn({
    current,
    type,
  }: Awaited<ReturnType<typeof openDraft>>) {
    await elapse(10 * MINUTE);
    const byItself = sentWords();
    const kept = current().postContent;
    type(TYPED_LATER);
    await elapse(AUTOSAVE);

    return { byItself, kept, afterAnEdit: sentWords() };
  }

  const onlyThePersonSends = (...before: string[]) => ({
    byItself: before,
    kept: TYPED,
    afterAnEdit: [...before, TYPED_LATER],
  });

  it("is not sent again when it was refused", async () => {
    const page = await openDraft();
    answerWrite = expiresNow;
    await elapse(AUTOSAVE);
    expect(sentWords()).toEqual([TYPED]);
    answerWrite = saved;
    await page.comeBack();
    await expect(sentAfterTheReturn(page)).resolves.toEqual(
      onlyThePersonSends(TYPED),
    );
  });

  it("is not sent after the return when the covered page answered it itself", async () => {
    const page = await openDraft();
    await page.expire();
    await elapse(AUTOSAVE);
    expect(sentWords()).toEqual([]);
    await page.comeBack();
    await expect(sentAfterTheReturn(page)).resolves.toEqual(
      onlyThePersonSends(),
    );
  });

  it.each([
    ["a server error", failed],
    ["no answer", noAnswer],
    ["a refusal", refused],
  ])(
    "is not sent again when it was under way and ends in %s, before or after the return",
    async (_label, outcome) => {
      const page = await openDraft();
      const settle = answerLater();
      await elapse(AUTOSAVE);
      await page.expire();
      await settle(outcome);
      await page.comeBack();
      await expect(sentAfterTheReturn(page)).resolves.toEqual(
        onlyThePersonSends(TYPED),
      );

      const settleLate = answerLater();
      page.type(TYPED);
      await elapse(AUTOSAVE);
      expect(sentWords()).toHaveLength(3);
      setCookie(`asym-session-end=expired.signal-b.${Date.now()}; path=/`);
      setCookie("asym-session=; max-age=0; path=/");
      await elapse(0);
      setCookie("asym-session=signal-c; path=/");
      await elapse(0);
      await settleLate(outcome);
      await expect(sentAfterTheReturn(page)).resolves.toEqual(
        onlyThePersonSends(TYPED, TYPED_LATER, TYPED),
      );
    },
  );

  it("holds back newer words typed before the session ended", async () => {
    const page = await openDraft();
    const settle = answerLater();
    page.type("<p>The well is</p>");
    await elapse(AUTOSAVE);
    page.type(TYPED);
    await page.expire();
    await settle(failed);
    await page.comeBack();
    await expect(sentAfterTheReturn(page)).resolves.toEqual(
      onlyThePersonSends("<p>The well is</p>"),
    );
  });

  it("does not hold back newer words when the one under way was saved after all", async () => {
    const page = await openDraft();
    const settle = answerLater();
    await elapse(AUTOSAVE);
    page.type(TYPED_LATER);
    await page.expire();
    await settle(saved);
    await page.comeBack();
    await elapse(AUTOSAVE);
    expect(sentWords()).toEqual([TYPED, TYPED_LATER]);
  });

  it("does not hold back what the person typed after the return", async () => {
    const page = await openDraft();
    const settle = answerLater();
    await elapse(AUTOSAVE);
    await page.expire();
    await page.comeBack();
    page.type(TYPED_LATER);
    await settle(failed);
    await elapse(AUTOSAVE);
    expect(sentWords()).toEqual([TYPED, TYPED_LATER]);
  });

  it("does not take a change the covered page makes itself for the person's", async () => {
    const page = await openDraft();
    const settle = answerLater();
    await elapse(AUTOSAVE);
    await page.expire();
    page.type(TYPED);
    await settle(failed);
    page.type(TYPED);
    await page.comeBack();
    await expect(sentAfterTheReturn(page)).resolves.toEqual(
      onlyThePersonSends(TYPED),
    );
  });

  it("does not hold back an autosave that never met the end", async () => {
    const page = await openDraft();
    await page.expire();
    await page.comeBack();
    await elapse(AUTOSAVE);
    expect(sentWords()).toEqual([TYPED]);
  });

  it("does not hold back an autosave that failed while the session was live", async () => {
    await openDraft();
    answerWrite = failed;
    await elapse(AUTOSAVE);
    answerWrite = saved;
    await elapse(AUTOSAVE);
    expect(sentWords()).toEqual([TYPED, TYPED]);
  });

  it("goes out once when the person saves it", async () => {
    const page = await openDraft();
    answerWrite = expiresNow;
    await elapse(AUTOSAVE);
    await page.comeBack();
    answerWrite = failed;
    await act(async () => {
      await page.current().handlePost("draft");
    });
    expect(sentWords()).toEqual([TYPED, TYPED]);
    expect(page.current().postContent).toBe(TYPED);

    answerWrite = saved;
    await elapse(AUTOSAVE);
    expect(sentWords(), "the person asked for these words").toHaveLength(3);
  });
});

describe("a person's own save that met the end of the session", () => {
  it.each(["draft", "published"] as const)(
    "is not sent by autosave after the return (%s)",
    async (status) => {
      const page = await openDraft();
      answerWrite = expiresNow;
      await act(async () => {
        await page.current().handlePost(status);
      });
      answerWrite = saved;
      await page.comeBack();
      await elapse(10 * MINUTE);
      expect(sentWords()).toEqual([TYPED]);
      expect(page.current().postContent).toBe(TYPED);
    },
  );

  it.each(["draft", "published"] as const)(
    "keeps the words when its refusal arrives after the return (%s)",
    async (status) => {
      const page = await openDraft();
      const settle = answerLater();
      let saving = Promise.resolve();
      act(() => {
        saving = page.current().handlePost(status);
      });
      await elapse(0);
      expect(sentWords()).toEqual([TYPED]);
      await page.expire();
      await page.comeBack();
      await settle(refused);
      await act(async () => {
        await saving;
      });
      expect(page.current().postContent).toBe(TYPED);
      expect(page.current().canWrite).toBe(true);
      await elapse(10 * MINUTE);
      expect(sentWords()).toEqual([TYPED]);
    },
  );

  it.each(["before", "after"])(
    "is not sent when the autosave it waited for is answered %s the return, until the person saves again",
    async (answered) => {
      const page = await openDraft();
      const settle = answerLater();
      await elapse(AUTOSAVE);
      page.type(TYPED_LATER);
      const saving: Promise<void>[] = [];
      act(() => {
        saving.push(page.current().handlePost("published"));
      });
      await elapse(0);
      expect(sentWords()).toEqual([TYPED]);
      await page.expire();

      if (answered === "before") {
        await settle(saved);
        await page.comeBack();
      } else {
        await page.comeBack();
        await settle(saved);
      }

      await act(async () => {
        await Promise.all(saving);
      });
      await elapse(10 * MINUTE);
      expect(sentWords()).toEqual([TYPED]);
      expect(page.hasUnconfirmedChange()).toBe(true);
      expect(page.current().postContent).toBe(TYPED_LATER);
      expect(page.current().isSaving).toBe(false);

      await act(async () => {
        await page.current().handlePost("published");
      });
      expect(writes.at(-1)).toMatchObject({
        content: TYPED_LATER,
        status: "published",
        expected_updated_at: "2026-12-20T12:00:01Z",
      });
      expect(writes).toHaveLength(2);
    },
  );

  it("goes out after the return when the person asked for it then, although the save before it is from before the end", async () => {
    const page = await openDraft();
    const settle = answerLater();
    await elapse(AUTOSAVE);
    await page.expire();
    await page.comeBack();
    page.type(TYPED_LATER);
    const saving: Promise<void>[] = [];
    act(() => {
      saving.push(page.current().handlePost("published"));
    });
    await settle(saved);
    await act(async () => {
      await Promise.all(saving);
    });
    expect(sentWords()).toEqual([TYPED, TYPED_LATER]);
    expect(page.hasUnconfirmedChange()).toBe(false);
  });

  async function openProfile() {
    let profile: ReturnType<typeof useProfilePageView> | null = null;

    const { useProfilePageView: useProfile } =
      await import("../../../../../apps/missionary/app/profile/use-profile-page-view");

    function Profile() {
      const view = useProfile();
      useLayoutEffect(() => {
        profile = view;
      }, [view]);

      return null;
    }

    const page = await openPage(<Profile />);

    const current = () => {
      assert.isNotNull(profile);

      return profile;
    };

    act(() => current().updateProfile("location", "Paris"));

    return { ...page, current };
  }

  it.each([
    ["a server error", failed, "Unavailable"],
    ["no answer", noAnswer, "Failed to save profile"],
    ["a refusal", refused, "Sign in again."],
  ])(
    "sends no queued profile save when it ends in %s after the return, gives the reason, and sends the next one",
    async (_label, outcome, reason) => {
      const { toast } = await import("sonner");
      const told = vi.spyOn(toast, "error");
      const page = await openProfile();
      const settle = answerLater();
      const saves: Promise<void>[] = [];
      act(() => {
        saves.push(page.current().handleSave());
      });
      act(() => {
        saves.push(page.current().handleSave());
      });
      await page.expire();
      await page.comeBack();
      await settle(outcome);
      await act(async () => {
        await Promise.all(saves);
      });
      await elapse(10 * MINUTE);
      expect(writes).toHaveLength(1);
      expect(page.current().profile.location).toBe("Paris");
      expect(page.current().hasChanges).toBe(true);
      expect(page.current().isSaving).toBe(false);
      expect(told.mock.calls).toEqual([[reason]]);
      told.mockRestore();

      await act(async () => {
        await page.current().handleSave();
      });
      expect(writes.map(({ location }) => location)).toEqual([
        "Paris",
        "Paris",
      ]);
      expect(page.current().hasChanges).toBe(false);
    },
  );

  async function saveThenChange() {
    const page = await openProfile();
    const settle = answerLater();
    const saves: Promise<void>[] = [];
    act(() => {
      saves.push(page.current().handleSave());
    });
    await elapse(0);
    act(() => page.current().updateProfile("location", "Rome"));

    return {
      ...page,
      saveNow: () =>
        act(() => {
          saves.push(page.current().handleSave());
        }),
      finish: async (respond: () => Response) => {
        await settle(respond);
        await act(async () => {
          await Promise.all(saves);
        });
        await elapse(10 * MINUTE);
      },
    };
  }

  it("sends no queued profile save when the save before it is confirmed after the return, and says so", async () => {
    const page = await saveThenChange();
    page.saveNow();
    await page.expire();
    await page.comeBack();
    await page.finish(saved);
    expect(writes.map(({ location }) => location)).toEqual(["Paris"]);
    expect(page.hasUnconfirmedChange()).toBe(true);
    expect(page.current().profile.location).toBe("Rome");
    expect(page.current().hasChanges).toBe(true);
    expect(page.current().isSaving).toBe(false);

    await act(async () => {
      await page.current().handleSave();
    });
    expect(writes.map(({ location }) => location)).toEqual(["Paris", "Rome"]);
    expect(page.current().hasChanges).toBe(false);
  });

  it("says nothing of a queued profile save that had nothing left to save", async () => {
    const page = await openProfile();
    const settle = answerLater();
    const saves: Promise<void>[] = [];
    act(() => {
      saves.push(page.current().handleSave(), page.current().handleSave());
    });
    await page.expire();
    await page.comeBack();
    await settle(saved);
    await act(async () => {
      await Promise.all(saves);
    });
    expect(writes).toHaveLength(1);
    expect(page.hasUnconfirmedChange()).toBe(false);
  });

  it.each([
    ["is confirmed", saved],
    ["fails", failed],
  ])(
    "sends a profile save the person asked for after the return, when the one before it %s",
    async (_label, outcome) => {
      const page = await saveThenChange();
      await page.expire();
      await page.comeBack();
      page.saveNow();
      await page.finish(outcome);
      expect(writes.map(({ location }) => location)).toEqual(["Paris", "Rome"]);
    },
  );

  it("still sends the waiting profile save when a submit pressed meanwhile is refused by the checks", async () => {
    const page = await saveThenChange();
    page.saveNow();
    await act(async () => {
      await page.current().handleSubmitPublicProfile();
    });
    expect(page.current().publicProfileNotice).toBe(
      "Your public profile is already waiting for review.",
    );
    await page.finish(saved);
    expect(writes.map(({ location }) => location)).toEqual(["Paris", "Rome"]);
  });

  async function discardDuringSave() {
    const page = await saveThenChange();
    act(() => page.current().handleDiscard());

    return page;
  }

  it("does not send a profile save asked for after Discard, when the session ended before the discarded one stopped", async () => {
    const page = await discardDuringSave();
    act(() => page.current().updateProfile("location", "Rome"));
    page.saveNow();
    await page.expire();
    await page.comeBack();
    await page.finish(failed);
    expect(writes.map(({ location }) => location)).toEqual(["Paris"]);
    expect(page.hasUnconfirmedChange()).toBe(true);
    expect(page.current().profile.location).toBe("Rome");

    await act(async () => {
      await page.current().handleSave();
    });
    expect(writes.map(({ location }) => location)).toEqual(["Paris", "Rome"]);
  });

  it.each([
    {
      reason: "the phone number is not one",
      field: "phone",
      held: "abc",
      stopped: "abc",
      press: "handleSave",
    },
    {
      reason: "nothing is left to publish",
      field: "ministryFocus",
      held: "Clean water",
      stopped: "",
      press: "handleSubmitPublicProfile",
    },
  ] as const)(
    "sends a profile save at the first press after the return, when one asked for after Discard was stopped because $reason",
    async ({ field, held, stopped, press }) => {
      reviewState = "draft";
      const page = await discardDuringSave();
      act(() => page.current().updateProfile("location", "Rome"));
      act(() => page.current().updateProfile(field, held));
      const pressed: Promise<void>[] = [];
      act(() => {
        pressed.push(page.current()[press]());
      });
      act(() => page.current().updateProfile(field, stopped));
      await page.finish(failed);
      await Promise.all(pressed);
      expect(writes.map(({ location }) => location)).toEqual(["Paris"]);
      expect(page.current().isSaving).toBe(false);

      await page.expire();
      await page.comeBack();
      act(() => page.current().updateProfile(field, ""));
      await act(async () => {
        await page.current().handleSave();
      });
      expect(writes.map(({ location }) => location)).toEqual(["Paris", "Rome"]);
      expect(page.current().hasChanges).toBe(false);
    },
  );

  it("keeps the typed profile when a withdrawal's refusal arrives after the return", async () => {
    const page = await openProfile();
    const settle = answerLater();
    let withdrawing = Promise.resolve();
    act(() => {
      withdrawing = page.current().handleWithdraw();
    });
    await elapse(0);
    expect(writes).toHaveLength(1);
    await page.expire();
    await page.comeBack();
    await settle(refused);
    await act(async () => {
      await withdrawing;
    });
    expect(page.current().profile.location).toBe("Paris");
    expect(page.current().canWrite).toBe(true);
    expect(page.current().isWithdrawing).toBe(false);
  });
});
