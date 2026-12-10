import { afterEach, describe, expect, it, vi } from "vitest";

import { replayOffSignInScreens } from "@asym/lib/monitoring/sentry-policy";

afterEach(() => {
  vi.unstubAllGlobals();
});

function pageAt(pathname: string) {
  const location = {
    href: new URL(pathname, "https://admin.example.invalid").href,
    pathname,
  };

  const visit = (
    _data: unknown,
    _unused: string,
    url?: string | URL | null,
  ) => {
    const next = new URL(url ?? location.href, location.href);
    location.href = next.href;
    location.pathname = next.pathname;
  };

  return {
    location,
    history: { pushState: visit, replaceState: visit },
    setTimeout: (callback: () => void, delay: number) =>
      setTimeout(callback, delay),
  };
}

function nextTask(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

type PendingStop = {
  resolve: () => void;
  reject: (reason: Error) => void;
};

function recordingReplay() {
  let mode: "session" | "buffer" | undefined;
  const pendingStops: PendingStop[] = [];

  const replay = {
    getRecordingMode: () => mode,
    start: vi.fn(() => {
      mode = "session";
    }),
    startBuffering: vi.fn(() => {
      mode = "buffer";
    }),
    stop: vi.fn(
      (_options?: { flush?: boolean }) =>
        new Promise<void>((resolve, reject) => {
          mode = undefined;
          pendingStops.push({ resolve, reject });
        }),
    ),
  };

  return { replay, pendingStops };
}

describe("replay that stops before a sign-in screen", () => {
  it.each([
    {
      outcome: "fails",
      settle: (stop: PendingStop) => {
        stop.reject(new Error("replay stop failed"));
      },
    },
    {
      outcome: "succeeds",
      settle: (stop: PendingStop) => {
        stop.resolve();
      },
    },
  ])(
    "records again on the next page once the stop $outcome",
    async ({ settle }) => {
      const page = pageAt("/people");
      vi.stubGlobal("window", page);
      const { replay, pendingStops } = recordingReplay();

      const install = vi.fn((installed: typeof replay) => {
        installed.start();
      });

      const beforeNavigation = replayOffSignInScreens(replay, {
        install,
        sessionSampleRate: 1,
        random: () => 0,
      });

      expect(install).toHaveBeenCalledOnce();
      expect(replay.getRecordingMode()).toBe("session");

      beforeNavigation("/login");

      expect(replay.stop).toHaveBeenCalledExactlyOnceWith({ flush: false });
      expect(replay.getRecordingMode()).toBeUndefined();

      page.history.pushState(null, "", "/people/1");
      await nextTask();

      expect(replay.start).toHaveBeenCalledOnce();
      expect(pendingStops).toHaveLength(1);

      for (const stop of pendingStops) {
        settle(stop);
      }

      await nextTask();

      expect(replay.start).toHaveBeenCalledTimes(2);
      expect(replay.startBuffering).not.toHaveBeenCalled();
      expect(replay.getRecordingMode()).toBe("session");
    },
  );
});
