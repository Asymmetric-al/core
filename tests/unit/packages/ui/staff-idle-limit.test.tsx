// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { isCallable, isObjectValue } from "../../../../packages/ui/lib/guards";
import type { StaffDeadlines } from "../../../../packages/database/session-activity";
import { registerSessionEndCleanup } from "../../../../packages/auth/client-session";
import {
  lastSentAt,
  STAFF_ACTIVITY_SENT_KEY,
  StaffIdleLimit as IdleLimit,
} from "../../../../packages/ui/components/staff-idle-limit";

type Claim =
  typeof import("../../../../packages/database/document-reload-claim");

type SignOut =
  typeof import("../../../../packages/auth/client-signout").signOutOnServer;

let claims: Claim;

const h = {
  activity:
    vi.fn<(path: string, init: RequestInit) => Response | Promise<Response>>(),
  reloadDocument: vi.fn(),
  requestDocumentReload: vi.fn<Claim["requestDocumentReload"]>(),
  signOutOnServer: vi.fn<SignOut>(),
};

function StaffIdleLimit(props: React.ComponentProps<typeof IdleLimit>) {
  return <IdleLimit {...props} requestReload={h.requestDocumentReload} />;
}

const unexpectedRequests: string[] = [];

const START = Date.parse("2026-12-05T10:00:00Z");
const MINUTE = 60_000;

const at = (minutes: number) =>
  new Date(START + minutes * MINUTE).toISOString();

function freshDeadlines(): StaffDeadlines {
  return { idleEndsAt: at(60), endsAt: at(600), checkedAt: at(0) };
}

function pendingResponse() {
  let respond: (response: Response) => void;

  const promise = new Promise<Response>((resolve) => {
    respond = resolve;
  });

  return {
    promise,
    resolve(response: Response) {
      respond(response);
    },
  };
}

function expired() {
  return Response.json({ code: "SESSION_EXPIRED" }, { status: 401 });
}

function answer(
  idleEndsAt: string,
  endsAt: string | null = at(600),
  checkedAt = new Date().toISOString(),
) {
  if (
    Date.parse(checkedAt) >= Date.parse(idleEndsAt) ||
    (endsAt && Date.parse(checkedAt) >= Date.parse(endsAt))
  ) {
    return expired();
  }

  return Response.json({ idleEndsAt, endsAt, checkedAt });
}

function clockTime(time: number) {
  return new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
  }).format(time);
}

function calls(method: string) {
  return h.activity.mock.calls.filter(
    ([path, init]) => path === "/api/auth/activity" && init?.method === method,
  );
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function person(type: string, init: { key?: string; repeat?: boolean } = {}) {
  const add = vi.mocked(window.addEventListener);
  const remove = vi.mocked(window.removeEventListener);

  const order = [
    ...add.mock.calls.map((call, i) => {
      const sequence = add.mock.invocationCallOrder[i];
      assert.isDefined(sequence);

      return [sequence, true, call] as const;
    }),
    ...remove.mock.calls.map((call, i) => {
      const sequence = remove.mock.invocationCallOrder[i];
      assert.isDefined(sequence);

      return [sequence, false, call] as const;
    }),
  ].sort((a, b) => a[0] - b[0]);

  const live = new Set<EventListener>();

  for (const [, added, [name, listener, options]] of order) {
    if (name !== type || !isCallable(listener)) {
      continue;
    }

    if (!added) {
      live.delete(listener);
    } else if (
      isObjectValue(options) &&
      options.capture === true &&
      "passive" in options &&
      options.passive === true
    ) {
      live.add(listener);
    }
  }

  const event = { type, isTrusted: true, repeat: false, ...init };

  for (const listener of live) {
    // @ts-expect-error AL-2728: A synthetic DOM Event cannot set isTrusted, so dispatch the trusted activity record to the actual registered listener.
    listener(event);
  }
}

async function closed(name?: string) {
  const open = () =>
    screen.queryByRole("alertdialog", name === undefined ? {} : { name });

  for (let frame = 0; frame < 30 && open(); frame++) {
    await act(async () => {
      await new Promise((resolve) => {
        requestAnimationFrame(resolve);
      });
      await vi.advanceTimersByTimeAsync(50);
    });
  }

  return open();
}

const concealed = () =>
  document.querySelector("[data-staff-session-concealed]") !== null;

const concealedInPrint = () =>
  document.querySelector("[data-staff-session-ended]") !== null;

function endedDialog() {
  return screen.getByRole("alertdialog", { name: "Your session has ended" });
}

async function initialFocusIn(dialog: HTMLElement) {
  for (
    let frame = 0;
    frame < 30 && !dialog.contains(document.activeElement);
    frame++
  ) {
    await act(async () => {
      await new Promise((resolve) => {
        requestAnimationFrame(resolve);
      });
    });
  }

  return document.activeElement;
}

beforeEach(async () => {
  vi.resetModules();
  claims = await import("../../../../packages/database/document-reload-claim");
  window.sessionStorage.clear();
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "Date", "performance"],
  });
  vi.setSystemTime(START);
  vi.spyOn(window, "addEventListener");
  vi.spyOn(window, "removeEventListener");
  window.localStorage.clear();
  unexpectedRequests.length = 0;
  vi.stubGlobal(
    "location",
    Object.assign(new URL(window.location.href), { reload: h.reloadDocument }),
  );
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      if (input === "/api/auth/signout" && init?.method === "POST") {
        const result = await h.signOutOnServer();

        return result.ok
          ? Response.json({})
          : Response.json({ error: result.message }, { status: 503 });
      }

      if (
        input !== "/api/auth/activity" ||
        (init?.method !== "GET" && init?.method !== "POST")
      ) {
        unexpectedRequests.push(
          input instanceof Request ? input.url : String(input),
        );
        throw new Error("Unexpected idle limit request");
      }

      return await h.activity(input, init);
    },
  );
  h.activity.mockReset().mockImplementation(async () => answer(at(60)));
  h.reloadDocument.mockReset();
  h.requestDocumentReload
    .mockReset()
    .mockImplementation(claims.requestDocumentReload);
  h.signOutOnServer.mockReset().mockResolvedValue({ ok: true });
});

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();

  if (unexpectedRequests.length > 0) {
    throw new Error(
      `Unexpected idle limit requests: ${unexpectedRequests.join(", ")}`,
    );
  }
});

describe("the staff idle limit on a page", () => {
  it("stays quiet and sends nothing while the deadline is more than 5 minutes away", async () => {
    render(
      <StaffIdleLimit
        appName="Mission Control"
        deadlines={{ idleEndsAt: at(60), endsAt: at(600), checkedAt: at(0) }}
      />,
    );
    await advance(54 * MINUTE);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(h.activity).not.toHaveBeenCalled();
  });

  it("sends no activity signal for input a script made", async () => {
    render(
      <StaffIdleLimit
        appName="Mission Control"
        deadlines={{ idleEndsAt: at(60), endsAt: at(600), checkedAt: at(0) }}
      />,
    );
    await advance(10 * MINUTE);
    fireEvent.pointerDown(document.body);
    fireEvent.keyDown(document.body, { key: "a" });
    fireEvent.click(document.body);
    expect(calls("POST")).toEqual([]);
  });

  it("re-reads the deadline 5 minutes before it, then warns once with the app's name and counts down by the minute", async () => {
    render(
      <StaffIdleLimit
        appName="Mission Control"
        deadlines={{ idleEndsAt: at(60), endsAt: at(600), checkedAt: at(0) }}
      />,
    );
    await advance(55 * MINUTE);
    expect(calls("GET")).toHaveLength(1);
    expect(calls("POST")).toEqual([]);
    const dialog = screen.getByRole("alertdialog");

    const descriptionNode = dialog.querySelector(
      "[data-slot=alert-dialog-description]",
    );

    assert.isNotNull(descriptionNode);
    const description = descriptionNode.textContent;

    expect(description).toContain("Mission Control");
    expect(description).toContain("60 minutes without activity");
    expect(screen.getByTestId("staff-idle-limit-countdown").textContent).toBe(
      "5 minutes left",
    );
    const countdown = screen.getByTestId("staff-idle-limit-countdown");
    expect(countdown.closest("[aria-live]")).toBeNull();
    expect(countdown.getAttribute("role")).toBeNull();
    await advance(MINUTE);
    expect(countdown.textContent).toBe("4 minutes left");

    const updatedDescription = dialog.querySelector(
      "[data-slot=alert-dialog-description]",
    );

    assert.isNotNull(updatedDescription);
    expect(updatedDescription.textContent).toBe(description);
  });

  it("does not warn when the re-read finds work in another tab moved the deadline", async () => {
    h.activity.mockImplementation(async () => answer(at(90)));
    render(
      <StaffIdleLimit
        appName="Mission Control"
        deadlines={{ idleEndsAt: at(60), endsAt: at(600), checkedAt: at(0) }}
      />,
    );
    await advance(55 * MINUTE);
    expect(calls("GET")).toHaveLength(1);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await advance(30 * MINUTE);
    expect(calls("GET")).toHaveLength(2);
  });

  it("Stay signed in sends the activity signal and returns focus where it was", async () => {
    const before = document.createElement("button");
    before.textContent = "Where I was";
    document.body.append(before);
    before.focus();
    render(
      <StaffIdleLimit
        appName="Missionary Dashboard"
        deadlines={{ idleEndsAt: at(60), endsAt: at(600), checkedAt: at(0) }}
      />,
    );
    await advance(55 * MINUTE);
    screen.getByRole("alertdialog");
    h.activity.mockImplementation(async () => answer(at(115)));
    fireEvent.click(screen.getByRole("button", { name: "Stay signed in" }));
    await advance(1000);
    const [post] = calls("POST");
    assert.isDefined(post);
    expect(new Headers(post[1].headers).get("x-asym-activity")).toBe("1");
    await expect(closed()).resolves.toBeNull();
    expect(document.activeElement).toBe(before);
    await advance(10 * MINUTE);
    expect(h.reloadDocument).not.toHaveBeenCalled();
    before.remove();
  });

  it("reloads the page at the deadline when nobody answers", async () => {
    render(
      <StaffIdleLimit
        appName="Mission Control"
        deadlines={{ idleEndsAt: at(60), endsAt: at(600), checkedAt: at(0) }}
      />,
    );
    await advance(59 * MINUTE);
    expect(h.reloadDocument).not.toHaveBeenCalled();
    await advance(MINUTE);
    expect(h.reloadDocument).toHaveBeenCalledOnce();
    expect(calls("POST")).toEqual([]);
  });

  it("warns of the 12-hour limit without offering to stay, and reloads at it", async () => {
    h.activity.mockImplementation(async () => answer(at(60), at(30)));
    render(
      <StaffIdleLimit
        appName="Mission Control"
        deadlines={{ idleEndsAt: at(60), endsAt: at(30), checkedAt: at(0) }}
      />,
    );
    await advance(25 * MINUTE);
    const dialog = screen.getByRole("alertdialog");
    expect(dialog.textContent).toContain("12 hours after you sign in");
    expect(screen.queryByRole("button", { name: "Stay signed in" })).toBeNull();
    expect(calls("GET")).toEqual([]);
    await advance(5 * MINUTE);
    expect(h.reloadDocument).toHaveBeenCalledOnce();
  });

  it("successful sign-out requests the bounded reload even when its claim is already taken", async () => {
    render(
      <StaffIdleLimit
        appName="Mission Control"
        deadlines={{ idleEndsAt: at(60), endsAt: at(600), checkedAt: at(0) }}
      />,
    );
    await advance(55 * MINUTE);
    screen.getByRole("alertdialog");
    expect(claims.claimDocumentReload("refused")).toBe(true);
    h.signOutOnServer.mockResolvedValue({ ok: true });
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await advance(0);
    expect(h.signOutOnServer).toHaveBeenCalledOnce();
    expect(h.requestDocumentReload).toHaveBeenCalledExactlyOnceWith("refused");
    expect(h.reloadDocument).not.toHaveBeenCalled();
  });

  it("a sign-out the server does not confirm is reported, can be tried again, and leaves the session kept", async () => {
    render(
      <StaffIdleLimit
        appName="Mission Control"
        deadlines={{ idleEndsAt: at(60), endsAt: at(600), checkedAt: at(0) }}
      />,
    );
    await advance(55 * MINUTE);
    screen.getByRole("alertdialog");
    h.signOutOnServer.mockResolvedValue({
      ok: false,
      message: "Unable to sign out. Please try again.",
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await advance(0);
    expect(h.reloadDocument).not.toHaveBeenCalled();
    screen.getByRole("alertdialog");
    expect(screen.getByRole("alert").textContent).toBe(
      "Unable to sign out. Please try again.",
    );

    h.signOutOnServer.mockResolvedValue({ ok: true });
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await advance(0);
    expect(h.signOutOnServer).toHaveBeenCalledTimes(2);
    expect(h.reloadDocument).toHaveBeenCalledOnce();
  });

  it("a sign-out request that rejects is shown as the sign-out failure and can be tried again", async () => {
    const { signOutOnServer } =
      await import("../../../../packages/auth/client-signout");

    const rejectOnce = vi
      .fn(signOutOnServer)
      .mockRejectedValueOnce(new Error("sign-out exploded"));

    render(
      <StaffIdleLimit
        signOutOperation={rejectOnce}
        appName="Mission Control"
        deadlines={{ idleEndsAt: at(60), endsAt: at(600), checkedAt: at(0) }}
      />,
    );
    await advance(55 * MINUTE);
    screen.getByRole("alertdialog");

    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await advance(0);
    expect(h.reloadDocument).not.toHaveBeenCalled();
    screen.getByRole("alertdialog");
    expect(screen.getByRole("alert").textContent).toBe(
      "Unable to sign out. Please try again.",
    );

    h.signOutOnServer.mockResolvedValue({ ok: true });
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await advance(0);
    expect(rejectOnce).toHaveBeenCalledTimes(2);
    expect(h.signOutOnServer).toHaveBeenCalledOnce();
    expect(h.reloadDocument).toHaveBeenCalledOnce();
  });

  it("after a failed sign-out, Stay signed in still keeps the session", async () => {
    render(
      <StaffIdleLimit
        appName="Mission Control"
        deadlines={{ idleEndsAt: at(60), endsAt: at(600), checkedAt: at(0) }}
      />,
    );
    await advance(55 * MINUTE);
    h.signOutOnServer.mockResolvedValue({ ok: false });
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await advance(0);
    h.activity.mockImplementation(async () => answer(at(115)));
    fireEvent.click(screen.getByRole("button", { name: "Stay signed in" }));
    await advance(1000);
    expect(calls("POST")).toHaveLength(1);
    await expect(closed()).resolves.toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(h.reloadDocument).not.toHaveBeenCalled();
  });
});

describe("what the ended session left in the browser", () => {
  it("is removed at the deadline, before the reload", async () => {
    const ended = vi.fn<() => void>();
    const stop = registerSessionEndCleanup(ended);
    render(
      <StaffIdleLimit
        appName="Mission Control"
        deadlines={{ idleEndsAt: at(60), endsAt: at(600), checkedAt: at(0) }}
      />,
    );
    await advance(59 * MINUTE);
    expect(ended).not.toHaveBeenCalled();
    await advance(MINUTE);
    expect(ended).toHaveBeenCalledWith();
    const callOrder = h.reloadDocument.mock.invocationCallOrder[0];
    assert.isDefined(callOrder);
    expect(ended.mock.invocationCallOrder[0]).toBeLessThan(callOrder);
    stop();
  });

  it.each([
    ["confirms it", { ok: true }],
    [
      "does not confirm it",
      { ok: false, message: "Unable to sign out. Please try again." },
    ],
  ])(
    "is removed when Sign out is pressed and the server %s",
    async (_case, reply) => {
      const ended = vi.fn<() => void>();
      const stop = registerSessionEndCleanup(ended);
      render(
        <StaffIdleLimit
          appName="Mission Control"
          deadlines={{ idleEndsAt: at(60), endsAt: at(600), checkedAt: at(0) }}
        />,
      );
      await advance(55 * MINUTE);
      h.signOutOnServer.mockResolvedValue(reply);
      fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
      await advance(0);
      expect(ended).toHaveBeenCalledOnce();
      stop();
    },
  );
});

describe("a person's input", () => {
  it("sends the activity signal for a person's own key press", async () => {
    render(
      <StaffIdleLimit
        appName="Mission Control"
        deadlines={{ idleEndsAt: at(60), endsAt: at(600), checkedAt: at(0) }}
      />,
    );
    await advance(10 * MINUTE);
    person("keydown", { key: "a" });
    await advance(0);
    expect(calls("POST")).toHaveLength(1);
  });

  it("a key held down counts once: its repeats send nothing however long it is held", async () => {
    render(
      <StaffIdleLimit
        appName="Mission Control"
        deadlines={{ idleEndsAt: at(60), endsAt: at(600), checkedAt: at(0) }}
      />,
    );
    await advance(10 * MINUTE);
    person("keydown", { key: "a" });
    await advance(0);

    for (let minute = 11; minute <= 50; minute++) {
      await advance(MINUTE);
      person("keydown", { key: "a", repeat: true });
    }

    await advance(0);
    expect(calls("POST")).toHaveLength(1);
  });
});

describe("a renewal", () => {
  let deadlines = freshDeadlines();
  beforeEach(() => {
    deadlines = freshDeadlines();
  });

  it("that failed does not hold back the next one", async () => {
    render(<StaffIdleLimit appName="Mission Control" deadlines={deadlines} />);
    await advance(10 * MINUTE);
    h.activity.mockImplementation(
      async () => new Response(null, { status: 503 }),
    );
    person("pointerdown");
    await advance(0);
    h.activity.mockImplementation(async () => answer(at(71)));
    await advance(MINUTE);
    person("pointerdown");
    await advance(0);
    expect(calls("POST")).toHaveLength(2);
  });

  it("is told to other tabs only once it succeeded", async () => {
    let renew: (response: Response) => void = () => {};

    h.activity.mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          renew = resolve;
        }),
    );
    render(<StaffIdleLimit appName="Mission Control" deadlines={deadlines} />);
    await advance(10 * MINUTE);
    person("pointerdown");
    await advance(0);
    expect(calls("POST")).toHaveLength(1);
    expect(window.localStorage.getItem(STAFF_ACTIVITY_SENT_KEY)).toBeNull();
    renew(answer(at(70)));
    await advance(0);
    const stored = window.localStorage.getItem(STAFF_ACTIVITY_SENT_KEY);
    assert.isNotNull(stored);
    expect(JSON.parse(stored)).toEqual({
      at: START + 10 * MINUTE,
      deadlines: { idleEndsAt: at(70), endsAt: at(600), checkedAt: at(10) },
    });
  });

  it("that failed is told to no other tab", async () => {
    h.activity.mockImplementation(
      async () => new Response(null, { status: 503 }),
    );
    render(<StaffIdleLimit appName="Mission Control" deadlines={deadlines} />);
    await advance(10 * MINUTE);
    person("pointerdown");
    await advance(0);
    expect(calls("POST")).toHaveLength(1);
    expect(window.localStorage.getItem(STAFF_ACTIVITY_SENT_KEY)).toBeNull();
  });

  it("is not undone by an answer the server gave before it", async () => {
    let answerRead: (response: Response) => void = () => {};

    h.activity.mockImplementation(async (_path, init) =>
      init?.method === "GET"
        ? await new Promise<Response>((resolve) => {
            answerRead = resolve;
          })
        : answer(at(110)),
    );
    render(<StaffIdleLimit appName="Mission Control" deadlines={deadlines} />);
    await advance(50 * MINUTE);
    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: STAFF_ACTIVITY_SENT_KEY,
          newValue: String(Date.now()),
        }),
      );
    });
    await advance(1000);
    expect(calls("GET")).toHaveLength(1);
    person("pointerdown");
    await advance(0);
    expect(calls("POST")).toHaveLength(1);
    answerRead(answer(at(60), at(600), at(50)));
    await advance(0);
    h.activity.mockImplementation(async () => {
      throw new TypeError("offline");
    });
    await advance(11 * MINUTE);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(h.reloadDocument).not.toHaveBeenCalled();
  });
});

describe("a device whose clock differs from the server's", () => {
  it("10 minutes fast: warns 5 minutes before the server's deadline, names it on the device's clock, and reloads once", async () => {
    vi.setSystemTime(START + 10 * MINUTE);
    h.activity.mockImplementation(async () =>
      answer(at(60), at(600), new Date(Date.now() - 10 * MINUTE).toISOString()),
    );
    render(
      <StaffIdleLimit
        appName="Mission Control"
        deadlines={{ idleEndsAt: at(60), endsAt: at(600), checkedAt: at(0) }}
      />,
    );
    await advance(54 * MINUTE);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(h.activity).not.toHaveBeenCalled();
    await advance(MINUTE);
    expect(screen.getByRole("alertdialog").textContent).toContain(
      `You will be signed out at ${clockTime(START + 70 * MINUTE)}.`,
    );
    expect(screen.getByTestId("staff-idle-limit-countdown").textContent).toBe(
      "5 minutes left",
    );
    await advance(4 * MINUTE);
    expect(h.reloadDocument).not.toHaveBeenCalled();
    await advance(MINUTE + 1000);
    expect(h.reloadDocument).toHaveBeenCalledOnce();
    await advance(MINUTE);
    expect(h.reloadDocument).toHaveBeenCalledOnce();
  });

  it("10 minutes slow: still warns 5 minutes before the server's deadline", async () => {
    vi.setSystemTime(START - 10 * MINUTE);
    h.activity.mockImplementation(async () =>
      answer(at(60), at(600), new Date(Date.now() + 10 * MINUTE).toISOString()),
    );
    render(
      <StaffIdleLimit
        appName="Mission Control"
        deadlines={{ idleEndsAt: at(60), endsAt: at(600), checkedAt: at(0) }}
      />,
    );
    await advance(55 * MINUTE);
    expect(screen.getByRole("alertdialog").textContent).toContain(
      `You will be signed out at ${clockTime(START + 50 * MINUTE)}.`,
    );
    await advance(5 * MINUTE + 1000);
    expect(h.reloadDocument).toHaveBeenCalledOnce();
  });
});

describe("confirming a staff session", () => {
  const due = { idleEndsAt: at(0), endsAt: at(600), checkedAt: at(0) };

  it.each([61, 480])(
    "dates the real request even when timeOrigin lags by %i minutes",
    async (lag) => {
      Object.defineProperty(performance, "timeOrigin", {
        value: START - lag * MINUTE,
        configurable: true,
      });

      const entry = {
        entryType: "navigation",
        name: document.URL,
        startTime: 0,
        duration: 0,
        requestStart: 20,
      };

      vi.spyOn(performance, "getEntriesByType").mockReturnValue([
        { ...entry, toJSON: () => entry },
      ]);
      const deadlines = { ...due, idleEndsAt: at(60) };
      const container = document.createElement("div");
      container.innerHTML = renderToString(
        <StaffIdleLimit
          deadlines={{ ...deadlines }}
          appName="Mission Control"
        />,
      );
      document.body.append(container);
      await advance(2000);
      let root: ReturnType<typeof hydrateRoot> | undefined;
      await act(async () => {
        root = hydrateRoot(
          container,
          <StaffIdleLimit deadlines={deadlines} appName="Mission Control" />,
        );
      });

      try {
        await advance(0);
        expect(h.activity).not.toHaveBeenCalled();
        expect(h.reloadDocument).not.toHaveBeenCalled();
        expect(document.body.textContent).not.toContain(
          "Your session has ended",
        );
      } finally {
        act(() => root?.unmount());
        container.remove();
        expect(Reflect.deleteProperty(performance, "timeOrigin")).toBe(true);
      }
    },
  );

  it("hides the page without loading an external stylesheet", async () => {
    const pending = pendingResponse();
    h.activity.mockReturnValueOnce(pending.promise);

    const { container } = render(
      <StaffIdleLimit deadlines={{ ...due }} appName="Mission Control" />,
    );

    await advance(0);
    expect(getComputedStyle(container).display).toBe("none");
    await act(async () => pending.resolve(answer(at(60))));
    expect(getComputedStyle(container).display).not.toBe("none");
  });

  it("conceals in the same task as the deadline GET and as scheduling the unavailable retry", async () => {
    const marker = () =>
      document.querySelector("[data-staff-session-concealed]") !== null;

    const pending = pendingResponse();
    const observations: [string, boolean][] = [];
    h.activity.mockImplementationOnce(() => {
      observations.push(["deadline GET", marker()]);

      return pending.promise;
    });
    render(<StaffIdleLimit deadlines={{ ...due }} appName="Mission Control" />);
    const schedule = globalThis.setTimeout.bind(globalThis);
    vi.spyOn(window, "setTimeout").mockImplementation(
      (callback, delay, ...args) => {
        if (delay === 10_000) {
          observations.push(["unavailable retry", marker()]);
        }

        return schedule(callback, delay, ...args);
      },
    );
    await act(async () => pending.resolve(new Response(null, { status: 503 })));
    expect(observations).toEqual([
      ["deadline GET", true],
      ["unavailable retry", true],
    ]);
  });

  it("returns keyboard focus to the original field after the status dialog closes", async () => {
    render(<input aria-label="Draft" defaultValue="Unfinished" />);
    const field = screen.getByRole("textbox", { name: "Draft" });
    field.focus();
    const nextAnswer = () => answer(at(60));
    h.activity
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockImplementationOnce(nextAnswer);
    render(<StaffIdleLimit deadlines={{ ...due }} appName="Mission Control" />);
    await advance(0);
    const reload = screen.getByRole("button", { name: "Reload page" });
    reload.focus();
    expect(document.activeElement).toBe(reload);
    await advance(10_000);
    expect(document.activeElement).toBe(field);
  });

  it("returns focus to the field focused before the idle warning opened when the deadline check finds a renewal", async () => {
    render(<input aria-label="Draft" defaultValue="Unfinished" />);
    const field = screen.getByRole("textbox", { name: "Draft" });
    field.focus();
    render(
      <StaffIdleLimit
        appName="Mission Control"
        deadlines={{ idleEndsAt: at(60), endsAt: at(600), checkedAt: at(0) }}
      />,
    );
    await advance(55 * MINUTE + 10_000);

    const warningDialog = screen.getByRole("alertdialog", {
      name: "Are you still there?",
    });

    const stay = within(warningDialog).getByRole("button", {
      name: "Stay signed in",
    });

    stay.focus();
    expect(document.activeElement).toBe(stay);
    const renewal = pendingResponse();
    h.activity.mockReturnValueOnce(renewal.promise);
    await advance(4 * MINUTE + 50_000);
    expect(calls("GET")).toHaveLength(2);

    const checking = screen.getByRole("alertdialog", {
      name: "Checking your session",
    });

    expect(checking.contains(await initialFocusIn(checking))).toBe(true);
    await act(async () => renewal.resolve(answer(at(120))));
    await expect(closed()).resolves.toBeNull();
    expect(concealed()).toBe(false);
    expect(calls("POST")).toHaveLength(0);
    expect(document.activeElement).toBe(field);
  });

  it("says once, inside the dialog, that the session could not be verified, and leaves focus on its button through the retries", async () => {
    const first = pendingResponse();

    const delayedUnavailable = () =>
      new Promise<Response>((resolve) => {
        window.setTimeout(
          () => resolve(new Response(null, { status: 503 })),
          1000,
        );
      });

    h.activity
      .mockReturnValueOnce(first.promise)
      .mockImplementation(delayedUnavailable);
    render(<StaffIdleLimit deadlines={{ ...due }} appName="Mission Control" />);
    await advance(0);

    const dialog = screen.getByRole("alertdialog", {
      name: "Checking your session",
    });

    const region = within(dialog).getByRole("status");
    expect(region.getAttribute("aria-live")).toBe("polite");
    expect(region.textContent).toBe("");
    const reload = within(dialog).getByRole("button", { name: "Reload page" });
    reload.focus();
    const said: string[] = [];

    const observer = new MutationObserver(() => {
      said.push(region.textContent ?? "");
    });

    observer.observe(region, {
      childList: true,
      characterData: true,
      subtree: true,
    });

    try {
      await act(async () => first.resolve(new Response(null, { status: 503 })));
      expect(
        screen.getByRole("alertdialog", {
          name: "Unable to verify your session",
        }),
      ).toBe(dialog);
      expect(region.textContent).toBe(
        "Unable to verify your session. Trying again.",
      );
      expect(document.activeElement).toBe(reload);

      for (let retry = 0; retry < 2; retry++) {
        await advance(10_000);
        expect(
          screen.getByRole("alertdialog", { name: "Checking your session" }),
        ).toBe(dialog);
        expect(region.textContent).toBe(
          "Unable to verify your session. Trying again.",
        );
        await advance(1000);
      }

      expect(calls("GET")).toHaveLength(3);
      expect(region.isConnected).toBe(true);
      expect(said).toEqual(["Unable to verify your session. Trying again."]);
      expect(document.activeElement).toBe(reload);
    } finally {
      observer.disconnect();
    }
  });

  it.each([
    ["live", () => answer(at(60))],
    ["unrestricted", () => Response.json({ idleEndsAt: null, endsAt: null })],
  ] as const)(
    "announces the %s return once, only after concealment lifts",
    async (_state, reply) => {
      h.activity
        .mockResolvedValueOnce(new Response(null, { status: 503 }))
        .mockImplementationOnce(reply);
      render(
        <StaffIdleLimit deadlines={{ ...due }} appName="Mission Control" />,
      );
      await advance(0);

      const region = document.querySelector(
        '[role="status"][aria-live="polite"]',
      );

      expect(region).not.toBeNull();
      assert.isNotNull(region);
      expect(region.textContent).toBe("");
      const events: string[] = [];

      const observer = new MutationObserver((records) => {
        for (const record of records) {
          if (record.type === "attributes") {
            events.push("concealment lifted");
          } else if (region.contains(record.target) && region.textContent) {
            events.push(region.textContent);
          }
        }
      });

      observer.observe(document.body, {
        attributeFilter: ["data-staff-session-concealed"],
        childList: true,
        characterData: true,
        subtree: true,
      });

      try {
        await advance(10_000);
        expect(
          document.querySelector("[data-staff-session-concealed]"),
        ).toBeNull();
        await advance(10_000);
        expect(events).toEqual([
          "concealment lifted",
          "Session verified. You can continue working.",
        ]);
      } finally {
        observer.disconnect();
      }
    },
  );

  it("accepts a live expiry check and schedules the returned deadline", async () => {
    render(<StaffIdleLimit deadlines={{ ...due }} appName="Mission Control" />);
    await advance(0);
    expect(calls("GET")).toHaveLength(1);
    expect(calls("POST")).toHaveLength(0);
    expect(h.reloadDocument).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await advance(55 * MINUTE);
    expect(
      screen.getByRole("alertdialog", { name: "Are you still there?" }),
    ).toBeTruthy();
  });

  it("ends once on a server refusal and respects an already claimed reload", async () => {
    const clean = vi.fn<() => void>();
    const unregister = registerSessionEndCleanup(clean);
    expect(claims.claimDocumentReload("refused")).toBe(true);
    h.activity.mockResolvedValue(expired());

    try {
      render(
        <StaffIdleLimit deadlines={{ ...due }} appName="Mission Control" />,
      );
      await advance(0);
      fireEvent(document, new Event("visibilitychange"));
      person("click");
      await advance(MINUTE);
      expect(calls("GET")).toHaveLength(1);
      expect(calls("POST")).toHaveLength(0);
      expect(clean).toHaveBeenCalledOnce();
      expect(h.requestDocumentReload).toHaveBeenCalledExactlyOnceWith(
        "refused",
      );
      expect(h.reloadDocument).not.toHaveBeenCalled();
      expect(screen.getByText("Your session has ended")).toBeTruthy();
    } finally {
      unregister();
    }
  });

  it.each([
    ["live", () => answer(at(60))],
    ["unrestricted", () => Response.json({ idleEndsAt: null, endsAt: null })],
  ] as const)(
    "locks the page on an unavailable check and restores a %s session without renewing",
    async (_state, reply) => {
      h.activity
        .mockResolvedValueOnce(new Response(null, { status: 503 }))
        .mockImplementationOnce(reply);
      render(
        <StaffIdleLimit deadlines={{ ...due }} appName="Mission Control" />,
      );
      await advance(0);
      expect(
        screen.getByRole("alertdialog", { name: /session/i }),
      ).toBeTruthy();
      expect(screen.queryByText("Your session has ended")).toBeNull();
      expect(
        document.querySelector("[data-staff-session-concealed]"),
      ).not.toBeNull();
      person("click");
      await advance(10_000);
      expect(calls("POST")).toHaveLength(0);
      expect(calls("GET")).toHaveLength(2);
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(
        document.querySelector("[data-staff-session-concealed]"),
      ).toBeNull();
      expect(h.reloadDocument).not.toHaveBeenCalled();
    },
  );

  it("keeps checking when a 401 does not confirm session expiry", async () => {
    h.activity.mockResolvedValueOnce(Response.json({}, { status: 401 }));
    render(<StaffIdleLimit deadlines={{ ...due }} appName="Mission Control" />);
    await advance(0);
    expect(
      screen.getByRole("alertdialog", {
        name: "Unable to verify your session",
      }),
    ).toBeTruthy();
    expect(h.requestDocumentReload).not.toHaveBeenCalled();
  });

  it("requires both null deadlines to treat a session as unrestricted", async () => {
    h.activity
      .mockResolvedValueOnce(
        Response.json({ idleEndsAt: null, endsAt: at(600) }),
      )
      .mockResolvedValueOnce(answer(at(60), null));
    render(<StaffIdleLimit deadlines={{ ...due }} appName="Mission Control" />);
    await advance(0);
    expect(
      screen.getByRole("alertdialog", {
        name: "Unable to verify your session",
      }),
    ).toBeTruthy();
    await advance(10_000);
    person("click");
    await advance(0);
    expect(calls("POST")).toHaveLength(1);
  });

  it("uses the renewed deadline instead of checking the former deadline", async () => {
    render(
      <StaffIdleLimit
        deadlines={{ ...due, idleEndsAt: at(60) }}
        appName="Mission Control"
      />,
    );
    await advance(50 * MINUTE);
    h.activity.mockImplementation(async () => answer(at(110)));
    person("click");
    await advance(0);
    await advance(11 * MINUTE);
    expect(calls("POST")).toHaveLength(1);
    expect(calls("GET")).toHaveLength(0);
    expect(h.reloadDocument).not.toHaveBeenCalled();
  });

  it("keeps a restored page locked until the server answers even if the wall clock moves back", async () => {
    h.activity.mockResolvedValue(new Response(null, { status: 503 }));
    render(
      <StaffIdleLimit
        deadlines={{ ...due, idleEndsAt: at(60) }}
        appName="Mission Control"
      />,
    );
    vi.setSystemTime(START + 480 * MINUTE);
    fireEvent(window, new PageTransitionEvent("pageshow", { persisted: true }));
    await advance(0);
    vi.setSystemTime(START);
    fireEvent(document, new Event("visibilitychange"));
    await advance(0);
    expect(screen.getByRole("alertdialog", { name: /session/i })).toBeTruthy();
    expect(calls("POST")).toHaveLength(0);
    expect(h.reloadDocument).not.toHaveBeenCalled();
  });

  it("ends at once on a refused activity signal before the estimated deadline", async () => {
    h.activity.mockResolvedValue(expired());
    render(
      <StaffIdleLimit
        deadlines={{ ...due, idleEndsAt: at(60) }}
        appName="Mission Control"
      />,
    );
    person("click");
    await advance(0);
    expect(screen.getByText("Your session has ended")).toBeTruthy();
    expect(h.requestDocumentReload).toHaveBeenCalledExactlyOnceWith("refused");
  });
});

describe("closing the warning", () => {
  it.each([
    [
      "Continue",
      () => fireEvent.click(screen.getByRole("button", { name: "Continue" })),
    ],
    [
      "Escape",
      () =>
        fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" }),
    ],
  ])(
    "acknowledges the 12-hour notice with %s: it does not open again for that end time, and the page still leaves then",
    async (_label, close) => {
      h.activity.mockImplementation(async () => answer(at(60), at(30)));
      render(
        <StaffIdleLimit
          appName="Mission Control"
          deadlines={{ idleEndsAt: at(60), endsAt: at(30), checkedAt: at(0) }}
        />,
      );
      await advance(25 * MINUTE);
      screen.getByRole("alertdialog");
      close();
      await expect(closed()).resolves.toBeNull();
      await advance(2 * MINUTE);
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(h.reloadDocument).not.toHaveBeenCalled();
      await advance(3 * MINUTE);
      expect(h.reloadDocument).toHaveBeenCalledOnce();
      expect(calls("POST")).toEqual([]);
    },
  );

  it("by Escape on the idle warning does what Stay signed in does", async () => {
    render(
      <StaffIdleLimit
        appName="Mission Control"
        deadlines={{ idleEndsAt: at(60), endsAt: at(600), checkedAt: at(0) }}
      />,
    );
    await advance(55 * MINUTE);
    screen.getByRole("alertdialog");
    h.activity.mockImplementation(async () => answer(at(115)));
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
    await advance(1000);
    const posts = calls("POST");
    expect(posts).toHaveLength(1);
    const post1 = posts[0];
    assert.isDefined(post1);
    expect(new Headers(post1[1].headers).get("x-asym-activity")).toBe("1");
    await expect(closed()).resolves.toBeNull();
    await advance(10 * MINUTE);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(h.reloadDocument).not.toHaveBeenCalled();
  });
});

describe("a re-read of the deadlines that never answers", () => {
  it("still warns and blocks further work while the expiry check is pending, abandons the check at its time limit, and a new check restores the page", async () => {
    let answering = false;
    h.activity.mockImplementation(
      (_path: string, init?: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          if (answering) {
            resolve(answer(at(120)));
          }

          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("The check was abandoned.", "AbortError")),
          );
        }),
    );
    render(
      <StaffIdleLimit
        appName="Mission Control"
        deadlines={{ idleEndsAt: at(60), endsAt: at(600), checkedAt: at(0) }}
      />,
    );
    await advance(55 * MINUTE);
    expect(calls("GET")).toHaveLength(1);
    await advance(30_000);
    expect(screen.getByRole("alertdialog").textContent).toContain(
      "60 minutes without activity",
    );
    await advance(4 * MINUTE + 30_000);
    expect(calls("GET")).toHaveLength(2);
    expect(
      screen.getByRole("alertdialog", { name: /checking your session/i }),
    ).toBeTruthy();
    expect(concealed()).toBe(true);
    expect(h.reloadDocument).not.toHaveBeenCalled();
    await advance(10_000);
    expect(calls("GET")).toHaveLength(2);
    expect(
      screen.getByRole("alertdialog", {
        name: "Unable to verify your session",
      }),
    ).toBeTruthy();
    expect(concealed()).toBe(true);
    answering = true;
    await advance(10_000);
    expect(calls("GET")).toHaveLength(3);
    await expect(closed()).resolves.toBeNull();
    expect(concealed()).toBe(false);
    expect(calls("POST")).toHaveLength(0);
    expect(h.reloadDocument).not.toHaveBeenCalled();
  });
});

describe("the time an answer took to arrive", () => {
  it("never makes a passed deadline look ahead when the re-read answers late", async () => {
    const lateAnswer = () =>
      new Promise<Response>((resolve) => {
        setTimeout(() => resolve(answer(at(60), at(600), at(55))), 6 * MINUTE);
      });

    h.activity.mockImplementationOnce(lateAnswer).mockResolvedValue(expired());
    render(
      <StaffIdleLimit
        appName="Mission Control"
        deadlines={{ idleEndsAt: at(60), endsAt: at(600), checkedAt: at(0) }}
      />,
    );
    await advance(61 * MINUTE);
    expect(calls("GET")).toHaveLength(2);
    expect(screen.queryByText("5 minutes left")).toBeNull();
    expect(h.reloadDocument).toHaveBeenCalledWith();
  });

  it("counts the page's own deadlines from when the page was asked for, not from when it arrived", async () => {
    h.activity.mockResolvedValue(expired());

    const element = (
      <StaffIdleLimit
        appName="Mission Control"
        deadlines={{ idleEndsAt: at(60), endsAt: at(3), checkedAt: at(0) }}
      />
    );

    Object.defineProperty(performance, "timeOrigin", {
      value: START,
      configurable: true,
    });

    const navigation = {
      entryType: "navigation",
      name: document.URL,
      startTime: 0,
      duration: 0,
      requestStart: 1000,
      toJSON() {
        return {
          entryType: this.entryType,
          name: this.name,
          startTime: this.startTime,
          duration: this.duration,
          requestStart: this.requestStart,
        };
      },
    };

    vi.spyOn(performance, "getEntriesByType").mockReturnValue([navigation]);
    const container = document.createElement("div");
    container.innerHTML = renderToString(element);
    document.body.append(container);
    await advance(6 * MINUTE);
    let root: ReturnType<typeof hydrateRoot> | undefined;

    try {
      await act(async () => {
        root = hydrateRoot(container, element);
      });
      await advance(0);
      expect(h.reloadDocument).toHaveBeenCalledOnce();
      expect(
        screen.queryByRole("alertdialog", { name: "Your session ends soon" }),
      ).toBeNull();
      endedDialog();
      expect(concealed()).toBe(true);
    } finally {
      act(() => root?.unmount());
      container.remove();
      expect(Reflect.deleteProperty(performance, "timeOrigin")).toBe(true);
    }
  });
});

describe("a device clock moved back while the page is open", () => {
  const HOURS = 60 * MINUTE;

  it("holds a present person's next input back no longer than the five-minute spacing", async () => {
    render(
      <StaffIdleLimit
        appName="Mission Control"
        deadlines={{ idleEndsAt: at(60), endsAt: at(600), checkedAt: at(0) }}
      />,
    );
    await advance(10 * MINUTE);
    person("pointerdown");
    await advance(0);
    expect(calls("POST")).toHaveLength(1);
    vi.setSystemTime(Date.now() - 3 * HOURS);
    await advance(5 * MINUTE);
    person("pointerdown");
    await advance(0);
    expect(calls("POST")).toHaveLength(2);
  });

  it("still warns 5 minutes before the server's deadline and reloads at it", async () => {
    h.activity.mockImplementation(async () =>
      answer(at(60), at(600), new Date(Date.now() + 3 * HOURS).toISOString()),
    );
    render(
      <StaffIdleLimit
        appName="Mission Control"
        deadlines={{ idleEndsAt: at(60), endsAt: at(600), checkedAt: at(0) }}
      />,
    );
    await advance(MINUTE);
    vi.setSystemTime(Date.now() - 3 * HOURS);
    await advance(54 * MINUTE);
    expect(screen.getByRole("alertdialog").textContent).toContain(
      `You will be signed out at ${clockTime(START + 60 * MINUTE - 3 * HOURS)}.`,
    );
    expect(h.reloadDocument).not.toHaveBeenCalled();
    await advance(5 * MINUTE);
    expect(h.reloadDocument).toHaveBeenCalledOnce();
  });
});

describe("round 2 of the reporter's notes", () => {
  let deadlines = freshDeadlines();
  beforeEach(() => {
    deadlines = freshDeadlines();
  });

  it("holding Enter on a focused button counts once: the clicks it repeats send nothing", async () => {
    render(<StaffIdleLimit appName="Mission Control" deadlines={deadlines} />);
    await advance(10 * MINUTE);
    person("keydown", { key: "Enter" });
    person("click");
    await advance(0);

    for (let minute = 11; minute <= 50; minute++) {
      await advance(MINUTE);
      person("keydown", { key: "Enter", repeat: true });
      person("click");
    }

    await advance(0);
    expect(calls("POST")).toHaveLength(1);
    person("keyup", { key: "Enter" });
    person("click");
    await advance(0);
    expect(calls("POST")).toHaveLength(2);
  });

  it("a tab told of a renewal takes the deadlines it was told, though its own re-read fails", async () => {
    h.activity.mockImplementation(async () => answer(at(110)));
    render(<StaffIdleLimit appName="Mission Control" deadlines={deadlines} />);
    await advance(50 * MINUTE);
    person("pointerdown");
    await advance(0);
    const told = window.localStorage.getItem(STAFF_ACTIVITY_SENT_KEY);
    cleanup();
    h.activity.mockImplementation(async () => {
      throw new TypeError("offline");
    });
    render(
      <StaffIdleLimit
        appName="Mission Control"
        deadlines={{ idleEndsAt: at(60), endsAt: at(600), checkedAt: at(50) }}
      />,
    );
    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: STAFF_ACTIVITY_SENT_KEY,
          newValue: told,
        }),
      );
    });
    await advance(11 * MINUTE);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(h.reloadDocument).not.toHaveBeenCalled();
  });

  it("in flight in one tab, holds back another tab's renewal for the same activity", async () => {
    h.activity.mockReturnValue(new Promise<Response>(() => {}));
    render(<StaffIdleLimit appName="Mission Control" deadlines={deadlines} />);
    render(
      <StaffIdleLimit appName="Mission Control" deadlines={{ ...deadlines }} />,
    );
    await advance(10 * MINUTE);
    person("pointerdown");
    await advance(0);
    expect(calls("POST")).toHaveLength(1);
  });

  it("four minutes after a renewal, a clock moved back three minutes holds the next one back no longer than five minutes", async () => {
    render(<StaffIdleLimit appName="Mission Control" deadlines={deadlines} />);
    await advance(10 * MINUTE);
    person("pointerdown");
    await advance(0);
    expect(calls("POST")).toHaveLength(1);
    await advance(4 * MINUTE);
    vi.setSystemTime(Date.now() - 3 * MINUTE);
    await advance(MINUTE);
    person("pointerdown");
    await advance(0);
    expect(calls("POST")).toHaveLength(2);
  });

  it("remounted, keeps the time base of the deadlines it was given", async () => {
    const { rerender } = render(
      <StaffIdleLimit
        key="a"
        appName="Mission Control"
        deadlines={deadlines}
      />,
    );

    await advance(30 * MINUTE);
    rerender(
      <StaffIdleLimit
        key="b"
        appName="Mission Control"
        deadlines={deadlines}
      />,
    );
    await advance(25 * MINUTE);
    expect(calls("GET")).toHaveLength(1);
    screen.getByRole("alertdialog");
    await advance(5 * MINUTE);
    expect(h.reloadDocument).toHaveBeenCalledOnce();
  });

  it("does not show an acknowledged 12-hour notice again for the same end time after a reload", async () => {
    h.activity.mockImplementation(async () => answer(at(60), at(30)));
    render(
      <StaffIdleLimit
        appName="Mission Control"
        deadlines={{ idleEndsAt: at(60), endsAt: at(30), checkedAt: at(0) }}
      />,
    );
    await advance(25 * MINUTE);
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await expect(closed()).resolves.toBeNull();
    cleanup();
    render(
      <StaffIdleLimit
        appName="Mission Control"
        deadlines={{
          idleEndsAt: at(86),
          endsAt: at(30),
          checkedAt: new Date().toISOString(),
        }}
      />,
    );
    await advance(MINUTE);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await advance(4 * MINUTE);
    expect(h.reloadDocument).toHaveBeenCalledOnce();
  });

  it("keeps a failed sign-out in view, with its retry, when another tab's renewal closes the warning meanwhile", async () => {
    let refuse: (result: { ok: false }) => void = () => {};

    h.signOutOnServer.mockImplementation(
      () =>
        new Promise((resolve) => {
          refuse = resolve;
        }),
    );
    render(<StaffIdleLimit appName="Mission Control" deadlines={deadlines} />);
    await advance(55 * MINUTE);
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    h.activity.mockImplementation(async () => answer(at(115)));
    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: STAFF_ACTIVITY_SENT_KEY,
          newValue: String(Date.now()),
        }),
      );
    });
    await advance(1000);
    await act(async () => refuse({ ok: false }));
    await advance(0);
    expect(screen.getByRole("alertdialog").textContent).toContain(
      "Unable to sign out. Please try again.",
    );
    h.signOutOnServer.mockResolvedValue({ ok: true });
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await advance(0);
    expect(h.reloadDocument).toHaveBeenCalledOnce();
  });

  it("a tab mounted before the device clock moved times another tab's renewal by its own clock, and leaves at the deadline it was told", async () => {
    h.activity.mockImplementation(async () => {
      throw new TypeError("offline");
    });
    render(<StaffIdleLimit appName="Mission Control" deadlines={deadlines} />);
    await advance(10 * MINUTE);
    vi.setSystemTime(Date.now() - 30 * MINUTE);
    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: STAFF_ACTIVITY_SENT_KEY,
          newValue: JSON.stringify({
            at: Date.now(),
            deadlines: {
              idleEndsAt: at(70),
              endsAt: at(600),
              checkedAt: at(10),
            },
          }),
        }),
      );
    });
    await advance(35 * MINUTE);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(h.reloadDocument).not.toHaveBeenCalled();
    h.activity.mockResolvedValue(expired());
    await advance(25 * MINUTE);
    expect(h.reloadDocument).toHaveBeenCalledOnce();
  });

  it("a sign-out that fails after the deadline does not bring the warning back over the ended session", async () => {
    let refuse: (result: { ok: false }) => void = () => {};

    h.signOutOnServer.mockImplementation(
      () =>
        new Promise((resolve) => {
          refuse = resolve;
        }),
    );
    render(<StaffIdleLimit appName="Mission Control" deadlines={deadlines} />);
    await advance(55 * MINUTE);
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await advance(6 * MINUTE);
    expect(h.reloadDocument).toHaveBeenCalledOnce();
    await act(async () => refuse({ ok: false }));
    await advance(0);
    await expect(closed("Are you still there?")).resolves.toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    endedDialog();
    expect(concealed()).toBe(true);
  });

  it("says the session has ended over the hidden page, and stays so, when the page does not leave at the deadline", async () => {
    render(<StaffIdleLimit appName="Mission Control" deadlines={deadlines} />);
    await advance(61 * MINUTE);
    expect(h.reloadDocument).toHaveBeenCalledOnce();
    fireEvent.click(
      within(endedDialog()).getByRole("button", { name: "Sign in again" }),
    );
    expect(h.reloadDocument).toHaveBeenCalledTimes(2);
    await advance(30 * MINUTE);
    endedDialog();
    expect(concealed()).toBe(true);
    expect(concealedInPrint()).toBe(true);
  });
});

describe("a session the server has ended", () => {
  const due = { idleEndsAt: at(0), endsAt: at(600), checkedAt: at(0) };

  const ENDED =
    "Sign in again to continue. Nothing on this page can be saved now. If you have unsaved work here, show the page and copy it first.";

  function watchTheEnd(claim: "granted" | "refused") {
    const seen: [string, boolean][] = [];

    const stop = registerSessionEndCleanup(() => {
      seen.push(["cleanup", concealed()]);

      if (claim === "refused") {
        claims.claimDocumentReload("refused");
      }
    });

    h.requestDocumentReload.mockImplementation((cause) => {
      seen.push(["reload request", concealed()]);

      return claims.requestDocumentReload(cause);
    });

    return { seen, stop };
  }

  async function offersBothActions() {
    const dialog = endedDialog();

    const descriptionNode = dialog.querySelector(
      "[data-slot=alert-dialog-description]",
    );

    assert.isNotNull(descriptionNode);
    expect(descriptionNode.textContent).toBe(ENDED);

    const signIn = within(dialog).getByRole("button", {
      name: "Sign in again",
    });

    within(dialog).getByRole("button", { name: "Show page to copy work" });
    await expect(initialFocusIn(dialog)).resolves.toBe(signIn);
  }

  async function endIt() {
    h.activity.mockImplementation(async () => expired());
    render(<StaffIdleLimit deadlines={{ ...due }} appName="Mission Control" />);
    await advance(0);

    return endedDialog();
  }

  it.each([
    ["the deadline check", "granted"],
    ["the deadline check", "refused"],
    ["an activity signal", "granted"],
    ["an activity signal", "refused"],
  ] as const)(
    "a 401 SESSION_EXPIRED to %s, with the reload claim %s, keeps the page hidden through the cleanups and the reload request and offers both actions",
    async (way, claim) => {
      const { seen, stop } = watchTheEnd(claim);
      h.activity.mockImplementation(async () => expired());

      try {
        const onInput = way === "an activity signal";
        render(
          <StaffIdleLimit
            deadlines={onInput ? { ...due, idleEndsAt: at(60) } : { ...due }}
            appName="Mission Control"
          />,
        );
        expect(concealed()).toBe(!onInput);

        if (onInput) {
          person("click");
        }

        await advance(0);
        expect(h.requestDocumentReload).toHaveReturnedWith(claim === "granted");
        expect(seen).toEqual([
          ["cleanup", true],
          ["reload request", true],
        ]);
        expect(h.requestDocumentReload).toHaveBeenCalledExactlyOnceWith(
          "refused",
        );
        await advance(MINUTE);
        expect(concealed()).toBe(true);
        expect(concealedInPrint()).toBe(true);
        await offersBothActions();
      } finally {
        stop();
      }
    },
  );

  it.each(["granted", "refused"] as const)(
    "a Sign out the server confirms, with the reload claim %s, keeps the page hidden through the cleanups and the reload request and offers both actions",
    async (claim) => {
      const { seen, stop } = watchTheEnd(claim);

      try {
        render(
          <StaffIdleLimit
            deadlines={{ ...due, idleEndsAt: at(60) }}
            appName="Mission Control"
          />,
        );
        await advance(55 * MINUTE);
        expect(concealed()).toBe(false);
        fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
        await advance(0);
        expect(h.signOutOnServer).toHaveBeenCalledOnce();
        expect(h.requestDocumentReload).toHaveReturnedWith(claim === "granted");
        expect(seen).toEqual([
          ["cleanup", true],
          ["reload request", true],
        ]);
        await advance(MINUTE);
        expect(concealed()).toBe(true);
        expect(concealedInPrint()).toBe(true);
        await offersBothActions();
      } finally {
        stop();
      }
    },
  );

  async function finishPendingSignOut(
    outcome: "confirmed" | "refused" | "rejected",
  ) {
    const confirmed = outcome === "confirmed";
    const signOut = Promise.withResolvers<{ ok: true } | { ok: false }>();
    h.signOutOnServer.mockReturnValueOnce(signOut.promise);
    render(
      <StaffIdleLimit
        deadlines={{ ...due, idleEndsAt: at(60) }}
        appName="Mission Control"
      />,
    );
    await advance(55 * MINUTE);
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    const renewal = pendingResponse();
    h.activity.mockReturnValueOnce(renewal.promise);
    await advance(5 * MINUTE);
    expect(calls("GET")).toHaveLength(2);
    await act(async () => renewal.resolve(answer(at(120))));
    await advance(0);
    expect(concealed()).toBe(true);
    expect(screen.getByText("Signing out…").getAttribute("role")).toBe(
      "status",
    );
    expect(
      screen.queryByText("Session verified. You can continue working."),
    ).toBeNull();
    screen.getByRole("alertdialog", { name: "Are you still there?" });
    expect(h.requestDocumentReload).not.toHaveBeenCalled();

    await act(async () => {
      if (outcome === "rejected") {
        signOut.reject(new Error("Request failed"));
      } else {
        signOut.resolve(confirmed ? { ok: true } : { ok: false });
      }
    });
    await advance(0);
    expect(concealed()).toBe(confirmed);
    expect(concealedInPrint()).toBe(confirmed);
  }

  it.each(["confirmed"] as const)(
    "keeps the page hidden through a verified renewal while Sign out is pending (%s)",
    async (outcome) => {
      await finishPendingSignOut(outcome);
      expect(h.requestDocumentReload).toHaveBeenCalledExactlyOnceWith(
        "refused",
      );
      await offersBothActions();
    },
  );

  it.each(["refused", "rejected"] as const)(
    "keeps the page hidden through a verified renewal while Sign out is pending (%s)",
    async (outcome) => {
      await finishPendingSignOut(outcome);
      expect(screen.getByRole("alert").textContent).toContain(
        "Unable to sign out",
      );
      expect(h.requestDocumentReload).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["renewed", () => answer(at(120))],
    ["unrestricted", () => Response.json({ idleEndsAt: null, endsAt: null })],
  ] as const)(
    "keeps a sign-out refusal when an unavailable check retries (%s)",
    async (_state, retry) => {
      const signOut = Promise.withResolvers<{ ok: false; message: string }>();
      h.signOutOnServer.mockReturnValueOnce(signOut.promise);
      render(
        <StaffIdleLimit
          deadlines={{ ...due, idleEndsAt: at(60) }}
          appName="Mission Control"
        />,
      );
      await advance(55 * MINUTE);
      fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
      h.activity
        .mockResolvedValueOnce(new Response(null, { status: 503 }))
        .mockImplementationOnce(retry);
      await advance(5 * MINUTE);
      expect(concealed()).toBe(true);
      await act(async () =>
        signOut.resolve({ ok: false, message: "Sign out was refused." }),
      );
      expect(concealed()).toBe(true);
      expect(screen.queryByText("Sign out was refused.")).toBeNull();
      await advance(10_000);
      expect(calls("GET")).toHaveLength(3);
      expect(concealed()).toBe(false);
      expect(screen.getByRole("alert").textContent).toContain(
        "Sign out was refused.",
      );
      expect(h.requestDocumentReload).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Stay signed in" }));
      await advance(0);
      expect(screen.queryByText("Sign out was refused.")).toBeNull();
    },
  );

  it("hides the page while Sign out waits for the server, and shows it again with the warning when the server refuses", async () => {
    let answerSignOut: (result: {
      ok: false;
      message: string;
    }) => void = () => {};

    h.signOutOnServer.mockImplementation(
      () =>
        new Promise((resolve) => {
          answerSignOut = resolve;
        }),
    );
    render(
      <StaffIdleLimit
        deadlines={{ ...due, idleEndsAt: at(60) }}
        appName="Mission Control"
      />,
    );
    await advance(55 * MINUTE);
    const heard = vi.fn<(event: Event) => void>();
    document.addEventListener("keydown", heard, true);
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(concealed()).toBe(true);
    await advance(0);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(heard, "the hidden page hears no key").not.toHaveBeenCalled();
    screen.getByRole("alertdialog", { name: "Are you still there?" });
    await act(async () =>
      answerSignOut({
        ok: false,
        message: "Unable to sign out. Please try again.",
      }),
    );
    await advance(0);
    expect(concealed()).toBe(false);
    expect(concealedInPrint()).toBe(false);
    expect(screen.getByRole("alert").textContent).toBe(
      "Unable to sign out. Please try again.",
    );
    fireEvent.keyDown(document.body, { key: "Shift" });
    expect(heard).toHaveBeenCalledOnce();
    document.removeEventListener("keydown", heard, true);
  });

  it("Show page to copy work shows the page on screen and not in print, as a non-modal notice, and sends nothing", async () => {
    render(<input aria-label="Draft" defaultValue="Unfinished" />);
    const field = screen.getByRole("textbox", { name: "Draft" });
    field.focus();
    const dialog = await endIt();
    h.activity.mockClear();
    h.reloadDocument.mockClear();
    h.requestDocumentReload.mockClear();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Show page to copy work" }),
    );
    expect(concealed()).toBe(false);
    expect(concealedInPrint()).toBe(true);
    await expect(closed()).resolves.toBeNull();
    const notice = screen.getByRole("alert");
    expect(notice.textContent).toContain("Your session has ended");
    expect(notice.textContent).toContain(
      "Copy anything you want to keep, then sign in again. Nothing on this page can be saved.",
    );
    expect(
      notice.closest("[aria-modal], [role=dialog], [role=alertdialog]"),
    ).toBeNull();
    expect(screen.getByRole("textbox", { name: "Draft" })).toBe(field);
    expect(field.closest("[inert]")).toBeNull();
    assert.instanceOf(field, HTMLInputElement);
    expect(field.value).toBe("Unfinished");
    expect(document.activeElement).toBe(field);
    await advance(61 * MINUTE);
    expect(concealed()).toBe(false);
    expect(concealedInPrint()).toBe(true);
    expect(h.activity).not.toHaveBeenCalled();
    expect(h.signOutOnServer).not.toHaveBeenCalled();
    expect(h.requestDocumentReload).not.toHaveBeenCalled();
    expect(h.reloadDocument).not.toHaveBeenCalled();
    fireEvent.click(
      within(notice).getByRole("button", { name: "Sign in again" }),
    );
    expect(h.reloadDocument).toHaveBeenCalledOnce();
    expect(h.activity).not.toHaveBeenCalled();
  });

  it.each([
    [
      "61 minutes passing",
      async () => {
        await advance(61 * MINUTE);
      },
    ],
    [
      "a storage event with renewed deadlines",
      async () => {
        act(() => {
          window.dispatchEvent(
            new StorageEvent("storage", {
              key: STAFF_ACTIVITY_SENT_KEY,
              newValue: JSON.stringify({
                at: Date.now(),
                deadlines: {
                  idleEndsAt: at(120),
                  endsAt: at(600),
                  checkedAt: new Date().toISOString(),
                },
              }),
            }),
          );
        });
        await advance(0);
      },
    ],
    [
      "a visibility change",
      async () => {
        fireEvent(document, new Event("visibilitychange"));
        await advance(0);
      },
    ],
    [
      "a page shown again from the back-forward cache",
      async () => {
        fireEvent(
          window,
          new PageTransitionEvent("pageshow", { persisted: true }),
        );
        await advance(0);
      },
    ],
    [
      "Escape",
      async () => {
        fireEvent.keyDown(endedDialog(), { key: "Escape" });
        await advance(0);
      },
    ],
    [
      "a click on the backdrop",
      async () => {
        const backdrop = document.querySelector(
          "[data-slot=alert-dialog-overlay]",
        );

        assert.isNotNull(backdrop);

        fireEvent.pointerDown(backdrop);
        fireEvent.mouseDown(backdrop);
        fireEvent.click(backdrop);
        await advance(0);
      },
    ],
  ] as const)(
    "after the end, %s leaves the page hidden and sends nothing",
    async (_event, happen) => {
      await endIt();
      h.activity.mockClear();
      h.reloadDocument.mockClear();
      h.requestDocumentReload.mockClear();
      await happen();
      expect(concealed()).toBe(true);
      expect(concealedInPrint()).toBe(true);
      endedDialog();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(h.activity).not.toHaveBeenCalled();
      expect(h.signOutOnServer).not.toHaveBeenCalled();
      expect(h.requestDocumentReload).not.toHaveBeenCalled();
      expect(h.reloadDocument).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["while the session is checked", () => new Promise<Response>(() => {})],
    [
      "while the session cannot be verified",
      async () => new Response(null, { status: 503 }),
    ],
    [
      "after a 401 that does not say the session expired",
      async () => Response.json({}, { status: 401 }),
    ],
  ] as const)("%s, the page is never offered", async (_state, reply) => {
    h.activity.mockImplementation(reply);
    render(<StaffIdleLimit deadlines={{ ...due }} appName="Mission Control" />);

    for (const wait of [0, 10_000, 10_000]) {
      await advance(wait);
      screen.getByRole("alertdialog");
      expect(screen.queryByText("Your session has ended")).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Show page to copy work" }),
      ).toBeNull();
      expect(concealed()).toBe(true);
      expect(concealedInPrint()).toBe(false);
    }
  });
});

describe("the time of the last activity signal shared across tabs", () => {
  it("takes a later time another tab stored", () => {
    window.localStorage.setItem(STAFF_ACTIVITY_SENT_KEY, String(START - 1000));
    expect(lastSentAt(START, START - 5000)).toBe(START - 1000);
  });

  it("ignores a stored time in the future", () => {
    window.localStorage.setItem(
      STAFF_ACTIVITY_SENT_KEY,
      String(START + 60 * MINUTE),
    );
    expect(lastSentAt(START, START - 5000)).toBe(START - 5000);
  });

  it("ignores its own time when the device clock now reads earlier", () => {
    expect(lastSentAt(START, START + 60 * MINUTE)).toBe(0);
  });

  it("falls back to its own time when the store cannot be read", () => {
    const read = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(() => {
        throw new Error("blocked");
      });

    expect(lastSentAt(START, START - 5000)).toBe(START - 5000);
    read.mockRestore();
  });
});
