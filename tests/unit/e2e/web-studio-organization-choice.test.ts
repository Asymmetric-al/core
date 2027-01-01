import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

import { TENANTS } from "../../e2e/helpers/tenant-address";
import { chooseOrganization } from "../../e2e/helpers/web-studio";

import type { LandingEvents } from "../../e2e/helpers/web-studio";

const ORIGIN = "http://127.0.0.1:3030";
const SESSION_READ = "/web-studio/api/principal-links/me";

type LandingListeners = {
  [K in keyof LandingEvents]: ((event: LandingEvents[K]) => void)[];
};

function fakeChooserPage() {
  const listeners: LandingListeners = {
    request: [],
    response: [],
    framenavigated: [],
    load: [],
    console: [],
    pageerror: [],
  };

  function emit<K extends keyof LandingEvents>(
    name: K,
    event: LandingEvents[K],
  ) {
    const registered = [...listeners[name]];

    for (const listener of registered) {
      listener(event);
    }
  }

  let committed = `${ORIGIN}/web-studio/organization`;
  const mainFrame = { url: () => committed };
  const otherFrame = { url: () => `${ORIGIN}/web-studio` };
  const clicks: (string | RegExp)[] = [];
  const pending = new Set<Promise<unknown>>();

  function tracked<T>(call: Promise<T>) {
    pending.add(call);

    return call.finally(() => {
      pending.delete(call);
    });
  }

  let cardShown = false;

  const {
    promise: failureCard,
    resolve: showCard,
  }: PromiseWithResolvers<void> = Promise.withResolvers();

  let lookHeld: Promise<void> | undefined;
  let readyStateHeld: Promise<void> | undefined;
  const readyStateChecks: (() => boolean)[] = [];

  const locator = {
    or: () => locator,
    first: () => locator,
    waitFor: () => tracked(failureCard),
    isVisible: () =>
      tracked((lookHeld ?? Promise.resolve()).then(() => cardShown)),
  };

  const page = {
    on<K extends keyof LandingEvents>(
      name: K,
      listener: (event: LandingEvents[K]) => void,
    ) {
      listeners[name].push(listener);

      return page;
    },
    off<K extends keyof LandingEvents>(
      name: K,
      listener: (event: LandingEvents[K]) => void,
    ) {
      const registered = listeners[name];
      const index = registered.lastIndexOf(listener);

      if (index !== -1) {
        registered.splice(index, 1);
      }

      return page;
    },
    mainFrame: () => mainFrame,
    getByRole: (
      role: "button" | "heading",
      options: { name: string | RegExp },
    ) => ({
      ...locator,
      click: async () => {
        if (role !== "button") {
          throw new Error("Only the chooser button can be clicked");
        }

        clicks.push(options.name);
      },
    }),
    getByText: () => locator,
    waitForFunction: (predicate: () => boolean) => {
      readyStateChecks.push(predicate);

      return tracked(readyStateHeld ?? Promise.resolve());
    },
  };

  const request = (
    url: string,
    navigation: boolean,
    frame: typeof mainFrame,
  ) => ({
    url: () => url,
    method: () => "GET",
    isNavigationRequest: () => navigation,
    frame: () => frame,
    headers: () => ({ referer: `${ORIGIN}/web-studio` }),
  });

  const navigate = (pathname: string) => {
    emit("request", request(`${ORIGIN}${pathname}`, true, mainFrame));
  };

  const commit = (pathname: string) => {
    committed = `${ORIGIN}${pathname}`;
    emit("framenavigated", mainFrame);
  };

  return {
    page,
    clicks,
    otherFrame,
    navigate,
    commit,
    readyStateChecks,
    pendingCalls: () => pending.size,
    listeners: () =>
      Object.values(listeners).reduce((sum, group) => sum + group.length, 0),
    showFailureCard() {
      cardShown = true;
      showCard();
    },
    holdLooks() {
      let release!: () => void;
      lookHeld = new Promise<void>((resolve) => {
        release = resolve;
      });

      return () => {
        lookHeld = undefined;
        release();
      };
    },
    holdReadyState() {
      let release!: () => void;
      readyStateHeld = new Promise<void>((resolve) => {
        release = resolve;
      });

      return release;
    },
    report(text: string) {
      emit("console", { text: () => text });
    },
    throwInPage(message: string) {
      emit("pageerror", new Error(message));
    },
    requestDocument(pathname: string) {
      navigate(pathname);
      commit(pathname);
    },
    load() {
      emit("load", undefined);
    },
    readSession({ status = 200, frame = mainFrame, origin = ORIGIN } = {}) {
      const read = request(`${origin}${SESSION_READ}`, false, frame);
      emit("request", read);

      const response = {
        url: read.url,
        status: () => status,
        ok: () => status >= 200 && status < 300,
        request: () => read,
      };

      emit("response", response);
    },
  };
}

interface ChoiceState {
  settled: boolean;
  error: unknown;
}

const observations = new Set<Promise<void>>();

function track(promise: Promise<unknown>) {
  const state: ChoiceState = {
    settled: false,
    error: null,
  };

  async function observe() {
    try {
      await promise;
    } catch (error) {
      state.error = error;
    } finally {
      state.settled = true;
    }
  }

  observations.add(observe());

  return state;
}

async function flush() {
  for (let turn = 0; turn < 5; turn++) {
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
  }
}

afterEach(async () => {
  try {
    await Promise.all(observations);
  } finally {
    observations.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

describe("chooseOrganization", () => {
  it("returns only once the page it lands on has loaded again and made its own session read", async () => {
    const chooser = fakeChooserPage();
    const choice = track(chooseOrganization(chooser.page, TENANTS.second));
    await flush();
    expect(choice.settled).toBe(false);

    chooser.requestDocument("/web-studio");
    await flush();
    expect(choice.settled).toBe(false);

    chooser.load();
    await flush();
    expect(choice.settled).toBe(false);

    chooser.readSession();
    await flush();
    expect(choice).toEqual({ settled: true, error: null });
    expect(chooser.clicks).toHaveLength(2);
    const website = chooser.clicks[1];

    if (!(website instanceof RegExp)) {
      throw new TypeError("Expected a website name matcher");
    }

    expect("Open Site 1").toMatch(website);
    expect("Open harbor-light-mission.localhost").toMatch(website);
    expect("Open Site 2").not.toMatch(website);
  });

  it("opens the only website without a second click", async () => {
    const chooser = fakeChooserPage();
    const choice = track(chooseOrganization(chooser.page, TENANTS.demo));
    await flush();
    chooser.requestDocument("/web-studio");
    chooser.load();
    chooser.readSession();
    await flush();
    expect(chooser.clicks).toHaveLength(1);
    expect(choice).toEqual({ settled: true, error: null });
  });

  it("waits for the load even when the session read comes first", async () => {
    const chooser = fakeChooserPage();
    const choice = track(chooseOrganization(chooser.page, TENANTS.second));
    await flush();
    chooser.requestDocument("/web-studio");
    chooser.readSession();
    await flush();
    expect(choice.settled).toBe(false);

    chooser.load();
    await flush();
    expect(choice).toEqual({ settled: true, error: null });
  });

  it("counts neither the session read of the document the reload replaces nor the chooser's own document", async () => {
    const chooser = fakeChooserPage();
    const choice = track(chooseOrganization(chooser.page, TENANTS.second));
    await flush();
    chooser.readSession();
    chooser.requestDocument("/web-studio/organization");
    chooser.load();
    chooser.readSession();
    await flush();
    expect(choice.settled).toBe(false);

    chooser.requestDocument("/web-studio");
    chooser.load();
    await flush();
    expect(choice.settled).toBe(false);

    chooser.readSession();
    await flush();
    expect(choice).toEqual({ settled: true, error: null });
  });

  it("counts only a session read its landing document makes after it commits, from the main frame and that document's origin", async () => {
    const chooser = fakeChooserPage();
    const choice = track(chooseOrganization(chooser.page, TENANTS.second));
    await flush();
    chooser.navigate("/web-studio");
    chooser.readSession();
    chooser.commit("/web-studio");
    chooser.load();
    chooser.readSession({ frame: chooser.otherFrame });
    chooser.readSession({ origin: "http://127.0.0.1:3031" });
    await flush();
    expect(choice.settled).toBe(false);

    chooser.readSession();
    await flush();
    expect(choice).toEqual({ settled: true, error: null });
  });

  it("does not take a session read that answered with an error for a start, and names it when the time runs out", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const chooser = fakeChooserPage();
    const choice = track(chooseOrganization(chooser.page, TENANTS.second));
    await flush();
    chooser.requestDocument("/web-studio");
    chooser.load();
    chooser.readSession({ status: 503 });
    await flush();
    expect(choice.settled).toBe(false);

    vi.advanceTimersByTime(90_000);
    await flush();
    expect(String(choice.error)).toMatch(/its session read answered 503/);
  });

  it("ends on the database failure card once the page it lands on has loaded", async () => {
    const chooser = fakeChooserPage();
    const choice = track(chooseOrganization(chooser.page, TENANTS.second));
    await flush();
    chooser.showFailureCard();
    await flush();
    expect(choice.settled).toBe(false);

    chooser.requestDocument("/web-studio");
    chooser.load();
    await flush();
    expect(choice).toEqual({ settled: true, error: null });
  });

  it("ends on a database failure card that shows after its first look, with every look ended", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const chooser = fakeChooserPage();
    const choice = track(chooseOrganization(chooser.page, TENANTS.second));
    await flush();
    chooser.requestDocument("/web-studio");
    chooser.load();
    await flush();
    expect(choice.settled).toBe(false);

    chooser.showFailureCard();
    vi.advanceTimersByTime(1000);
    await flush();
    expect(choice).toEqual({ settled: true, error: null });
    expect(chooser.pendingCalls()).toBe(0);
    expect(chooser.listeners()).toBe(0);
  });

  it("ends on a database failure the page it lands on reports in its console, and not on one reported before it", async () => {
    const chooser = fakeChooserPage();
    const choice = track(chooseOrganization(chooser.page, TENANTS.second));
    await flush();
    chooser.report("Error: cannot connect to Postgres");
    chooser.requestDocument("/web-studio");
    chooser.load();
    await flush();
    expect(choice.settled).toBe(false);

    chooser.report("Error: cannot connect to Postgres");
    await flush();
    expect(choice).toEqual({ settled: true, error: null });
  });

  it("ends on a database failure the page it lands on throws", async () => {
    const chooser = fakeChooserPage();
    const choice = track(chooseOrganization(chooser.page, TENANTS.second));
    await flush();
    chooser.requestDocument("/web-studio");
    chooser.load();
    await flush();
    expect(choice.settled).toBe(false);

    chooser.throwInPage("payloadInitError: cannot connect to Postgres");
    await flush();
    expect(choice).toEqual({ settled: true, error: null });
  });

  it("does not end on a bare network error the page logs or throws, only on one that names the Payload database failure", async () => {
    const chooser = fakeChooserPage();
    const choice = track(chooseOrganization(chooser.page, TENANTS.second));
    await flush();
    chooser.requestDocument("/web-studio");
    chooser.load();
    chooser.report("connect ECONNREFUSED 127.0.0.1:6379");
    chooser.throwInPage("TypeError: fetch failed, ENETUNREACH");
    await flush();
    expect(choice.settled).toBe(false);

    chooser.report("Error: Payload database configuration is missing");
    await flush();
    expect(choice).toEqual({ settled: true, error: null });
  });

  it("leaves no wait and no listener of its own on the page once it returns, so no step of the case runs beside one", async () => {
    const chooser = fakeChooserPage();
    const choice = track(chooseOrganization(chooser.page, TENANTS.second));
    await flush();
    chooser.requestDocument("/web-studio");
    chooser.load();
    chooser.readSession();
    await flush();
    expect(choice).toEqual({ settled: true, error: null });
    expect(chooser.pendingCalls()).toBe(0);
    expect(chooser.listeners()).toBe(0);
  });

  it("returns only once the document it lands on is complete", async () => {
    const chooser = fakeChooserPage();
    const releaseReadyState = chooser.holdReadyState();
    const choice = track(chooseOrganization(chooser.page, TENANTS.second));
    await flush();
    chooser.requestDocument("/web-studio");
    chooser.load();
    chooser.readSession();
    await flush();
    expect(choice.settled).toBe(false);
    const [complete] = chooser.readyStateChecks;
    vi.stubGlobal("document", { readyState: "interactive" });
    expect(complete?.()).toBe(false);
    vi.stubGlobal("document", { readyState: "complete" });
    expect(complete?.()).toBe(true);

    releaseReadyState();
    await flush();
    expect(choice).toEqual({ settled: true, error: null });
  });

  it("does not return while the case's whileChoosing steps are still running", async () => {
    const chooser = fakeChooserPage();

    const { promise: held, resolve: release }: PromiseWithResolvers<void> =
      Promise.withResolvers();

    const choice = track(
      chooseOrganization(chooser.page, TENANTS.second, {
        whileChoosing: () => held,
      }),
    );

    await flush();
    chooser.requestDocument("/web-studio");
    chooser.load();
    chooser.readSession();
    await flush();
    expect(choice.settled).toBe(false);

    release();
    await flush();
    expect(choice).toEqual({ settled: true, error: null });
  });

  it("runs the steps a case takes while the choice is on its way after the click, then waits for the reload", async () => {
    const chooser = fakeChooserPage();
    const steps: string[] = [];

    const { promise: held, resolve: release }: PromiseWithResolvers<void> =
      Promise.withResolvers();

    const choice = track(
      chooseOrganization(chooser.page, TENANTS.second, {
        whileChoosing: async () => {
          steps.push(`clicked ${chooser.clicks.length}`);
          await held;
          steps.push("released");
        },
      }),
    );

    await flush();
    expect(steps).toEqual(["clicked 1"]);

    release();
    await flush();
    expect(steps).toEqual(["clicked 1", "released"]);
    expect(choice.settled).toBe(false);

    chooser.requestDocument("/web-studio");
    chooser.load();
    chooser.readSession();
    await flush();
    expect(choice).toEqual({ settled: true, error: null });
  });

  it("fails, naming what did not happen, when the page never loads again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const chooser = fakeChooserPage();
    const choice = track(chooseOrganization(chooser.page, TENANTS.second));
    await flush();
    chooser.requestDocument("/web-studio");
    await flush();
    vi.advanceTimersByTime(90_000);
    await flush();
    expect(choice.settled).toBe(true);
    expect(String(choice.error)).toMatch(
      /did not load again.*no load, no session read/,
    );
    expect(chooser.pendingCalls()).toBe(0);
    expect(chooser.listeners()).toBe(0);
  });

  it("leaves no look of its own in flight when its time runs out", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const chooser = fakeChooserPage();
    const releaseLook = chooser.holdLooks();
    const choice = track(chooseOrganization(chooser.page, TENANTS.second));
    await flush();
    chooser.requestDocument("/web-studio");
    chooser.load();
    await flush();
    vi.advanceTimersByTime(90_000);
    await flush();
    expect(choice.settled).toBe(false);

    releaseLook();
    await flush();
    expect(String(choice.error)).toMatch(/did not load again.*no session read/);
    expect(chooser.pendingCalls()).toBe(0);
  });
});

const CHOICE_HELPER = "tests/e2e/helpers/web-studio.ts";

const ORGANIZATION_OPTION =
  /`\^?Open \$\{|\/\^Open |ORGANIZATION_NAME|organizationLabel|tenantNames|"Open (?:Harbor Light Mission|GiveHope Demo Organization)/;

function e2eSources() {
  return execFileSync("git", ["ls-files", "-z", "--", "tests/e2e/*.ts"], {
    encoding: "utf-8",
  })
    .split("\0")
    .filter(Boolean);
}

function lineOf(source: string, index: number) {
  return source.slice(0, index).split("\n").length;
}

function chooserClicks(source: string) {
  const lines: number[] = [];

  for (const match of source.matchAll(
    /getByRole\(\s*"button"\s*,\s*\{\s*name:/g,
  )) {
    const end = source.indexOf(";", match.index);
    const statement = source.slice(match.index, end === -1 ? undefined : end);

    if (!ORGANIZATION_OPTION.test(statement)) {
      continue;
    }

    const kept = /\b(?:const|let)\s+(\w+)\s*=[\w.\s]*$/.exec(
      source.slice(Math.max(0, match.index - 200), match.index),
    )?.[1];

    const clickedLater =
      kept !== undefined &&
      new RegExp(`\\b${kept}\\s*\\.click\\(`).test(source.slice(match.index));

    if (statement.includes(".click(") || clickedLater) {
      lines.push(lineOf(source, match.index));
    }
  }

  return lines;
}

describe("the Web Studio chooser in browser specs", () => {
  it("finds a chooser option clicked in the statement that finds it, or later through the const or let that keeps it", () => {
    const source = [
      'await page.getByRole("button", { name: /^Open Harbor/ }).click();',
      "const option = page",
      '  .getByRole("button", { name: organizationLabel(tenant) });',
      "await option.click();",
      'await expect(page.getByRole("button", { name: /^Open / })).toBeVisible();',
    ].join("\n");

    expect(chooserClicks(source)).toEqual([1, 3]);
  });

  it("is chosen on only through the helper that waits for the reload, in every tracked spec on either path spelling", () => {
    const offenders: string[] = [];

    for (const file of e2eSources()) {
      if (file === CHOICE_HELPER) {
        continue;
      }

      for (const line of chooserClicks(readFileSync(file, "utf-8"))) {
        offenders.push(`${file}:${line}`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it("awaits every choice, so nothing runs between the click and the reload but the case's whileChoosing steps", () => {
    const offenders: string[] = [];

    for (const file of e2eSources()) {
      const source = readFileSync(file, "utf-8");

      for (const match of source.matchAll(
        /\b(?:chooseOrganization|chooseNamedOrganization|switchOrganization)\(/g,
      )) {
        const before = source.slice(0, match.index);

        if (!/(?:\bawait|\bfunction)\s*$/.test(before)) {
          offenders.push(`${file}:${lineOf(source, match.index)}`);
        }
      }
    }

    expect(offenders).toEqual([]);
  });
});
