import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import {
  afterEach,
  assert,
  beforeEach,
  expect,
  onTestFinished,
  vi,
} from "vitest";
import { z } from "zod";

import CheckInPage from "../../../../apps/missionary/app/check-in/page-client";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/missionary/node_modules/@tanstack/react-query/build/modern/index.js";
import { checkInSaveSchema } from "@asym/database/check-in/answer";
import { markRouteRefusal } from "../../../../packages/database/request-scope-headers";
import { forgetUnconfirmedChange } from "../../../../packages/database/session-hold";
import { RetainedDraftProvider } from "../../../../packages/ui/hooks";

import type { CheckInDraft, CheckInSave } from "@asym/database/check-in/answer";

const ROUTE = "/api/missionary/check-in";

export const FIELD = "Your check-in";

export const OWNER = {
  userId: "00000000-0000-4000-9000-000000000001",
  tenantId: "00000000-0000-4000-8000-0000000000a1",
  contextId: "00000000-0000-4000-8000-000000000001",
};

export const revision = (number: number) =>
  `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;

export const written = (text: string, number: number): CheckInDraft => ({
  text,
  revision: revision(number),
  savedAt: "2026-12-27T09:12:00+00:00",
  keptUntil: "2027-03-27T09:12:00+00:00",
});

export function loseReply(): never {
  throw new TypeError("Lost reply");
}

export const wait = async (ms: number) =>
  await act(async () => await vi.advanceTimersByTimeAsync(ms));

const freshServer = () => ({
  offered: true,
  keptDays: 90,
  stored: null as CheckInDraft | null,
  emptyRevision: null as string | null,
  operationId: null as string | null,
  acceptedBase: null as string | null,
  sequence: 100,
  reads: 0,
  readFailure: null as Response | null,
  saves: Array.of<CheckInSave>(),
  before: (_sent: CheckInSave): Promise<Response | null> | Response | null =>
    null,
  after: (): Response | null => null,
});

function createServer() {
  const server = freshServer();

  const storedAnswer = () => ({
    keptDays: server.keptDays,
    draft: server.stored,
    blankRevision: server.emptyRevision ?? undefined,
  });

  function read() {
    server.reads += 1;

    if (server.readFailure) {
      return server.readFailure.clone();
    }

    return Response.json(
      server.offered || server.stored
        ? { state: "offered", ...storedAnswer(), readOnly: !server.offered }
        : { state: "not_offered" },
    );
  }

  function applySave(sent: CheckInSave) {
    const replay = server.operationId === sent.operationId;

    if (
      replay &&
      server.acceptedBase === sent.expectedRevision &&
      (server.stored?.text ?? "") === sent.text
    ) {
      return sent.expectedRevision === null
        ? Response.json({ state: "ready", revision: server.emptyRevision })
        : Response.json(storedAnswer());
    }

    if (
      !server.offered &&
      (!server.stored || sent.text !== "" || sent.expectedRevision === null)
    ) {
      return Response.json(
        { code: "not_offered", error: "Check-ins aren’t available." },
        { status: 409 },
      );
    }

    if (
      sent.expectedRevision === null &&
      !server.stored &&
      !server.emptyRevision
    ) {
      server.operationId = sent.operationId;
      server.acceptedBase = null;
      server.emptyRevision ??= revision(++server.sequence);

      return Response.json({ state: "ready", revision: server.emptyRevision });
    }

    const current = server.stored?.revision ?? server.emptyRevision;

    if (replay || sent.expectedRevision !== current) {
      return Response.json(
        {
          code: "conflict",
          error: "Changed",
          ...storedAnswer(),
          operationId: server.operationId,
        },
        { status: 409 },
      );
    }

    server.operationId = sent.operationId;
    server.acceptedBase = sent.expectedRevision;
    server.emptyRevision = sent.text ? null : revision(++server.sequence);
    server.stored = sent.text ? written(sent.text, ++server.sequence) : null;

    return server.after() ?? Response.json(storedAnswer());
  }

  async function put(sent: CheckInSave) {
    server.saves.push(sent);

    return (await server.before(sent)) ?? applySave(sent);
  }

  function loseReservationReply(sent: CheckInSave): never {
    applySave(sent);

    return loseReply();
  }

  function delayAnswer() {
    const reply = Promise.withResolvers<null>();

    server.before = async (sent) => {
      const response = applySave(sent);
      await reply.promise;

      return response;
    };

    return async () => {
      server.before = () => null;
      await act(async () => reply.resolve(null));
    };
  }

  return { applySave, delayAnswer, loseReservationReply, put, read, server };
}

export function setupCheckIn() {
  const { applySave, delayAnswer, loseReservationReply, put, read, server } =
    createServer();

  let client: QueryClient;

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    Object.assign(server, freshServer());
    client = new QueryClient();
    vi.stubGlobal("innerWidth", 1440);
    vi.stubGlobal("matchMedia", (media: string) => ({
      media,
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    vi.stubGlobal("fetch", async (route: string, init?: RequestInit) => {
      if (route === `${ROUTE}/entry`) {
        return Response.json({
          state: server.offered || server.stored ? "offered" : "not_offered",
        });
      }

      if (route === ROUTE) {
        return init?.method === "PUT"
          ? await put(
              checkInSaveSchema.parse(JSON.parse(z.string().parse(init.body))),
            )
          : read();
      }

      if (route.endsWith("/entry")) {
        return Response.json({ state: "not_offered" });
      }

      return Response.json({ error: "Not here" }, { status: 401 });
    });
  });

  afterEach(async () => {
    cleanup();
    client.clear();
    await vi.advanceTimersByTimeAsync(60_000);

    for (const region of document.querySelectorAll("[data-ui-sdk-announcer]")) {
      region.remove();
    }

    forgetUnconfirmedChange();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  const page = (
    owner: typeof OWNER | null = OWNER,
    body = <CheckInPage />,
    writable = true,
  ) => (
    <PathnameContext value="/check-in">
      <QueryClientProvider client={client}>
        <RetainedDraftProvider owner={owner} writable={writable}>
          <main>{body}</main>
        </RetainedDraftProvider>
      </QueryClientProvider>
    </PathnameContext>
  );

  async function openPage() {
    const view = render(page());
    await screen.findByLabelText(FIELD);

    return view;
  }

  async function refresh() {
    await act(async () => {
      await client.refetchQueries();
    });
    await wait(50);
  }

  return {
    applySave,
    delayAnswer,
    getClient: () => client,
    loseReservationReply,
    openPage,
    page,
    read,
    refresh,
    server,
  };
}

export const field = () => screen.getByLabelText<HTMLTextAreaElement>(FIELD);

export const write = (text: string) =>
  fireEvent.change(field(), { target: { value: text } });

export const press = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));

export const says = async (text: RegExp) =>
  await waitFor(() =>
    expect(screen.getByRole("main").textContent).toMatch(text),
  );

export const notice = async () =>
  await within(screen.getByRole("main")).findByRole("alert");

export const noNotice = () =>
  expect(within(screen.getByRole("main")).queryByRole("alert")).toBeNull();

export const OFFLINE = () => Promise.reject(new TypeError("Failed to fetch"));

export const denied = () =>
  markRouteRefusal(
    Response.json({ code: "not_permitted_or_not_found" }, { status: 404 }),
  );

export function delayEntryRefresh() {
  const original = globalThis.fetch;
  const reply = Promise.withResolvers<Response>();
  let requested = false;
  vi.stubGlobal("fetch", (route: string, init?: RequestInit) => {
    if (route === `${ROUTE}/entry`) {
      requested = true;

      return reply.promise;
    }

    return original(route, init);
  });

  return async (state: "offered" | "not_offered" | "offline" = "offered") => {
    expect(requested).toBe(true);
    vi.stubGlobal("fetch", original);
    await act(async () => {
      if (state === "offline") {
        reply.reject(new TypeError("Failed to fetch"));
      } else {
        reply.resolve(Response.json({ state }));
      }
    });
  };
}

export function listenToStatus() {
  const spoken = Array.of<string>();
  const region = document.querySelector('[data-ui-sdk-announcer=""]');
  assert(region);

  const listener = new MutationObserver(() => {
    const heard = region.textContent;

    if (heard) {
      spoken.push(heard);
    }
  });

  listener.observe(region, {
    childList: true,
    subtree: true,
    characterData: true,
  });
  onTestFinished(() => listener.disconnect());

  return spoken;
}
