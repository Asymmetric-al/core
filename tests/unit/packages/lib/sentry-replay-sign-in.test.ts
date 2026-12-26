// @vitest-environment jsdom

import { isObjectValue, isText } from "../../../../packages/auth/guards";
import { z } from "zod";
import {
  assert,
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

type BrowserSdk = {
  init: (options?: {
    dsn?: string;
    transport?: () => object;
  }) => object | undefined;
  close: (timeout: number) => Promise<boolean>;
  addBreadcrumb: (breadcrumb: {
    category?: string;
    message?: string;
    data?: Record<string, string>;
  }) => void;
  captureException: (error: unknown) => string;
  replayIntegration: (
    options: ReturnType<
      typeof import("../../../../packages/lib/monitoring/sentry-policy").getInviteSafeReplayOptions
    > & {
      minReplayDuration?: number;
      flushMinDelay?: number;
      flushMaxDelay?: number;
    },
  ) => Replay;
};

type Replay = Parameters<
  typeof import("../../../../packages/lib/monitoring/sentry-policy").replayOffSignInScreens
>[0] & {
  _replay: {
    flushImmediate: () => Promise<void>;
    sendBufferedReplayOrFlush: () => Promise<void>;
    _stopRecording?: () => void;
  };
};

type Client = {
  onRouterTransitionStart: (
    href: string,
    navigationType: "push" | "replace" | "traverse",
  ) => void;
};

type Envelope = [unknown, [{ type: string }, unknown][]];

const { browserSentry, sentryTimers, sdk } = await vi.hoisted(async () => {
  const { z: schema } = await import("zod");
  const { readFileSync: readSync } = process.getBuiltinModule("node:fs");

  const { createRequire: makeReq } = process.getBuiltinModule("node:module");

  const nodePath = process.getBuiltinModule("node:path");

  const req = makeReq(nodePath.resolve("packages/lib/package.json"));
  const pkgJson = req.resolve("@sentry/nextjs/package.json");

  const { exports: exportsMap } = schema
    .object({
      exports: schema.object({
        ".": schema.object({
          browser: schema.object({ require: schema.string() }),
        }),
      }),
    })
    .parse(JSON.parse(readSync(pkgJson, "utf-8")));

  const entry = nodePath.resolve(
    nodePath.dirname(pkgJson),
    exportsMap["."].browser.require,
  );

  const sdkReq = makeReq(pkgJson);

  return {
    browserSentry: (await vi.importActual<{ default: BrowserSdk }>(entry))
      .default,
    sentryTimers: schema
      .object({
        setTimeout: schema.function({
          input: [schema.function(), schema.number()],
        }),
      })
      .parse(sdkReq("@sentry/browser-utils")),
    sdk: { sent: new Array<Envelope>(), replays: new Array<Replay>() },
  };
});

const BROWSER_BUNDLE = "__SENTRY_BROWSER_BUNDLE__";

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The real browser Replay integration needs an in-memory envelope transport and observable replay instances to check recording stops at sign-in without uploading a session.
vi.mock("@sentry/nextjs", () => ({
  ...browserSentry,
  init: (options: Parameters<typeof browserSentry.init>[0]) =>
    browserSentry.init({
      ...options,
      transport: () => ({
        send: async (envelope: Envelope) => {
          sdk.sent.push(envelope);

          return { statusCode: 200 };
        },
        flush: async () => true,
      }),
    }),
  replayIntegration: (
    options: Parameters<typeof browserSentry.replayIntegration>[0],
  ) => {
    vi.stubGlobal(BROWSER_BUNDLE, false);

    try {
      const replay = browserSentry.replayIntegration({
        ...options,
        minReplayDuration: 0,
        flushMinDelay: 10,
        flushMaxDelay: 20,
      });

      sdk.replays.push(replay);

      return replay;
    } finally {
      vi.stubGlobal(BROWSER_BUNDLE, true);
    }
  },
}));

const APPS = {
  admin: () => import("../../../../apps/admin/instrumentation-client"),
  missionary: () =>
    import("../../../../apps/missionary/instrumentation-client"),
};

const SIGN_IN = "replay-proof-sign-in-screen";
const SIGN_IN_NOTE = "replay-proof-typed-on-the-sign-in-screen";
const SIGN_IN_FORM = "replay-proof-sign-in-form";
const SIGN_IN_EMAIL = "sign-in-only@example.invalid";
const SIGN_IN_SECRET = "replay-proof-password-value";
const SIGN_IN_BACKDROP = "replay-proof-backdrop-canvas";
const CHOOSER = "replay-proof-organization-chooser";
const PAGE = "replay-proof-page";
const LATER = "replay-proof-later-page";
const originalUrl = window.location.href;

const originalHistory = ["pushState", "replaceState"].map((method) => ({
  method,
  descriptor: Object.getOwnPropertyDescriptor(window.history, method),
}));

function restoreHistory() {
  for (const { method, descriptor } of originalHistory) {
    if (descriptor === undefined) {
      Reflect.deleteProperty(window.history, method);
    } else {
      Object.defineProperty(window.history, method, descriptor);
    }
  }
}

function letSentryUseThePageTimers() {
  for (const name of ["setTimeout", "clearTimeout"] as const) {
    Object.defineProperty(window[name], "toString", {
      configurable: true,
      value: () => `function ${name}() { [native code] }`,
    });
  }

  sentryTimers.setTimeout(() => undefined, 0);
}

beforeAll(() => {
  vi.stubGlobal(BROWSER_BUNDLE, true);
  letSentryUseThePageTimers();
});

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "https://public@example.invalid/1");
  vi.stubEnv("CORE_APP_BASE_PATH", "");
});

afterEach(async () => {
  for (const replay of sdk.replays) {
    await replay.stop({ flush: false });
    replay.start = () => undefined;
    replay.startBuffering = () => undefined;
  }

  await browserSentry.close(0);
  sdk.sent.length = 0;
  sdk.replays.length = 0;
  window.sessionStorage.clear();
  document.body.innerHTML = "";
  restoreHistory();
  window.history.replaceState({}, "", originalUrl);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

afterAll(() => {
  vi.unstubAllGlobals();
});

function show(screen: string) {
  document.body.innerHTML = `<main id="${screen}"><h1>${screen}</h1><input name="email" value="${screen}-typed"></main>`;
}

function showSignInShell() {
  document.body.innerHTML = `<div data-slot="sign-in-backdrop"><canvas id="${SIGN_IN_BACKDROP}"></canvas></div><main data-slot="auth-shell" id="${SIGN_IN}"><h1>${SIGN_IN}</h1><form id="${SIGN_IN_FORM}"><input name="email" type="email" value="${SIGN_IN_EMAIL}"><input name="password" type="password" value="${SIGN_IN_SECRET}"></form></main>`;
}

function showChooser(screen: string) {
  const main = document.createElement("main");
  main.id = screen;
  main.innerHTML = `<h1>${screen}</h1><ul><li><a href="/org-1">Open Acme</a></li></ul>`;

  return main;
}

function settle() {
  return new Promise((resolve) => {
    setTimeout(resolve, 150);
  });
}

function sampleAs(mode: "session" | "buffer") {
  if (mode === "buffer") {
    vi.stubEnv("NODE_ENV", "production");
    vi.spyOn(Math, "random").mockReturnValue(0.5);
  }
}

async function open(
  app: keyof typeof APPS,
  pathname: string,
  screen: string,
): Promise<Client> {
  window.history.replaceState({}, "", pathname);
  show(screen);
  vi.resetModules();
  const client = await APPS[app]();
  await settle();

  return client;
}

async function navigate(client: Client, pathname: string, screen: string) {
  client.onRouterTransitionStart(pathname, "push");
  await settle();
  window.history.pushState({ __NA: true }, "", pathname);
  show(screen);
  await settle();
}

async function goBack(client: Client, pathname: string, screen: string) {
  History.prototype.replaceState.call(window.history, {}, "", pathname);
  client.onRouterTransitionStart(pathname, "traverse");
  await settle();
  window.history.replaceState({ __NA: true }, "", pathname);
  show(screen);
  await settle();
}

async function redirectWithoutTransition(pathname: string, screen: string) {
  show(screen);
  window.history.pushState({ __NA: true }, "", pathname);
  await settle();
}

async function replaceWithRetainedSignIn(
  client: Client,
  pathname: string,
  screen: string,
) {
  client.onRouterTransitionStart(pathname, "replace");
  await settle();
  window.history.replaceState({ __NA: true }, "", pathname);
  const hiddenActivity = document.createElement("div");
  hiddenActivity.style.display = "none";

  while (document.body.firstChild) {
    hiddenActivity.append(document.body.firstChild);
  }

  document.body.append(hiddenActivity, showChooser(screen));
  await settle();
}

function mutateRetainedSignInForm() {
  const form = document.querySelector(`#${SIGN_IN_FORM}`);
  const email = form?.querySelector<HTMLInputElement>("input[name='email']");

  if (email) {
    email.setAttribute("data-mutated", "sign-in-mutation");
    email.value = "mutated-sign-in@example.invalid";
  }

  const extra = document.createElement("p");
  extra.textContent = "mutated-sign-in-text";
  form?.append(extra);
}

function payloadText(payload: unknown): string {
  if (isText(payload)) {
    return payload;
  }

  if (payload instanceof Uint8Array) {
    return new TextDecoder().decode(payload);
  }

  return JSON.stringify(payload);
}

function items(type: string, since = 0): string[] {
  return sdk.sent
    .slice(since)
    .flatMap(([, entries]) =>
      entries
        .filter(([header]) => header.type === type)
        .map(([, payload]) => payloadText(payload)),
    );
}

function recorded(since = 0): string {
  return items("replay_recording", since).join("\n");
}

function collectNodeTagNames(value: unknown, tags: string[]) {
  if (!isObjectValue(value)) {
    return;
  }

  if (Array.isArray(value)) {
    for (const entry of value) {
      collectNodeTagNames(entry, tags);
    }

    return;
  }

  if ("tagName" in value && isText(value.tagName)) {
    tags.push(value.tagName.toLowerCase());
  }

  for (const child of Object.values(value)) {
    collectNodeTagNames(child, tags);
  }
}

function recordedTagNames(since = 0): string[] {
  const tags: string[] = [];

  for (const raw of items("replay_recording", since)) {
    const newline = raw.indexOf("\n");
    const body = newline === -1 ? raw : raw.slice(newline + 1);
    const parsed: unknown = JSON.parse(body);
    collectNodeTagNames(parsed, tags);
  }

  return tags;
}

function errorTags() {
  const event = z.object({
    tags: z.looseObject({ replayId: z.unknown().optional() }).optional(),
  });

  return items("event").map((text) => event.parse(JSON.parse(text)).tags);
}

async function errorOn(screen: string) {
  browserSentry.captureException(new Error(`an error on ${screen}`));
  await settle();
}

async function expectRecords(
  mode: "session" | "buffer",
  screen: string,
): Promise<void> {
  if (mode === "buffer") {
    await errorOn(screen);
  } else {
    document.querySelector(`#${screen}`)?.append(document.createElement("p"));
  }

  await vi.waitFor(() => expect(recorded()).toContain(screen), {
    timeout: 3000,
  });
}

async function useTheSignInScreen() {
  document.querySelector(`#${SIGN_IN}`)?.append(document.createElement("p"));
  browserSentry.addBreadcrumb({ message: SIGN_IN_NOTE });
  await errorOn(SIGN_IN);
}

function expectNothingFromSignIn(since = 0) {
  expect(recorded(since)).not.toContain(SIGN_IN);
  expect(recorded(since)).not.toContain(SIGN_IN_NOTE);
}

function expectNoRetainedSignInDom(since = 0) {
  const text = recorded(since);
  expect(text).not.toContain(SIGN_IN);
  expect(text).not.toContain(SIGN_IN_NOTE);
  expect(text).not.toContain(SIGN_IN_FORM);
  expect(text).not.toContain(SIGN_IN_EMAIL);
  expect(text).not.toContain(SIGN_IN_SECRET);
  expect(text).not.toContain(SIGN_IN_BACKDROP);
  expect(text).not.toContain("sign-in-mutation");
  expect(text).not.toContain("mutated-sign-in");
  const tags = recordedTagNames(since);
  expect(tags).not.toContain("form");
  expect(tags).not.toContain("input");
  expect(tags).not.toContain("canvas");
}

describe.each(["admin", "missionary"] as const)(
  "%s Replay records no sign-in screen, with the real SDK (AL-2671 N6 part 3c)",
  (app) => {
    describe.each(["session", "buffer"] as const)("sampled for %s", (mode) => {
      it("records nothing on a first load of the sign-in screen, an error there included, and starts fresh on the page after it", async () => {
        sampleAs(mode);
        const client = await open(app, "/login", SIGN_IN);
        await useTheSignInScreen();
        expect(items("replay_recording")).toEqual([]);
        expect(items("replay_event")).toEqual([]);
        expect(errorTags()).toHaveLength(1);
        expect(errorTags()[0]?.replayId).toBeUndefined();

        await navigate(client, "/donors", PAGE);
        await expectRecords(mode, PAGE);
        expectNothingFromSignIn();
      });

      it("stops on a soft navigation into /login, records nothing there, an error included, and starts fresh after it", async () => {
        sampleAs(mode);
        const client = await open(app, "/donors", PAGE);
        await navigate(client, "/login", SIGN_IN);
        await useTheSignInScreen();
        expect(errorTags().length).toBeGreaterThan(0);
        expectNothingFromSignIn();

        await navigate(client, "/donors/later", LATER);
        await expectRecords(mode, LATER);
        expectNothingFromSignIn();
      });

      it.each(["/operator", "/%6fperator/sessions"])(
        "stops on a soft navigation into %s, records nothing there, an error included, and starts nothing again in that document",
        async (operatorPath) => {
          sampleAs(mode);
          const client = await open(app, "/donors", PAGE);
          const replay = sdk.replays.at(-1);
          assert.isDefined(replay);
          await navigate(client, operatorPath, SIGN_IN);
          await useTheSignInScreen();
          expectNothingFromSignIn();
          const afterOperator = sdk.sent.length;

          await navigate(client, "/donors/later", LATER);
          document
            .querySelector(`#${LATER}`)
            ?.append(document.createElement("p"));
          await errorOn(LATER);
          expect(replay.getRecordingMode()).toBeUndefined();
          expect(items("replay_recording", afterOperator)).toEqual([]);
          expect(recorded()).not.toContain(LATER);
          expect(errorTags().at(-1)?.replayId).toBeUndefined();
        },
      );

      it("stops when a page changes to the sign-in screen with no navigation start, as a redirect does", async () => {
        sampleAs(mode);
        await open(app, "/donors", PAGE);
        await redirectWithoutTransition("/login", SIGN_IN);
        await useTheSignInScreen();
        expect(errorTags().length).toBeGreaterThan(0);
        expectNothingFromSignIn();
      });

      it("starts again only once the page after the sign-in screen has replaced it, going back included", async () => {
        sampleAs(mode);
        const client = await open(app, "/donors", PAGE);
        await navigate(client, "/login", SIGN_IN);
        await useTheSignInScreen();
        expect(errorTags().length).toBeGreaterThan(0);
        await goBack(client, "/donors", LATER);
        await expectRecords(mode, LATER);
        expectNothingFromSignIn();
      });

      it("starts nothing on a sign-in screen entered again while the stop is still pending", async () => {
        sampleAs(mode);
        const client = await open(app, "/donors", PAGE);
        const replay = sdk.replays.at(-1);
        assert.isDefined(replay);
        const stop = replay.stop.bind(replay);
        let release: () => void = () => undefined;

        const held = new Promise<void>((resolve) => {
          release = resolve;
        });

        replay.stop = (options) => stop(options).then(() => held);

        await navigate(client, "/login", SIGN_IN);
        await navigate(client, "/donors", PAGE);
        await navigate(client, "/login", SIGN_IN);
        release();
        await settle();
        await useTheSignInScreen();
        expect(replay.getRecordingMode()).toBeUndefined();
        expectNothingFromSignIn();

        await navigate(client, "/donors/later", LATER);
        await expectRecords(mode, LATER);
        expectNothingFromSignIn();
      });

      it("records no retained sign-in DOM or mutations when /login stays hidden in the document after replacing to the organization chooser", async () => {
        sampleAs(mode);
        window.history.replaceState({}, "", "/login");
        showSignInShell();
        vi.resetModules();
        const client = await APPS[app]();
        await settle();
        await useTheSignInScreen();
        expect(items("replay_recording")).toEqual([]);

        await replaceWithRetainedSignIn(
          client,
          "/choose-organization",
          CHOOSER,
        );
        mutateRetainedSignInForm();
        await expectRecords(mode, CHOOSER);
        expectNoRetainedSignInDom();
      });

      it("records no retained sign-in DOM or mutations when restarting after /login stays hidden on the organization chooser", async () => {
        sampleAs(mode);
        const client = await open(app, "/donors", PAGE);
        client.onRouterTransitionStart("/login", "push");
        await settle();
        window.history.pushState({ __NA: true }, "", "/login");
        showSignInShell();
        await settle();
        await useTheSignInScreen();
        expect(errorTags().length).toBeGreaterThan(0);

        const beforeChooser = sdk.sent.length;
        await replaceWithRetainedSignIn(
          client,
          "/choose-organization",
          CHOOSER,
        );
        mutateRetainedSignInForm();
        await expectRecords(mode, CHOOSER);
        expectNoRetainedSignInDom(beforeChooser);
      });

      it("keeps the internal DOM recorder detached when a delayed error-buffer promotion finishes after stop on sign-in entry (Carry 11 / B6)", async () => {
        sampleAs("buffer");
        const client = await open(app, "/donors", PAGE);
        const replay = sdk.replays.at(-1);
        assert.isDefined(replay);

        const container = replay._replay;

        expect(container._stopRecording).toBeTypeOf("function");

        const heldFlush = Promise.withResolvers<undefined>();
        const origFlush = container.flushImmediate.bind(container);

        const flushImmediate = vi.fn(async () => {
          await heldFlush.promise;
          await origFlush();
        });

        container.flushImmediate = flushImmediate;

        const promotion = container.sendBufferedReplayOrFlush();
        await navigate(client, "/login", SIGN_IN);
        expect(replay.getRecordingMode()).toBeUndefined();
        expect(container._stopRecording).toBeUndefined();

        container.flushImmediate = origFlush;
        expect(flushImmediate).toHaveBeenCalledOnce();
        heldFlush.resolve(undefined);
        await promotion;
        await settle();
        await useTheSignInScreen();
        expect(container._stopRecording).toBeUndefined();
        expect(replay.getRecordingMode()).toBeUndefined();
        expectNothingFromSignIn();

        await navigate(client, "/donors/later", LATER);
        await expectRecords("buffer", LATER);
        expectNothingFromSignIn();
      });
    });
  },
);

const OPERATOR = "replay-proof-operator-area";
const OPERATOR_CONTROL = "replay-proof-operator-control";

function operatorArea() {
  const main = document.createElement("main");
  main.setAttribute("data-slot", "operator-area");
  main.id = OPERATOR;
  main.innerHTML = `<h1>${OPERATOR}</h1><form><input name="domain" value="${OPERATOR_CONTROL}"><button type="button">${OPERATOR_CONTROL}-attach</button></form>`;

  return main;
}

function retainedHidden(...nodes: Node[]) {
  const activity = document.createElement("div");
  activity.style.display = "none";
  activity.append(...nodes);

  return activity;
}

function mutateRetainedOperatorArea() {
  const area = document.querySelector(`#${OPERATOR}`);
  area
    ?.querySelector("input")
    ?.setAttribute("data-mutated", "operator-mutation");
  const extra = document.createElement("p");
  extra.textContent = "operator-mutation-text";
  area?.append(extra);
}

function expectNoOperatorDom(since = 0) {
  const text = recorded(since);
  expect(text).not.toContain(OPERATOR);
  expect(text).not.toContain(OPERATOR_CONTROL);
  expect(text).not.toContain("operator-mutation");
}

function expectNoReplayAtAll() {
  expect(items("replay_recording")).toEqual([]);
  expect(items("replay_event")).toEqual([]);
  expect(errorTags().length).toBeGreaterThan(0);

  for (const tags of errorTags()) {
    expect(tags?.replayId).toBeUndefined();
  }
}

describe.each(["session", "buffer"] as const)(
  "admin Replay and the operator area, sampled for %s, with the real SDK (AL-2671 N6 part 3c)",
  (mode) => {
    it("never serializes a hidden operator area retained in the document while Replay records another page", async () => {
      sampleAs(mode);
      window.history.replaceState({}, "", "/donors");
      document.body.innerHTML = "";
      document.body.append(retainedHidden(operatorArea()), showChooser(PAGE));
      vi.resetModules();
      await APPS.admin();
      await settle();
      mutateRetainedOperatorArea();
      expect(document.querySelector(`#${OPERATOR}`)).not.toBeNull();
      await expectRecords(mode, PAGE);
      expectNoOperatorDom();
    });

    it("starts nothing in a document opened on the operator area, on any page after it", async () => {
      sampleAs(mode);
      window.history.replaceState({}, "", "/operator");
      document.body.innerHTML = "";
      document.body.append(operatorArea());
      vi.resetModules();
      const client = await APPS.admin();
      await settle();
      await errorOn(OPERATOR);
      expect(errorTags().length).toBeGreaterThan(0);

      await navigate(client, "/donors/later", LATER);
      document.querySelector(`#${LATER}`)?.append(document.createElement("p"));
      await errorOn(LATER);
      expectNoReplayAtAll();
    });

    it("after sign-in into the operator area, back or forward to the organization chooser in the same document starts nothing and sends no operator or chooser markup", async () => {
      sampleAs(mode);
      window.history.replaceState({}, "", "/login");
      showSignInShell();
      vi.resetModules();
      const client = await APPS.admin();
      await settle();

      client.onRouterTransitionStart("/operator", "replace");
      await settle();
      window.history.replaceState({ __NA: true }, "", "/operator");
      document.body.innerHTML = "";
      document.body.append(operatorArea());
      await settle();

      for (const [pathname, screen] of [
        ["/forgot-password", SIGN_IN],
        ["/choose-organization", CHOOSER],
      ] as const) {
        History.prototype.replaceState.call(window.history, {}, "", pathname);
        client.onRouterTransitionStart(pathname, "traverse");
        await settle();
        window.history.replaceState({ __NA: true }, "", pathname);
        const retained = [...document.body.childNodes];
        document.body.append(retainedHidden(...retained), showChooser(screen));
        await settle();
      }

      mutateRetainedOperatorArea();
      document
        .querySelector(`#${CHOOSER}`)
        ?.append(document.createElement("p"));
      await errorOn(CHOOSER);

      await navigate(client, "/donors/later", LATER);
      await errorOn(LATER);
      expectNoReplayAtAll();
      expectNoOperatorDom();
      expect(recorded()).not.toContain(CHOOSER);
    });
  },
);

const CARE = "replay-proof-care-page";
const CARED_FOR = "5b0c5a0e-3c1e-4a53-9f0e-6d2f1c7a9b11";
const CARE_ORGANIZATION = "2c9d8f34-7a61-4b0e-8d25-91f3e6b7c840";

const CARE_ADDRESSES = [
  "/care",
  `/care/directory/${CARED_FOR}`,
  `/%63are/directory/${CARED_FOR}`,
  `/${CARE_ORGANIZATION}/care/activity`,
  `/${CARE_ORGANIZATION}~member_care/care/directory/${CARED_FOR}`,
  "/~member_care/care/directory",
];

function careArea() {
  const main = document.createElement("main");
  main.id = CARE;
  main.innerHTML = `<h1>${CARE}</h1><a href="/care/directory/${CARED_FOR}">${CARE}-worker</a>`;

  return main;
}

function mutateRetainedCareArea() {
  const extra = document.createElement("p");
  extra.textContent = "care-mutation-text";
  document.querySelector(`#${CARE}`)?.append(extra);
}

function expectNothingFromCare() {
  const sent = sdk.sent
    .flatMap(([, entries]) =>
      entries
        .filter(([header]) => header.type.startsWith("replay_"))
        .map(([, payload]) => payloadText(payload)),
    )
    .join("\n");

  expect(sent).not.toContain(CARE);
  expect(sent).not.toContain("care-mutation-text");
  expect(sent).not.toContain(CARED_FOR);
}

describe.each(["session", "buffer"] as const)(
  "admin Replay records no Member Care page, sampled for %s, with the real SDK (AL-2899 criterion 3)",
  (mode) => {
    it.each(CARE_ADDRESSES)(
      "starts nothing in a document opened on %s, on any page after it",
      async (address) => {
        sampleAs(mode);
        window.history.replaceState({}, "", address);
        document.body.innerHTML = "";
        document.body.append(careArea());
        vi.resetModules();
        const client = await APPS.admin();
        await settle();
        await errorOn("a care page");

        await navigate(client, "/donors/later", LATER);
        document
          .querySelector(`#${LATER}`)
          ?.append(document.createElement("p"));
        await errorOn(LATER);
        expect(sdk.replays.at(-1)?.getRecordingMode()).toBeUndefined();
        expectNoReplayAtAll();
      },
    );

    it.each(CARE_ADDRESSES)(
      "stops on a soft navigation into %s, and records neither it nor the page it stays hidden behind",
      async (address) => {
        sampleAs(mode);
        const client = await open("admin", "/donors", PAGE);
        await expectRecords(mode, PAGE);
        const replay = sdk.replays.at(-1);
        assert.isDefined(replay);

        client.onRouterTransitionStart(address, "push");
        await settle();
        window.history.pushState({ __NA: true }, "", address);
        document.body.innerHTML = "";
        document.body.append(careArea());
        await settle();
        await errorOn("a care page");
        expect(replay.getRecordingMode()).toBeUndefined();
        const afterCare = sdk.sent.length;

        client.onRouterTransitionStart("/donors/later", "push");
        await settle();
        window.history.pushState({ __NA: true }, "", "/donors/later");
        document.body.replaceChildren(
          retainedHidden(careArea()),
          showChooser(LATER),
        );
        await settle();
        mutateRetainedCareArea();
        await errorOn(LATER);

        expect(replay.getRecordingMode()).toBeUndefined();
        expect(items("replay_recording", afterCare)).toEqual([]);
        expect(errorTags().at(-1)?.replayId).toBeUndefined();
        expectNothingFromCare();
      },
    );

    it("stops when a page changes to a care page with no navigation start, as a redirect does", async () => {
      sampleAs(mode);
      await open("admin", "/donors", PAGE);
      await redirectWithoutTransition(`/care/directory/${CARED_FOR}`, CARE);
      await errorOn("a care page");
      expect(errorTags().length).toBeGreaterThan(0);
      expectNothingFromCare();
    });

    it("still records a page whose address only resembles a care address", async () => {
      sampleAs(mode);
      await open("admin", "/careers/care", PAGE);
      expect(sdk.replays.at(-1)?.getRecordingMode()).toBe(mode);
      await expectRecords(mode, PAGE);
    });
  },
);

const CHECK_IN = "replay-proof-check-in-page";
const CHECK_IN_ORGANIZATION = "7d0e2b96-1f43-4c5a-a8e7-3b6c9d2f5e10";

describe.each(["session", "buffer"] as const)(
  "missionary Replay records no private check-in, sampled for %s, with the real SDK (AL-2141)",
  (mode) => {
    it.each(["/check-in", `/${CHECK_IN_ORGANIZATION}/check-in`])(
      "stops on a navigation into %s, and starts nothing in a document opened there",
      async (address) => {
        sampleAs(mode);
        const client = await open("missionary", "/donors", PAGE);
        await expectRecords(mode, PAGE);
        const replay = sdk.replays.at(-1);
        assert.isDefined(replay);
        await navigate(client, address, CHECK_IN);
        await errorOn(CHECK_IN);
        expect(replay.getRecordingMode()).toBeUndefined();

        await open("missionary", address, CHECK_IN);
        await errorOn(CHECK_IN);
        expect(sdk.replays.at(-1)?.getRecordingMode()).toBeUndefined();

        const sent = sdk.sent.flatMap(([, entries]) =>
          entries
            .filter(([header]) => header.type.startsWith("replay_"))
            .map(([, payload]) => payloadText(payload)),
        );

        expect(sent.join("\n")).not.toContain(CHECK_IN);
      },
    );
  },
);
