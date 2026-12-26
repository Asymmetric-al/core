// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { z } from "zod";

import { EveAdminMemoryPanel } from "../../../../../apps/admin/app/(app)/settings/eve/admin-memory-panel";
import { EveApprovalBudgetPanel } from "../../../../../apps/admin/app/(app)/settings/eve/approval-budget-panel";
import { EveEngineeringMonitorsPanel } from "../../../../../apps/admin/app/(app)/settings/eve/engineering-monitors-panel";
import { EveLaunchReadinessPanel } from "../../../../../apps/admin/app/(app)/settings/eve/launch-readiness-panel";
import { EveModelPolicyPanel } from "../../../../../apps/admin/app/(app)/settings/eve/model-policy-panel";
import { EveNotificationsPanel } from "../../../../../apps/admin/app/(app)/settings/eve/notifications-panel";
import EveGovernancePage from "../../../../../apps/admin/app/(app)/settings/eve/page-client";
import { EveRetentionPanel } from "../../../../../apps/admin/app/(app)/settings/eve/retention-panel";
import { pressGrant } from "../../../../../apps/admin/features/mission-control/grant-identity";
import { forgetUnconfirmedWrites } from "../../../../../apps/admin/features/mission-control/use-reread-after-unknown";
import { createClearedEveKillSwitchState } from "../../../../../packages/api/src/eve/governance/types";
import { createDefaultEveModelPolicy } from "../../../../../packages/api/src/eve/model-policy";
import { getQueryClient } from "../../../../../packages/database/providers/query-client";
import { QueryProvider } from "../../../../../packages/database/providers/query-provider";

import type { ComponentType } from "react";

import { DocumentScopeProvider } from "@asym/database/document-scope";

const originalAddress = window.location.href;

function scopeFor(userId: string, tenantId: string) {
  return {
    addressPrefix: `/${tenantId}`,
    assignmentId: `${userId}-in-${tenantId}`,
    tenantId,
    userId,
  };
}

const scope = scopeFor("user-a", "tenant-a");

async function openOtherDocument(userId: string, tenantId: string) {
  vi.resetModules();
  const next = scopeFor(userId, tenantId);
  window.history.replaceState(null, "", next.addressPrefix);

  const { DocumentScopeProvider: Document } =
    await import("@asym/database/document-scope");

  const { QueryProvider: Queries, getQueryClient: getClient } =
    await import("@asym/database/providers");

  const { EveApprovalBudgetPanel: Panel } =
    await import("../../../../../apps/admin/app/(app)/settings/eve/approval-budget-panel");

  const { forgetUnconfirmedWrites: forget } =
    await import("../../../../../apps/admin/features/mission-control/use-reread-after-unknown");

  onTestFinished(() => {
    getClient().clear();
    forget();
  });
  render(
    <Document scope={next}>
      <Queries>
        <Panel />
      </Queries>
    </Document>,
  );
}

const AT = "2026-12-05T00:00:00.000Z";

const UNKNOWN_CHANGE =
  "The change may have been made, but its answer couldn’t be read. What is stored is being read again: check it before you try again.";

type Reply =
  | { status?: number; body: unknown }
  | { status?: number; raw: string }
  | { held: Promise<Response> };

function held() {
  let answer: (body: unknown) => void = () => {};

  const reply: Reply = {
    held: new Promise<Response>((resolve) => {
      answer = (body) =>
        resolve(
          Response.json(body, {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
    }),
  };

  return { reply, answer: (body: unknown) => answer(body) };
}

function answerWith(reply: Reply): Promise<Response> {
  if ("held" in reply) {
    return reply.held.then((response) => response.clone());
  }

  const status = reply.status ?? 200;

  return Promise.resolve(
    new Response("raw" in reply ? reply.raw : JSON.stringify(reply.body), {
      status,
      headers: { "content-type": "application/json" },
    }),
  );
}

const unexpectedRequests: string[] = [];

const backgroundReads = new Set([
  "/api/admin/eve/admin-memory",
  "/api/admin/eve/approval-budget",
  "/api/admin/eve/engineering-monitors",
  "/api/admin/eve/governance",
  "/api/admin/eve/launch-readiness",
  "/api/admin/eve/launch-readiness/operators",
  "/api/admin/eve/model-policy",
  "/api/admin/eve/notifications",
  "/api/admin/eve/retention",
]);

function unexpected(url: string, method: string): never {
  const request = `${method} ${url}`;
  unexpectedRequests.push(request);
  throw new Error(request);
}

function serving(path: string, replies: Record<string, Reply[]>) {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);

      if (url !== path) {
        const otherMethod =
          input instanceof Request ? input.method : (init?.method ?? "GET");

        if (otherMethod === "GET" && backgroundReads.has(url)) {
          return Response.json({ error: "Unavailable" }, { status: 503 });
        }

        unexpected(url, otherMethod);
      }

      const method =
        input instanceof Request ? input.method : (init?.method ?? "GET");

      calls.push(method);
      const queue = replies[method] ?? [];
      const reply = queue.length > 1 ? queue.shift() : queue[0];

      if (!reply) {
        unexpected(url, method);
      }

      return await answerWith(reply);
    }),
  );

  return calls;
}

function show(Screen: ComponentType) {
  return render(
    <DocumentScopeProvider scope={scope}>
      <QueryProvider>
        <Screen />
      </QueryProvider>
    </DocumentScopeProvider>,
  );
}

function unavailable(element: HTMLElement) {
  return (
    ("disabled" in element && element.disabled === true) ||
    element.getAttribute("aria-disabled") === "true"
  );
}

beforeEach(() => {
  getQueryClient().clear();
  window.localStorage.clear();
  window.history.replaceState(null, "", scope.addressPrefix);
  render(
    <DocumentScopeProvider scope={scope}>{null}</DocumentScopeProvider>,
  ).unmount();
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => false,
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  getQueryClient().clear();
  forgetUnconfirmedWrites();
  window.history.replaceState(null, "", originalAddress);

  if (unexpectedRequests.length) {
    throw new Error(unexpectedRequests.splice(0).join(", "));
  }

  window.localStorage.clear();
});

const budget = (additionalRequests: number) => ({
  additionalInputTokens: 0,
  additionalOutputTokens: 0,
  additionalRequests,
  additionalUsdMicros: 0,
  id: "budget-1",
  overrideIds: [],
  maxInputTokens: 1000,
  maxOutputTokens: 1000,
  maxRequests: 10,
  maxUsdMicros: 1_000_000,
  scopeId: "reviewer",
  scopeType: "model_role",
  usedInputTokens: 0,
  usedOutputTokens: 0,
  usedRequests: 2,
  usedUsdMicros: 0,
  windowSeconds: 60,
});

const budgetView = (additionalRequests: number) => ({
  approvals: [],
  budgets: [budget(additionalRequests)],
  catalog: [],
  decisions: [],
  policies: [],
  requestId: "request-1",
});

const GRANT = "Add one request for 1 hour to model_role: reviewer";

describe("a budget grant whose answer cannot be read is never offered again until what is stored has been read (rule A, BLOCKING)", () => {
  const path = "/api/admin/eve/approval-budget";

  it("keeps the grant unavailable after a cut-off answer, reads again at once, then shows the stored allowance and offers the grant", async () => {
    const reread = held();

    const calls = serving(path, {
      GET: [{ body: budgetView(0) }, reread.reply],
      POST: [{ raw: '{"approvals":[' }],
    });

    show(EveApprovalBudgetPanel);
    await expect(screen.findByText(/2 \/ 10\s+requests/)).resolves.toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: GRANT }));

    await waitFor(() =>
      expect(calls.filter((method) => method === "GET")).toHaveLength(2),
    );
    expect(unavailable(screen.getByRole("button", { name: GRANT }))).toBe(true);
    await expect(
      screen.findAllByText(UNKNOWN_CHANGE, { exact: false }),
    ).resolves.not.toHaveLength(0);
    expect(screen.queryAllByText(/failed/i)).toHaveLength(0);

    reread.answer(budgetView(1));

    await expect(screen.findByText(/2 \/ 11\s+requests/)).resolves.toBeTruthy();
    await waitFor(() =>
      expect(unavailable(screen.getByRole("button", { name: GRANT }))).toBe(
        false,
      ),
    );
  });

  it("keeps the grant unavailable when the request throws after it was sent, and never shows the exception's own words", async () => {
    const reread = held();

    const calls = serving(path, {
      GET: [{ body: budgetView(0) }, reread.reply],
    });

    const fetchMock = vi.mocked(fetch);
    const answer = fetchMock.getMockImplementation();
    assert.isDefined(answer);
    fetchMock.mockImplementation(async (input, init) => {
      if ((init?.method ?? "GET") === "POST") {
        throw new TypeError("Failed to fetch");
      }

      return await answer(input, init);
    });
    show(EveApprovalBudgetPanel);
    fireEvent.click(await screen.findByRole("button", { name: GRANT }));

    await waitFor(() =>
      expect(calls.filter((method) => method === "GET")).toHaveLength(2),
    );
    expect(unavailable(screen.getByRole("button", { name: GRANT }))).toBe(true);
    await expect(
      screen.findAllByText(UNKNOWN_CHANGE, { exact: false }),
    ).resolves.not.toHaveLength(0);
    expect(screen.queryAllByText("Failed to fetch")).toHaveLength(0);
  });

  it("says a server failure may have made the grant, since the route may have failed after storing it", async () => {
    const calls = serving(path, {
      GET: [{ body: budgetView(0) }, held().reply],
      POST: [{ status: 500, body: { error: "Internal error" } }],
    });

    show(EveApprovalBudgetPanel);
    fireEvent.click(await screen.findByRole("button", { name: GRANT }));

    await waitFor(() =>
      expect(calls.filter((method) => method === "GET")).toHaveLength(2),
    );
    expect(unavailable(screen.getByRole("button", { name: GRANT }))).toBe(true);
    await expect(
      screen.findAllByText(UNKNOWN_CHANGE, { exact: false }),
    ).resolves.not.toHaveLength(0);
    expect(screen.queryAllByText("Internal error")).toHaveLength(0);
  });

  it("leaves the grant available after a definite refusal the route sent", async () => {
    const calls = serving(path, {
      GET: [{ body: budgetView(0) }],
      POST: [
        {
          status: 409,
          body: { error: "Override limit reached for this scope." },
        },
      ],
    });

    show(EveApprovalBudgetPanel);
    fireEvent.click(await screen.findByRole("button", { name: GRANT }));

    await expect(
      screen.findByText("Override limit reached for this scope."),
    ).resolves.toBeTruthy();
    expect(unavailable(screen.getByRole("button", { name: GRANT }))).toBe(
      false,
    );
    expect(calls.filter((method) => method === "GET")).toHaveLength(1);
  });
});

const policyRecord = {
  id: "policy-1",
  policy: createDefaultEveModelPolicy(),
  policyHash: "policy-hash",
  createdAt: AT,
  createdByProfileId: "profile-1",
  evalStatus: "passed",
  status: "active",
  version: 1,
};

const policyView = (budgetOverrides: unknown[]) => ({
  activePolicy: policyRecord,
  canManage: true,
  budgetOverrides,
  policies: [policyRecord],
  requestId: "request-1",
});

const storedOverride = {
  additionalInputTokens: 0,
  additionalOutputTokens: 0,
  additionalRequests: 10,
  additionalUsdMicros: 1_000_000,
  createdAt: AT,
  expiresAt: AT,
  id: "override-1",
  policyId: "policy-1",
  reason: "Bounded review allowance",
  scopeId: "agent",
  scopeType: "role",
};

async function reviewOverride() {
  fireEvent.change(await screen.findByLabelText("Reason"), {
    target: { value: "Bounded review allowance" },
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Review emergency override" }),
  );
  await expect(screen.findByRole("alertdialog")).resolves.toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: "Confirm bounded override" }),
  );
}

describe("a model-policy override whose answer cannot be read is never offered again until what is stored has been read (rule A, BLOCKING)", () => {
  const path = "/api/admin/eve/model-policy";

  it("keeps the override unavailable after a cut-off answer, reads again at once, then offers it once the read succeeds", async () => {
    const reread = held();

    const calls = serving(path, {
      GET: [{ body: policyView([]) }, reread.reply],
      PATCH: [{ raw: '{"activePolicy":' }],
    });

    show(EveModelPolicyPanel);
    await reviewOverride();

    await waitFor(() =>
      expect(calls.filter((method) => method === "GET")).toHaveLength(2),
    );
    expect(
      unavailable(
        screen.getByRole("button", { name: "Review emergency override" }),
      ),
    ).toBe(true);
    await expect(
      screen.findAllByText(UNKNOWN_CHANGE, { exact: false }),
    ).resolves.not.toHaveLength(0);
    expect(screen.queryAllByText(/failed/i)).toHaveLength(0);

    reread.answer(policyView([storedOverride]));

    await waitFor(() =>
      expect(
        unavailable(
          screen.getByRole("button", { name: "Review emergency override" }),
        ),
      ).toBe(false),
    );
  });

  it("reloads the model policy without sending another override", async () => {
    const calls = serving(path, {
      GET: [
        { body: policyView([]) },
        { status: 503, body: { error: "Policy unavailable." } },
        { body: policyView([storedOverride]) },
      ],
      PATCH: [{ raw: '{"activePolicy":' }],
    });

    show(EveModelPolicyPanel);
    await reviewOverride();
    fireEvent.click(
      await screen.findByRole("button", { name: "Reload model policy" }),
    );

    await waitFor(() => expect(screen.queryByText(READ_FAILED_TOO)).toBeNull());
    expect(calls).toEqual(["GET", "PATCH", "GET", "GET"]);
  });

  it("leaves the override available after a definite refusal the route sent", async () => {
    serving(path, {
      GET: [{ body: policyView([]) }],
      PATCH: [
        { status: 403, body: { error: "Override permission required." } },
      ],
    });
    show(EveModelPolicyPanel);
    await reviewOverride();

    await expect(
      screen.findByText("Override permission required."),
    ).resolves.toBeTruthy();
    expect(
      unavailable(
        screen.getByRole("button", { name: "Review emergency override" }),
      ),
    ).toBe(false);
  });
});

const IDENTITY =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const CUT_OFF: Reply = { raw: '{"approvals":[' };
const NOT_CONFIRMED = "Earlier allowance not confirmed";
const START_NEW = /^Start a new allowance instead/;

type Sent = { overrideId: unknown; reason: unknown };

function postedBody(init: RequestInit | undefined) {
  const text = init?.body;
  const body: unknown = JSON.parse(z.string().parse(text));
  assert(body instanceof Object && !Array.isArray(body));

  return body;
}

function grantRoute(
  path: string,
  read: (sent: Sent[]) => { requestId: string },
  write: (body: Sent, sent: Sent[]) => Reply,
) {
  const sent: Sent[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);

      if (url !== path) {
        const otherMethod =
          input instanceof Request ? input.method : (init?.method ?? "GET");

        if (otherMethod === "GET" && backgroundReads.has(url)) {
          return Response.json({ error: "Unavailable" }, { status: 503 });
        }

        unexpected(url, otherMethod);
      }

      if ((init?.method ?? "GET") === "GET") {
        return await answerWith({ body: read(sent) });
      }

      const expectedMethod =
        path === "/api/admin/eve/model-policy" ? "PATCH" : "POST";

      if (init?.method !== expectedMethod) {
        unexpected(url, init?.method ?? "GET");
      }

      const body = postedBody(init);
      assert("overrideId" in body && "reason" in body);
      sent.push(body);

      return await answerWith(write(body, sent));
    }),
  );

  return sent;
}

function storedNow() {
  return Array.from({ length: window.localStorage.length }, (_, index) => {
    const key = window.localStorage.key(index) ?? "";

    return [key, window.localStorage.getItem(key) ?? ""] as const;
  });
}

describe("a grant asked for once is applied at most once: until a read shows it or the person starts a new one, the next press sends the first identity again (R1, BLOCKING)", () => {
  describe("the approval-budget allowance", () => {
    const path = "/api/admin/eve/approval-budget";

    const showing = (sent: Sent[]) => ({
      ...budgetView(sent.length),
      budgets: [
        {
          ...budget(sent.length),
          overrideIds: sent.map((body) => String(body.overrideId)),
        },
      ],
    });

    const receipt = (body: Sent, sent: Sent[]): Reply => ({
      body: {
        ...showing(sent),
        mutation: {
          action: "override_budget",
          result: { overrideId: body.overrideId },
        },
      },
    });

    async function pressWhenOffered() {
      await screen.findByRole("button", { name: GRANT });
      await waitFor(() =>
        expect(unavailable(screen.getByRole("button", { name: GRANT }))).toBe(
          false,
        ),
      );
      fireEvent.click(screen.getByRole("button", { name: GRANT }));
    }

    it("sends the first identity and contents again after an unknown outcome and a remount", async () => {
      const sent = grantRoute(
        path,
        () => budgetView(0),
        () => CUT_OFF,
      );

      const first = show(EveApprovalBudgetPanel);
      await pressWhenOffered();
      await waitFor(() => expect(sent).toHaveLength(1));
      await expect(screen.findByText(NOT_CONFIRMED)).resolves.toBeTruthy();

      first.unmount();
      show(EveApprovalBudgetPanel);
      await expect(screen.findByText(NOT_CONFIRMED)).resolves.toBeTruthy();
      await pressWhenOffered();

      await waitFor(() => expect(sent).toHaveLength(2));
      expect(sent[0]?.overrideId).toMatch(IDENTITY);
      expect(sent[1]).toEqual(sent[0]);
    });

    it("keeps an unreadable allowance pending without sending a replacement", async () => {
      const sent = grantRoute(
        path,
        () => budgetView(0),
        () => CUT_OFF,
      );

      const first = show(EveApprovalBudgetPanel);
      await pressWhenOffered();
      await screen.findByText(NOT_CONFIRMED);
      first.unmount();

      for (const [key, raw] of storedNow()) {
        window.localStorage.setItem(
          key,
          raw.replace('"override_budget"', '"unreadable"'),
        );
      }

      show(EveApprovalBudgetPanel);
      await screen.findByText(NOT_CONFIRMED);
      await pressWhenOffered();
      await screen.findByText(
        "The earlier allowance could not be read. Check it before starting a new one.",
      );
      expect(sent).toHaveLength(1);
      expect(screen.getByText(NOT_CONFIRMED)).toBeTruthy();
      expect(screen.getByRole("button", { name: START_NEW })).toBeTruthy();
    });

    it("asks with a new identity once a read shows the allowance the first one applied", async () => {
      const sent = grantRoute(path, showing, (body, all) =>
        all.length === 1 ? CUT_OFF : receipt(body, all),
      );

      show(EveApprovalBudgetPanel);
      await pressWhenOffered();
      await expect(
        screen.findByText(/2 \/ 11\s+requests/),
      ).resolves.toBeTruthy();
      await waitFor(() => expect(screen.queryByText(NOT_CONFIRMED)).toBeNull());

      await pressWhenOffered();

      await waitFor(() => expect(sent).toHaveLength(2));
      expect(sent[0]?.overrideId).toMatch(IDENTITY);
      expect(sent[1]?.overrideId).toMatch(IDENTITY);
      expect(sent[1]?.overrideId).not.toBe(sent[0]?.overrideId);
    });

    it("asks with a new identity after the receipt names the first one, though no read or view shows it", async () => {
      const sent = grantRoute(
        path,
        () => budgetView(0),
        (body, all): Reply => ({
          body: {
            ...budgetView(all.length),
            mutation: {
              action: "override_budget",
              result: { overrideId: body.overrideId },
            },
          },
        }),
      );

      show(EveApprovalBudgetPanel);
      await pressWhenOffered();
      await waitFor(() => expect(sent).toHaveLength(1));

      await pressWhenOffered();

      await waitFor(() => expect(sent).toHaveLength(2));
      expect(sent[0]?.overrideId).toMatch(IDENTITY);
      expect(sent[1]?.overrideId).not.toBe(sent[0]?.overrideId);
      expect(screen.queryByText(NOT_CONFIRMED)).toBeNull();
    });

    it("asks with a new identity once the person says they start a new allowance", async () => {
      const sent = grantRoute(
        path,
        () => budgetView(0),
        (body, all) => (all.length === 1 ? CUT_OFF : receipt(body, all)),
      );

      show(EveApprovalBudgetPanel);
      await pressWhenOffered();
      await expect(screen.findByText(NOT_CONFIRMED)).resolves.toBeTruthy();

      await waitFor(() =>
        expect(
          unavailable(screen.getByRole("button", { name: START_NEW })),
        ).toBe(false),
      );
      fireEvent.click(screen.getByRole("button", { name: START_NEW }));
      await waitFor(() => expect(screen.queryByText(NOT_CONFIRMED)).toBeNull());
      await pressWhenOffered();

      await waitFor(() => expect(sent).toHaveLength(2));
      expect(sent[0]?.overrideId).toMatch(IDENTITY);
      expect(sent[1]?.overrideId).toMatch(IDENTITY);
      expect(sent[1]?.overrideId).not.toBe(sent[0]?.overrideId);
    });

    it("asks with a new identity after a definite refusal of the first press", async () => {
      const sent = grantRoute(
        path,
        () => budgetView(0),
        (body, all) =>
          all.length === 1
            ? { status: 403, body: { error: "Override permission required." } }
            : receipt(body, all),
      );

      show(EveApprovalBudgetPanel);
      await pressWhenOffered();
      await expect(
        screen.findByText("Override permission required."),
      ).resolves.toBeTruthy();
      expect(screen.queryByText(NOT_CONFIRMED)).toBeNull();

      await pressWhenOffered();

      await waitFor(() => expect(sent).toHaveLength(2));
      expect(sent[0]?.overrideId).toMatch(IDENTITY);
      expect(sent[1]?.overrideId).not.toBe(sent[0]?.overrideId);
    });

    it.each([
      ["another login in the same organization", "user-b", "tenant-a"],
      ["the same login in another organization", "user-a", "tenant-b"],
    ])(
      "shows %s no earlier allowance, and its press sends its own contents under a new identity",
      async (_case, userId, tenantId) => {
        const sent = grantRoute(
          path,
          () => budgetView(0),
          () => CUT_OFF,
        );

        const first = show(EveApprovalBudgetPanel);
        await pressWhenOffered();
        await waitFor(() => expect(sent).toHaveLength(1));
        await expect(screen.findByText(NOT_CONFIRMED)).resolves.toBeTruthy();
        first.unmount();

        await openOtherDocument(userId, tenantId);
        await screen.findByRole("button", { name: GRANT });
        expect(screen.queryByText(NOT_CONFIRMED)).toBeNull();
        await pressWhenOffered();

        await waitFor(() => expect(sent).toHaveLength(2));
        expect(sent[1]?.overrideId).toMatch(IDENTITY);
        expect(sent[1]?.overrideId).not.toBe(sent[0]?.overrideId);
      },
    );

    it("finds an identity another tab left unresolved, and a press here sends it", async () => {
      const sent = grantRoute(
        path,
        () => budgetView(0),
        () => CUT_OFF,
      );

      const otherTab = show(EveApprovalBudgetPanel);
      await pressWhenOffered();
      await waitFor(() => expect(sent).toHaveLength(1));
      const leftByOtherTab = storedNow();
      expect(leftByOtherTab).not.toHaveLength(0);
      otherTab.unmount();
      window.localStorage.clear();

      show(EveApprovalBudgetPanel);
      await screen.findByRole("button", { name: GRANT });
      expect(screen.queryByText(NOT_CONFIRMED)).toBeNull();

      for (const [key, value] of leftByOtherTab) {
        window.localStorage.setItem(key, value);
        window.dispatchEvent(new StorageEvent("storage", { key }));
      }

      await expect(screen.findByText(NOT_CONFIRMED)).resolves.toBeTruthy();
      await pressWhenOffered();

      await waitFor(() => expect(sent).toHaveLength(2));
      expect(sent[0]?.overrideId).toMatch(IDENTITY);
      expect(sent[1]).toEqual(sent[0]);
    });
  });

  describe("the model-policy emergency allowance", () => {
    const path = "/api/admin/eve/model-policy";

    const receipt = (body: Sent): Reply => ({
      body: {
        ...policyView([]),
        mutation: { action: "override_budget", overrideId: body.overrideId },
      },
    });

    async function confirmWhenOffered() {
      await waitFor(() =>
        expect(
          unavailable(
            screen.getByRole("button", { name: "Review emergency override" }),
          ),
        ).toBe(false),
      );
      await reviewOverride();
    }

    it("sends the first identity and contents again after an unknown outcome and a remount", async () => {
      const sent = grantRoute(
        path,
        () => policyView([]),
        () => ({ raw: '{"activePolicy":' }),
      );

      const first = show(EveModelPolicyPanel);
      await screen.findByLabelText("Reason");
      await confirmWhenOffered();
      await waitFor(() => expect(sent).toHaveLength(1));
      await expect(screen.findByText(NOT_CONFIRMED)).resolves.toBeTruthy();

      first.unmount();
      show(EveModelPolicyPanel);
      await expect(screen.findByText(NOT_CONFIRMED)).resolves.toBeTruthy();
      await confirmWhenOffered();

      await waitFor(() => expect(sent).toHaveLength(2));
      expect(sent[0]?.overrideId).toMatch(IDENTITY);
      expect(sent[1]).toEqual(sent[0]);
    });

    it("does not ask for a reason it will not send when the earlier allowance is sent again", async () => {
      const sent = grantRoute(
        path,
        () => policyView([]),
        () => ({ raw: '{"activePolicy":' }),
      );

      const first = show(EveModelPolicyPanel);
      await screen.findByLabelText("Reason");
      await confirmWhenOffered();
      await waitFor(() => expect(sent).toHaveLength(1));
      first.unmount();

      show(EveModelPolicyPanel);
      await expect(screen.findByText(NOT_CONFIRMED)).resolves.toBeTruthy();
      const reason = screen.getByLabelText("Reason");
      assert.instanceOf(reason, HTMLInputElement);
      expect(reason.value).toBe("");
      await waitFor(() =>
        expect(
          unavailable(
            screen.getByRole("button", { name: "Review emergency override" }),
          ),
        ).toBe(false),
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Review emergency override" }),
      );

      expect(screen.queryByText("Enter a reason.")).toBeNull();
      await expect(screen.findByRole("alertdialog")).resolves.toBeTruthy();
      fireEvent.click(
        screen.getByRole("button", { name: "Confirm bounded override" }),
      );
      await waitFor(() => expect(sent).toHaveLength(2));
      expect(sent[1]).toEqual(sent[0]);
    });

    it("asks with a new identity once the person says they start a new allowance", async () => {
      const sent = grantRoute(
        path,
        () => policyView([]),
        (body, all) =>
          all.length === 1 ? { raw: '{"activePolicy":' } : receipt(body),
      );

      show(EveModelPolicyPanel);
      await screen.findByLabelText("Reason");
      await confirmWhenOffered();
      await expect(screen.findByText(NOT_CONFIRMED)).resolves.toBeTruthy();

      await waitFor(() =>
        expect(
          unavailable(screen.getByRole("button", { name: START_NEW })),
        ).toBe(false),
      );
      fireEvent.click(screen.getByRole("button", { name: START_NEW }));
      await waitFor(() => expect(screen.queryByText(NOT_CONFIRMED)).toBeNull());
      await confirmWhenOffered();

      await waitFor(() => expect(sent).toHaveLength(2));
      expect(sent[0]?.overrideId).toMatch(IDENTITY);
      expect(sent[1]?.overrideId).toMatch(IDENTITY);
      expect(sent[1]?.overrideId).not.toBe(sent[0]?.overrideId);
    });

    it("asks with a new identity after the receipt names the first one, and once a read shows the allowance", async () => {
      const sent = grantRoute(
        path,
        (all) =>
          policyView(
            all.slice(1).map((body) => ({
              ...storedOverride,
              id: body.overrideId,
            })),
          ),
        (body, all) =>
          all.length === 2 ? { raw: '{"activePolicy":' } : receipt(body),
      );

      show(EveModelPolicyPanel);
      await screen.findByLabelText("Reason");
      await confirmWhenOffered();
      await waitFor(() => expect(sent).toHaveLength(1));
      await confirmWhenOffered();
      await waitFor(() => expect(sent).toHaveLength(2));
      await waitFor(() => expect(screen.queryByText(NOT_CONFIRMED)).toBeNull());
      await confirmWhenOffered();

      await waitFor(() => expect(sent).toHaveLength(3));
      const identities = sent.map((body) => body.overrideId);

      for (const identity of identities) {
        expect(identity).toMatch(IDENTITY);
      }

      expect(new Set(identities).size).toBe(3);
    });

    it("stops counting an earlier allowance at its expiry while the panel stays open: the alert and the stored entry go, and the form asks for a reason and sends a new identity", async () => {
      const sent = grantRoute(path, () => policyView([]), receipt);
      show(EveModelPolicyPanel);
      await screen.findByLabelText("Reason");
      let earlier = "";
      act(() => {
        earlier = pressGrant(
          "model",
          { scopeType: "role", scopeId: "agent" },
          (overrideId) => ({
            action: "override_budget",
            overrideId,
            policyId: "policy-1",
            scopeType: "role",
            scopeId: "agent",
            additionalUsdMicros: 1_000_000,
            additionalInputTokens: 0,
            additionalOutputTokens: 0,
            additionalRequests: 10,
            expiresAt: new Date(Date.now() + 1500).toISOString(),
            reason: "Outage cover",
          }),
        ).overrideId;
      });
      await expect(screen.findByText(NOT_CONFIRMED)).resolves.toBeTruthy();

      await waitFor(
        () => expect(screen.queryByText(NOT_CONFIRMED)).toBeNull(),
        { timeout: 4000 },
      );
      expect(
        storedNow().filter(([key]) =>
          key.startsWith("asym.admin.unresolved-grants"),
        ),
      ).toEqual([]);
      fireEvent.click(
        screen.getByRole("button", { name: "Review emergency override" }),
      );
      await expect(screen.findByText("Enter a reason.")).resolves.toBeTruthy();
      expect(screen.queryByRole("alertdialog")).toBeNull();

      await confirmWhenOffered();
      await waitFor(() => expect(sent).toHaveLength(1));
      expect(sent[0]?.overrideId).toMatch(IDENTITY);
      expect(sent[0]?.overrideId).not.toBe(earlier);
      expect(sent[0]?.reason).toBe("Bounded review allowance");
    });
  });
});

describe("the model-policy allowance form acts on what it showed, and the allowances list says what is in force (item 25)", () => {
  const path = "/api/admin/eve/model-policy";

  function seedAllowance(expiresInMs: number) {
    let overrideId = "";
    act(() => {
      overrideId = pressGrant(
        "model",
        { scopeType: "role", scopeId: "agent" },
        (id) => ({
          action: "override_budget",
          overrideId: id,
          policyId: "policy-1",
          scopeType: "role",
          scopeId: "agent",
          additionalUsdMicros: 1_000_000,
          additionalInputTokens: 0,
          additionalOutputTokens: 0,
          additionalRequests: 10,
          expiresAt: new Date(Date.now() + expiresInMs).toISOString(),
          reason: "Outage cover",
        }),
      ).overrideId;
    });

    return overrideId;
  }

  it("sends nothing when the allowance it opened to send again expires before Confirm: the dialog closes and the form asks for a reason", async () => {
    const sent = grantRoute(
      path,
      () => policyView([]),
      () => ({ body: policyView([]) }),
    );

    show(EveModelPolicyPanel);
    await screen.findByLabelText("Reason");
    seedAllowance(1500);
    await expect(screen.findByText(NOT_CONFIRMED)).resolves.toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Review emergency override" }),
    );
    await expect(screen.findByRole("alertdialog")).resolves.toBeTruthy();

    await waitFor(() => expect(screen.queryByText(NOT_CONFIRMED)).toBeNull(), {
      timeout: 4000,
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm bounded override" }),
    );

    await expect(screen.findByText("Enter a reason.")).resolves.toBeTruthy();
    expect(sent).toHaveLength(0);
  });

  it("sends nothing when the allowance it opened to send again has expired by Confirm though the screen still shows it: no new identity or expiry is made, and the dialog closes", async () => {
    const sent = grantRoute(
      path,
      () => policyView([]),
      () => ({ body: policyView([]) }),
    );

    show(EveModelPolicyPanel);
    await screen.findByLabelText("Reason");
    const earlier = seedAllowance(60_000);
    await expect(screen.findByText(NOT_CONFIRMED)).resolves.toBeTruthy();
    fireEvent.change(screen.getByLabelText("Reason"), {
      target: { value: "Bounded review allowance" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Review emergency override" }),
    );
    await expect(screen.findByRole("alertdialog")).resolves.toBeTruthy();

    const now = Date.now.bind(Date);
    const futureNow = () => now() + 120_000;

    const clock = vi.spyOn(Date, "now").mockImplementation(futureNow);

    try {
      expect(screen.getByText(NOT_CONFIRMED)).toBeTruthy();
      fireEvent.click(
        screen.getByRole("button", { name: "Confirm bounded override" }),
      );

      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
      await waitFor(() => {
        expect(sent).toHaveLength(0);
        expect(screen.queryByText(NOT_CONFIRMED)).toBeNull();
      });
      expect(
        storedNow().filter(([key]) =>
          key.startsWith("asym.admin.unresolved-grants"),
        ),
      ).toEqual([]);
      expect(earlier).toMatch(IDENTITY);
    } finally {
      clock.mockRestore();
    }
  });

  it("finds the earlier allowance for a scope typed with spaces, and sends that allowance again", async () => {
    const sent = grantRoute(
      path,
      () => policyView([]),
      () => ({ body: policyView([]) }),
    );

    const earlier = seedAllowance(3_600_000);
    show(EveModelPolicyPanel);
    await expect(screen.findByText(NOT_CONFIRMED)).resolves.toBeTruthy();
    fireEvent.change(screen.getByLabelText("Scope identifier"), {
      target: { value: " agent " },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Review emergency override" }),
    );
    await expect(screen.findByRole("alertdialog")).resolves.toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm bounded override" }),
    );

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ overrideId: earlier, scopeId: "agent" });
  });

  it("shows an allowance under one cent as what it is, never as 0.00 USD", async () => {
    grantRoute(
      path,
      () => policyView([{ ...storedOverride, additionalUsdMicros: 1000 }]),
      () => ({ body: policyView([]) }),
    );
    show(EveModelPolicyPanel);

    const list = await screen.findByRole("list", {
      name: "Allowances in force",
    });

    expect(list.textContent).toContain("0.001 USD");
    expect(list.textContent).not.toContain("0.00 USD");
  });

  it("lists only the active policy's allowances, and still settles an earlier allowance a read shows under another policy", async () => {
    const earlier = seedAllowance(3_600_000);
    grantRoute(
      path,
      () =>
        policyView([{ ...storedOverride, id: earlier, policyId: "policy-0" }]),
      () => ({ body: policyView([]) }),
    );
    show(EveModelPolicyPanel);

    await expect(
      screen.findByText("No emergency allowance is in force."),
    ).resolves.toBeTruthy();
    await waitFor(() => expect(screen.queryByText(NOT_CONFIRMED)).toBeNull());
  });
});

const governanceView = (forceApproval: boolean, stateVersion: number) => ({
  system: {
    source: "persisted",
    releaseEnabled: true,
    emergencyOff: false,
    killSwitchState: {
      ...createClearedEveKillSwitchState(),
      force_approval: forceApproval,
    },
    policyStatus: "ready",
    stateVersion,
    updatedAt: AT,
  },
  recentRuns: [],
  auditHistory: [],
  requestId: "request-1",
});

const NOT_CONFIRMED_STATE = "Not confirmed";
const FORCE_APPROVAL = /: Force approval$/;

const READ_FAILED_TOO =
  "What is stored couldn’t be read either, so the change is still not confirmed.";

describe("a kill switch whose answer cannot be read is never offered again until what is stored has been read (rule A)", () => {
  const path = "/api/admin/eve/governance";

  it("keeps the switch unavailable after a cut-off answer, reads again at once, then shows the stored state and offers the switch", async () => {
    const reread = held();

    const calls = serving(path, {
      GET: [{ body: governanceView(false, 1) }, reread.reply],
      PATCH: [{ raw: '{"system":' }],
    });

    show(EveGovernancePage);
    fireEvent.click(
      await screen.findByRole("button", { name: "Engage: Force approval" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Confirm engage" }),
    );

    await waitFor(() =>
      expect(calls.filter((method) => method === "GET")).toHaveLength(2),
    );
    await expect(screen.findByText(NOT_CONFIRMED_STATE)).resolves.toBeTruthy();
    expect(screen.queryByRole("button", { name: FORCE_APPROVAL })).toBeNull();
    await expect(
      screen.findAllByText(UNKNOWN_CHANGE, { exact: false }),
    ).resolves.not.toHaveLength(0);
    expect(screen.queryAllByText(/update failed/i)).toHaveLength(0);

    reread.answer(governanceView(true, 2));

    const clear = await screen.findByRole("button", {
      name: "Clear: Force approval",
    });

    await waitFor(() => expect(unavailable(clear)).toBe(false));
    expect(screen.queryByText(NOT_CONFIRMED_STATE)).toBeNull();
  });

  it.each([
    ["another switch", { switchKey: "github_actions", enabled: true }],
    ["the other direction", { switchKey: "force_approval", enabled: false }],
  ])(
    "reads an answer whose receipt names %s as an answer it cannot read, and reads again at once",
    async (_case, named) => {
      const reread = held();
      const answer = governanceView(true, 2);

      const calls = serving(path, {
        GET: [{ body: governanceView(false, 1) }, reread.reply],
        PATCH: [
          {
            body: {
              ...answer,
              mutation: {
                auditId: "audit-1",
                changed: true,
                killSwitchState: answer.system.killSwitchState,
                stateVersion: 2,
                updatedAt: AT,
                ...named,
              },
            },
          },
        ],
      });

      show(EveGovernancePage);
      fireEvent.click(
        await screen.findByRole("button", { name: "Engage: Force approval" }),
      );
      fireEvent.click(
        await screen.findByRole("button", { name: "Confirm engage" }),
      );

      await waitFor(() =>
        expect(calls.filter((method) => method === "GET")).toHaveLength(2),
      );
      await expect(
        screen.findByText(NOT_CONFIRMED_STATE),
      ).resolves.toBeTruthy();
    },
  );

  it("never shows the switch's old state while its answer is unknown, and a screen mounted again keeps it unconfirmed and reads again at once", async () => {
    const reread = held();

    const calls = serving(path, {
      GET: [{ body: governanceView(false, 1) }, reread.reply],
      PATCH: [{ raw: '{"system":' }],
    });

    const first = show(EveGovernancePage);
    fireEvent.click(
      await screen.findByRole("button", { name: "Engage: Force approval" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Confirm engage" }),
    );
    await expect(screen.findByText(NOT_CONFIRMED_STATE)).resolves.toBeTruthy();
    first.unmount();

    show(EveGovernancePage);

    await expect(screen.findByText(NOT_CONFIRMED_STATE)).resolves.toBeTruthy();
    expect(screen.queryByRole("button", { name: FORCE_APPROVAL })).toBeNull();
    await waitFor(() =>
      expect(calls.filter((method) => method === "GET")).toHaveLength(3),
    );

    reread.answer(governanceView(true, 2));

    const clear = await screen.findByRole("button", {
      name: "Clear: Force approval",
    });

    await waitFor(() => expect(unavailable(clear)).toBe(false));
  });

  it("reloads the kill switches without sending another switch change", async () => {
    const calls = serving(path, {
      GET: [
        { body: governanceView(false, 1) },
        { status: 503, body: { error: "Governance unavailable." } },
        { body: governanceView(true, 2) },
      ],
      PATCH: [{ raw: '{"system":' }],
    });

    show(EveGovernancePage);
    fireEvent.click(
      await screen.findByRole("button", { name: "Engage: Force approval" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Confirm engage" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Reload kill switches" }),
    );

    await screen.findByRole("button", { name: "Clear: Force approval" });
    expect(calls).toEqual(["GET", "PATCH", "GET", "GET"]);
  });

  it("says only what is known when the governance read fails, never that Eve stays switched off", async () => {
    serving(path, {
      GET: [{ status: 503, body: { error: "Governance is unavailable." } }],
    });
    show(EveGovernancePage);

    await expect(
      screen.findAllByText(
        "This page can’t show whether Eve is switched on until they load.",
        { exact: false },
      ),
    ).resolves.not.toHaveLength(0);
    expect(
      screen.queryAllByText(/stays switched off/i, { exact: false }),
    ).toHaveLength(0);
  });
});

const launchView = {
  canActivate: false,
  canReview: false,
  manifests: [],
  governance: governanceView(false, 1).system,
  requestId: "request-1",
};

const channel = (enabled: boolean) => ({
  tenantId: "tenant-1",
  channel: "email",
  enabled,
  paused: false,
  minimumSeverity: "high",
  richDetailEnabled: false,
  destinationKey: "admins",
  dedupeWindowSeconds: 3600,
  maxAttempts: 3,
  retryBaseSeconds: 60,
  policyVersion: 1,
});

const notificationsView = (enabled: boolean) => ({
  channels: [channel(enabled)],
  recipients: [],
  recentNotifications: [],
  requestId: "request-1",
});

const memoryView = (stored: boolean) => ({
  entries: stored
    ? [
        {
          category: "preference",
          content: "Keep them short.",
          createdAt: AT,
          id: "entry-1",
          isDeleted: false,
          ownerProfileId: "profile-1",
          scopeType: "admin_private",
          source: "manual",
          tenantId: "tenant-1",
          title: "Release notes",
          updatedAt: AT,
          version: 1,
        },
      ]
    : [],
  history: [],
  settings: [],
  requestId: "request-1",
});

const panelWrites: {
  name: string;
  Screen: ComponentType;
  path: string;
  method: string;
  before: unknown;
  after: unknown;
  act: () => Promise<void>;
  button: string;
  afterButton: string;
}[] = [
  {
    name: "launch evidence",
    Screen: EveLaunchReadinessPanel,
    path: "/api/admin/eve/launch-readiness",
    method: "POST",
    before: launchView,
    after: launchView,
    async act() {
      fireEvent.change(
        await screen.findByRole("textbox", {
          name: "Signed-off launch evidence (JSON)",
        }),
        { target: { value: "{}" } },
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Validate and import" }),
      );
    },
    button: "Validate and import",
    afterButton: "Validate and import",
  },
  {
    name: "a notification channel",
    Screen: EveNotificationsPanel,
    path: "/api/admin/eve/notifications",
    method: "PATCH",
    before: notificationsView(true),
    after: notificationsView(false),
    async act() {
      fireEvent.click(
        await screen.findByRole("button", { name: "Disable: Email" }),
      );
    },
    button: "Disable: Email",
    afterButton: "Enable: Email",
  },
  {
    name: "a private memory",
    Screen: EveAdminMemoryPanel,
    path: "/api/admin/eve/admin-memory",
    method: "POST",
    before: memoryView(false),
    after: memoryView(true),
    async act() {
      const title = await screen.findByRole("textbox", { name: "Title" });
      fireEvent.change(title, { target: { value: "Release notes" } });
      fireEvent.change(
        screen.getByRole("textbox", { name: "Advisory context" }),
        { target: { value: "Keep them short." } },
      );
      fireEvent.submit(title);
    },
    button: "Add private memory",
    afterButton: "Add private memory",
  },
];

describe("launch, notifications and memory never offer a write again until what is stored has been read (rule A)", () => {
  describe.each(panelWrites)(
    "$name",
    ({
      Screen,
      path,
      method,
      before,
      after,
      act: submit,
      button,
      afterButton,
    }) => {
      it("keeps the act unavailable after a cut-off answer, reads again at once, then offers it once the read succeeds", async () => {
        const reread = held();

        const calls = serving(path, {
          GET: [{ body: before }, reread.reply],
          [method]: [{ raw: '{"requestId":' }],
        });

        show(Screen);
        await submit();

        await waitFor(() =>
          expect(calls.filter((call) => call === "GET")).toHaveLength(2),
        );
        const heldAct = screen.queryByRole("button", { name: button });
        expect(heldAct === null || unavailable(heldAct)).toBe(true);
        await expect(
          screen.findAllByText(UNKNOWN_CHANGE, { exact: false }),
        ).resolves.not.toHaveLength(0);
        expect(screen.queryAllByText(/was not changed/i)).toHaveLength(0);

        reread.answer(after);

        const offered = await screen.findByRole("button", {
          name: afterButton,
        });

        await waitFor(() => expect(unavailable(offered)).toBe(false));
      });
    },
  );
});

describe("an unconfirmed launch write holds what it wrote, not Emergency off (item 24)", () => {
  it("offers Emergency off after an unconfirmed evidence import while no write is pending, and sends the stop", async () => {
    const reread = held();

    const calls = serving("/api/admin/eve/launch-readiness", {
      GET: [{ body: launchView }, reread.reply],
      POST: [{ raw: '{"requestId":' }, { body: launchView }],
    });

    show(EveLaunchReadinessPanel);
    fireEvent.change(
      await screen.findByRole("textbox", {
        name: "Signed-off launch evidence (JSON)",
      }),
      { target: { value: "{}" } },
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Validate and import" }),
    );
    await waitFor(() =>
      expect(calls.filter((call) => call === "GET")).toHaveLength(2),
    );
    await expect(
      screen.findAllByText(UNKNOWN_CHANGE, { exact: false }),
    ).resolves.not.toHaveLength(0);
    fireEvent.change(
      screen.getByRole("textbox", { name: "Reason for this change" }),
      { target: { value: "Stop Eve now" } },
    );

    const stop = screen.getByRole("button", { name: "Emergency off" });
    await waitFor(() => expect(unavailable(stop)).toBe(false));
    expect(
      unavailable(screen.getByRole("button", { name: "Validate and import" })),
    ).toBe(true);
    fireEvent.click(stop);

    await waitFor(() =>
      expect(calls.filter((call) => call === "POST")).toHaveLength(2),
    );

    const sentBodies = vi
      .mocked(fetch)
      .mock.calls.filter(([, init]) => init?.method === "POST")
      .map(([, init]) => postedBody(init));

    expect(sentBodies[1]).toMatchObject({
      kind: "safety_control",
      mode: "emergency_off",
      reason: "Stop Eve now",
    });
  });
});

const RETENTION = "/api/admin/eve/retention";
const CLEAR = "Clear hold: Incident · Artifact";

const retentionView = (holdStatus: "active" | "cleared") => ({
  categories: [],
  artifacts: [],
  holds: [
    {
      id: "hold-1",
      holdType: "incident",
      scopeType: "artifact",
      targetId: "artifact-1",
      reason: "Review",
      status: holdStatus,
      createdAt: AT,
    },
  ],
  lifecycle: [],
  requestId: "request-1",
});

function throwingOn(method: string) {
  const fetchMock = vi.mocked(fetch);
  const answer = fetchMock.getMockImplementation();
  assert.isDefined(answer);
  fetchMock.mockImplementation(async (input, init) => {
    if ((init?.method ?? "GET") === method) {
      throw new TypeError("Failed to fetch");
    }

    return await answer(input, init);
  });
}

describe("a retention write whose outcome is unknown is never offered again until what is stored has been read (rule A, item 8)", () => {
  const unknownAnswers: [string, Reply | "throws"][] = [
    ["an answer cut off", { raw: '{"result":' }],
    [
      "a 2xx that is not the clear's receipt",
      { body: { result: {}, requestId: "request-2" } },
    ],
    ["a server failure", { status: 500, body: { error: "Internal error" } }],
    ["a request that threw after it was sent", "throws"],
  ];

  it.each(unknownAnswers)(
    "after %s, says the change may have been made, reads again at once, and keeps the acts unavailable until that read succeeds",
    async (_, answer) => {
      const reread = held();

      const reads = [{ body: retentionView("active") }, reread.reply];

      const calls = serving(
        RETENTION,
        answer === "throws" ? { GET: reads } : { GET: reads, POST: [answer] },
      );

      if (answer === "throws") {
        throwingOn("POST");
      }

      show(EveRetentionPanel);
      fireEvent.click(await screen.findByRole("button", { name: CLEAR }));

      await waitFor(() =>
        expect(calls.filter((call) => call === "GET")).toHaveLength(2),
      );
      expect(unavailable(screen.getByRole("button", { name: CLEAR }))).toBe(
        true,
      );
      expect(
        unavailable(screen.getByRole("button", { name: "Run expiry" })),
      ).toBe(true);
      await expect(screen.findByText(UNKNOWN_CHANGE)).resolves.toBeTruthy();
      expect(
        screen.queryAllByText(/Failed to fetch|Internal error/),
      ).toHaveLength(0);

      reread.answer(retentionView("cleared"));

      await waitFor(() =>
        expect(screen.queryByRole("button", { name: CLEAR })).toBeNull(),
      );
      await waitFor(() =>
        expect(
          unavailable(screen.getByRole("button", { name: "Run expiry" })),
        ).toBe(false),
      );
    },
  );

  it("leaves the acts available after a definite refusal the route sent, in its words or, when they are blank, the panel's own", async () => {
    const calls = serving(RETENTION, {
      GET: [{ body: retentionView("active") }],
      POST: [{ status: 409, body: { error: "   " } }],
    });

    show(EveRetentionPanel);
    fireEvent.click(await screen.findByRole("button", { name: CLEAR }));

    await expect(
      screen.findByText("Could not apply the retention action."),
    ).resolves.toBeTruthy();
    expect(unavailable(screen.getByRole("button", { name: CLEAR }))).toBe(
      false,
    );
    expect(calls.filter((call) => call === "GET")).toHaveLength(1);
  });
});

const RUN = "Run expiry";
const UNFINISHED = "Retention run did not finish";

const expiryRun = (failedSteps: string[]) => ({
  claimedArtifacts: 2,
  expiredArtifacts: 2,
  records: { auditRecords: 0, runSummaries: 0 },
  notificationRecords: null,
  launchManifests: 0,
  failedSteps,
});

const incompleteRun = (failedSteps: string[]) => ({
  error: "The retention run did not finish every step: notification records.",
  result: expiryRun(failedSteps),
  requestId: "request-2",
});

describe("a retention run that ended with failed steps is said as that, with what failed, and is not offered again until what is stored has been read (rule A)", () => {
  it("says the run did not finish and names the failed step, never as applied, refused or unread, reads again at once and keeps the acts unavailable until that read succeeds", async () => {
    const reread = held();

    const calls = serving(RETENTION, {
      GET: [{ body: retentionView("active") }, reread.reply],
      POST: [{ status: 500, body: incompleteRun(["notification_records"]) }],
    });

    show(EveRetentionPanel);
    fireEvent.click(await screen.findByRole("button", { name: RUN }));

    await expect(screen.findByText(UNFINISHED)).resolves.toBeTruthy();
    expect(
      screen.getByText(
        /^The retention run did not finish every step: notification records\./,
      ),
    ).toBeTruthy();
    expect(screen.queryByText(UNKNOWN_CHANGE)).toBeNull();
    expect(screen.queryByText("Retention action not applied")).toBeNull();
    expect(screen.queryByText("Retention action not confirmed")).toBeNull();
    await waitFor(() =>
      expect(calls.filter((call) => call === "GET")).toHaveLength(2),
    );
    expect(unavailable(screen.getByRole("button", { name: RUN }))).toBe(true);
    expect(unavailable(screen.getByRole("button", { name: CLEAR }))).toBe(true);

    reread.answer(retentionView("active"));

    await waitFor(() =>
      expect(unavailable(screen.getByRole("button", { name: RUN }))).toBe(
        false,
      ),
    );
    expect(screen.getByText(UNFINISHED)).toBeTruthy();
  });

  it.each([
    ["artifacts", "replay artifacts"],
    ["records", "audit events and run summaries"],
    ["unowned_records", "records of no organization"],
    ["notification_records", "notification records"],
    ["launch_manifests", "launch manifests"],
  ])(
    "says a run whose %s step failed did not finish, in that step's words",
    async (step, words) => {
      serving(RETENTION, {
        GET: [{ body: retentionView("active") }],
        POST: [{ status: 500, body: incompleteRun([step]) }],
      });
      show(EveRetentionPanel);
      fireEvent.click(await screen.findByRole("button", { name: RUN }));

      await expect(screen.findByText(UNFINISHED)).resolves.toBeTruthy();
      expect(
        screen.getByText(
          `The retention run did not finish every step: ${words}.`,
          { exact: false },
        ),
      ).toBeTruthy();
      expect(screen.queryByText(UNKNOWN_CHANGE)).toBeNull();
    },
  );

  it("reads a run that names a step the panel does not know as an answer it cannot read", async () => {
    serving(RETENTION, {
      GET: [{ body: retentionView("active") }],
      POST: [{ status: 500, body: incompleteRun(["mail_archive"]) }],
    });
    show(EveRetentionPanel);
    fireEvent.click(await screen.findByRole("button", { name: RUN }));

    await expect(screen.findByText(UNKNOWN_CHANGE)).resolves.toBeTruthy();
    expect(screen.queryByText(UNFINISHED)).toBeNull();
  });

  it("never reads a 2xx whose run names a failed step as a finished run", async () => {
    serving(RETENTION, {
      GET: [{ body: retentionView("active") }],
      POST: [
        {
          body: {
            result: expiryRun(["notification_records"]),
            requestId: "request-2",
          },
        },
      ],
    });
    show(EveRetentionPanel);
    fireEvent.click(await screen.findByRole("button", { name: RUN }));

    await expect(screen.findByText(UNKNOWN_CHANGE)).resolves.toBeTruthy();
  });

  it("reads a run with no failed step as finished, says nothing went wrong and reads again", async () => {
    const calls = serving(RETENTION, {
      GET: [{ body: retentionView("active") }],
      POST: [{ body: { result: expiryRun([]), requestId: "request-2" } }],
    });

    show(EveRetentionPanel);
    fireEvent.click(await screen.findByRole("button", { name: RUN }));

    await waitFor(() =>
      expect(calls.filter((call) => call === "GET")).toHaveLength(2),
    );
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(UNFINISHED)).toBeNull();
    expect(screen.queryByText(UNKNOWN_CHANGE)).toBeNull();
    await waitFor(() =>
      expect(unavailable(screen.getByRole("button", { name: RUN }))).toBe(
        false,
      ),
    );
  });
});

describe("a read whose request threw shows the panel's words, never the exception's (item 6)", () => {
  it.each([
    [
      "engineering monitors",
      EveEngineeringMonitorsPanel,
      "/api/admin/eve/engineering-monitors",
      "Engineering monitors couldn’t be read. Reload the page to try again.",
    ],
    [
      "retention",
      EveRetentionPanel,
      RETENTION,
      "Eve retention couldn’t be read. Reload the page to try again.",
    ],
  ] as const)("%s", async (_, Screen, path, sentence) => {
    serving(path, {});
    throwingOn("GET");
    show(Screen);

    await expect(screen.findByText(sentence)).resolves.toBeTruthy();
    expect(screen.queryAllByText("Failed to fetch")).toHaveLength(0);
  });
});

describe("while a write's outcome is unknown the screen never shows the old state as current, and a read that fails keeps saying so with a way to read again (rule A, notes 5 and 18)", () => {
  it("launch shows its evidence and release as not confirmed until a read succeeds", async () => {
    const calls = serving("/api/admin/eve/launch-readiness", {
      GET: [
        { body: launchView },
        { status: 503, body: { error: "Launch readiness is unavailable." } },
        { body: launchView },
      ],
      POST: [{ raw: '{"requestId":' }],
    });

    show(EveLaunchReadinessPanel);
    fireEvent.change(
      await screen.findByRole("textbox", {
        name: "Signed-off launch evidence (JSON)",
      }),
      { target: { value: "{}" } },
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Validate and import" }),
    );

    await expect(screen.findByText(READ_FAILED_TOO)).resolves.toBeTruthy();
    expect(
      screen.getAllByText(UNKNOWN_CHANGE, { exact: false }),
    ).not.toHaveLength(0);
    expect(screen.getByText(NOT_CONFIRMED_STATE)).toBeTruthy();
    expect(screen.queryByText("None")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Disable release (no emergency)" }),
    ).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: "Reload launch readiness" }),
    );

    await waitFor(() =>
      expect(
        unavailable(
          screen.getByRole("button", { name: "Validate and import" }),
        ),
      ).toBe(false),
    );
    expect(screen.getByText("None")).toBeTruthy();
    expect(screen.queryByText(READ_FAILED_TOO)).toBeNull();
    expect(calls.filter((call) => call === "GET")).toHaveLength(3);
  });

  it("a notification channel shows as not confirmed, never as its old state, until a read succeeds", async () => {
    serving("/api/admin/eve/notifications", {
      GET: [
        { body: notificationsView(true) },
        { status: 503, body: { error: "Notifications are unavailable." } },
        { body: notificationsView(false) },
      ],
      PATCH: [{ raw: '{"requestId":' }],
    });
    show(EveNotificationsPanel);
    fireEvent.click(
      await screen.findByRole("button", { name: "Disable: Email" }),
    );

    await expect(screen.findByText(READ_FAILED_TOO)).resolves.toBeTruthy();
    expect(
      screen.getAllByText(UNKNOWN_CHANGE, { exact: false }),
    ).not.toHaveLength(0);
    expect(screen.getByText(NOT_CONFIRMED_STATE)).toBeTruthy();
    expect(screen.queryByText("Enabled")).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: "Reload notification settings" }),
    );

    await expect(screen.findByText("Disabled")).resolves.toBeTruthy();
    await waitFor(() =>
      expect(
        unavailable(screen.getByRole("button", { name: "Enable: Email" })),
      ).toBe(false),
    );
  });

  it("keeps an unconfirmed retention change visible until staff reload the retention status", async () => {
    serving(RETENTION, {
      GET: [
        { body: retentionView("active") },
        { status: 503, body: { error: "Retention is unavailable." } },
        { body: retentionView("cleared") },
      ],
      POST: [{ raw: '{"result":' }],
    });
    show(EveRetentionPanel);
    fireEvent.click(await screen.findByRole("button", { name: CLEAR }));

    await expect(screen.findByText(READ_FAILED_TOO)).resolves.toBeTruthy();
    expect(screen.getByText(UNKNOWN_CHANGE)).toBeTruthy();
    expect(unavailable(screen.getByRole("button", { name: RUN }))).toBe(true);

    fireEvent.click(
      screen.getByRole("button", { name: "Reload retention status" }),
    );

    await waitFor(() =>
      expect(unavailable(screen.getByRole("button", { name: RUN }))).toBe(
        false,
      ),
    );
    expect(screen.queryByText(UNKNOWN_CHANGE)).toBeNull();
  });
});

const MEMORY = "/api/admin/eve/admin-memory";
const BUDGET = "/api/admin/eve/approval-budget";
const MODEL = "/api/admin/eve/model-policy";

const storedMemory = {
  ...memoryView(true),
  settings: [{ autoSaveEnabled: false, category: "preference", updatedAt: AT }],
};

const [memoryEntry] = storedMemory.entries;

assert.isDefined(memoryEntry);

const memoryAnswering = (mutation: unknown) => ({ ...storedMemory, mutation });

const pendingApproval = {
  actionId: "engineering.review_artifact.write",
  approvalLevel: "zone",
  createdAt: AT,
  expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  id: "approval-1",
  status: "pending",
  targetKey: "review:tracer",
  trustZone: "engineering",
};

const approvalsView = { ...budgetView(0), approvals: [pendingApproval] };

const tracerRun = {
  actionId: "engineering.review_artifact.write",
  decision: "allow",
  reason: "allowed",
  trustZone: "engineering",
  writeClass: "non_business",
};

const draftRecord = {
  ...policyRecord,
  id: "policy-2",
  evalStatus: "not_evaluated",
  status: "draft",
  version: 2,
};

const policiesView = {
  ...policyView([]),
  policies: [policyRecord, draftRecord],
};

async function addStoredMemory() {
  const title = await screen.findByRole("textbox", { name: "Title" });
  fireEvent.change(title, { target: { value: "Release notes" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Advisory context" }), {
    target: { value: "Keep them short." },
  });
  fireEvent.submit(title);
}

const otherReceipts: {
  name: string;
  Screen: ComponentType;
  path: string;
  method: string;
  view: unknown;
  answer: { status: number; body: unknown };
  act: () => Promise<void>;
  claims: string[];
}[] = [
  {
    name: "a memory added, answered with the list and no receipt",
    Screen: EveAdminMemoryPanel,
    path: MEMORY,
    method: "POST",
    view: memoryView(false),
    answer: { status: 201, body: storedMemory },
    act: addStoredMemory,
    claims: ["Private memory change saved."],
  },
  {
    name: "a memory added, answered at 2xx with the exclusions that refuse it",
    Screen: EveAdminMemoryPanel,
    path: MEMORY,
    method: "POST",
    view: memoryView(false),
    answer: {
      status: 200,
      body: {
        ...memoryView(false),
        mutation: { stored: false, exclusions: ["secret"] },
      },
    },
    act: addStoredMemory,
    claims: ["Private memory change saved."],
  },
  {
    name: "a memory added, answered with a delete's receipt",
    Screen: EveAdminMemoryPanel,
    path: MEMORY,
    method: "POST",
    view: memoryView(false),
    answer: { status: 200, body: memoryAnswering({ deleted: true }) },
    act: addStoredMemory,
    claims: ["Private memory change saved."],
  },
  {
    name: "a memory edited, answered with another entry's receipt",
    Screen: EveAdminMemoryPanel,
    path: MEMORY,
    method: "PATCH",
    view: storedMemory,
    answer: {
      status: 200,
      body: memoryAnswering({
        stored: true,
        entry: { ...memoryEntry, id: "entry-2", version: 2 },
      }),
    },
    async act() {
      fireEvent.click(
        await screen.findByRole("button", { name: "Edit: Release notes" }),
      );
      fireEvent.click(
        await screen.findByRole("button", { name: "Save new version" }),
      );
    },
    claims: ["Private memory change saved."],
  },
  {
    name: "a memory deleted, answered with an add's receipt",
    Screen: EveAdminMemoryPanel,
    path: MEMORY,
    method: "DELETE",
    view: storedMemory,
    answer: {
      status: 200,
      body: memoryAnswering({ stored: true, entry: memoryEntry }),
    },
    async act() {
      fireEvent.click(
        await screen.findByRole("button", { name: "Delete: Release notes" }),
      );
      fireEvent.click(
        await screen.findByRole("button", { name: "Confirm delete" }),
      );
    },
    claims: ["Private memory change saved."],
  },
  {
    name: "automatic save switched, answered with a delete's receipt",
    Screen: EveAdminMemoryPanel,
    path: MEMORY,
    method: "PATCH",
    view: storedMemory,
    answer: { status: 200, body: memoryAnswering({ deleted: true }) },
    async act() {
      fireEvent.click(
        await screen.findByRole("button", {
          name: "Enable automatic save: Preferences",
        }),
      );
    },
    claims: ["Private memory change saved."],
  },
  {
    name: "a tracer run, answered with the policy and no receipt",
    Screen: EveApprovalBudgetPanel,
    path: BUDGET,
    method: "POST",
    view: budgetView(0),
    answer: { status: 200, body: budgetView(0) },
    async act() {
      fireEvent.click(
        await screen.findByRole("button", {
          name: "Consult and execute tracer",
        }),
      );
    },
    claims: ["Policy decision recorded"],
  },
  {
    name: "a tracer run, answered with an approval request's receipt",
    Screen: EveApprovalBudgetPanel,
    path: BUDGET,
    method: "POST",
    view: budgetView(0),
    answer: {
      status: 200,
      body: {
        ...budgetView(0),
        mutation: {
          action: "request_approval",
          result: { approvalId: "approval-2" },
        },
      },
    },
    async act() {
      fireEvent.click(
        await screen.findByRole("button", {
          name: "Consult and execute tracer",
        }),
      );
    },
    claims: ["Policy decision recorded"],
  },
  {
    name: "an approval asked for, answered with the policy and no receipt",
    Screen: EveApprovalBudgetPanel,
    path: BUDGET,
    method: "POST",
    view: budgetView(0),
    answer: { status: 200, body: budgetView(0) },
    async act() {
      fireEvent.click(
        await screen.findByRole("button", {
          name: "Request required approval",
        }),
      );
    },
    claims: ["Policy decision recorded"],
  },
  {
    name: "an approval decided, answered with a tracer run's receipt",
    Screen: EveApprovalBudgetPanel,
    path: BUDGET,
    method: "POST",
    view: approvalsView,
    answer: {
      status: 200,
      body: {
        ...approvalsView,
        mutation: { action: "execute", result: tracerRun },
      },
    },
    async act() {
      fireEvent.click(
        await screen.findByRole("button", { name: /^Approve: / }),
      );
    },
    claims: ["Policy decision recorded"],
  },
  {
    name: "a policy drafted, answered with the policy and no receipt",
    Screen: EveModelPolicyPanel,
    path: MODEL,
    method: "POST",
    view: policyView([]),
    answer: { status: 201, body: policyView([]) },
    async act() {
      fireEvent.click(
        await screen.findByRole("button", { name: "Edit policy JSON" }),
      );
      fireEvent.click(
        await screen.findByRole("button", { name: "Create immutable draft" }),
      );
    },
    claims: [],
  },
  {
    name: "a policy evaluated, answered with an activation's receipt",
    Screen: EveModelPolicyPanel,
    path: MODEL,
    method: "PATCH",
    view: policiesView,
    answer: {
      status: 200,
      body: { ...policiesView, mutation: { action: "activate" } },
    },
    async act() {
      fireEvent.click(
        await screen.findByRole("button", {
          name: "Run policy eval: Policy v2",
        }),
      );
    },
    claims: [],
  },
];

describe("a write counts as made only on its own method's receipt, never on another write's or on the list alone (notes 2 and 10)", () => {
  it.each(otherReceipts)(
    "$name: says the change may have been made and reads again at once",
    async ({ Screen, path, method, view, answer, act: submit, claims }) => {
      const calls = serving(path, {
        GET: [{ body: view }, held().reply],
        [method]: [answer],
      });

      show(Screen);
      await submit();

      await waitFor(() =>
        expect(calls.filter((call) => call === "GET")).toHaveLength(2),
      );
      await expect(
        screen.findAllByText(UNKNOWN_CHANGE, { exact: false }),
      ).resolves.not.toHaveLength(0);

      for (const claim of claims) {
        expect(screen.queryAllByText(claim, { exact: false })).toHaveLength(0);
      }
    },
  );

  it("keeps the memory being added when the answer is not the add's receipt", async () => {
    serving(MEMORY, {
      GET: [{ body: memoryView(false) }, held().reply],
      POST: [{ status: 201, body: storedMemory }],
    });
    show(EveAdminMemoryPanel);
    await addStoredMemory();

    await expect(
      screen.findAllByText(UNKNOWN_CHANGE, { exact: false }),
    ).resolves.not.toHaveLength(0);
    const title = screen.getByRole("textbox", { name: "Title" });
    assert.instanceOf(title, HTMLInputElement);
    expect(title.value).toBe("Release notes");
  });

  it("Eve memory keeps saying its write is unconfirmed when the read fails and offers Reload Eve memory", async () => {
    const calls = serving(MEMORY, {
      GET: [
        { body: memoryView(false) },
        { status: 503, body: { error: "Memory is unavailable." } },
        { body: storedMemory },
      ],
      POST: [{ raw: '{"entries":' }],
    });

    show(EveAdminMemoryPanel);
    await addStoredMemory();

    await expect(screen.findByText(READ_FAILED_TOO)).resolves.toBeTruthy();
    expect(
      screen.getAllByText(UNKNOWN_CHANGE, { exact: false }),
    ).not.toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Reload Eve memory" }));

    await waitFor(() => expect(screen.queryByText(READ_FAILED_TOO)).toBeNull());
    expect(calls.filter((call) => call === "GET")).toHaveLength(3);
  });

  describe("after an unknown memory edit, the open editor compares its version with the read's (item 27)", () => {
    const typed = "Release notes, short";

    async function editAndSave() {
      fireEvent.click(
        await screen.findByRole("button", { name: "Edit: Release notes" }),
      );

      const title = document.querySelector("#memory-title-entry-1");
      assert.instanceOf(title, HTMLInputElement);

      fireEvent.change(title, { target: { value: typed } });
      fireEvent.click(screen.getByRole("button", { name: "Save new version" }));
    }

    function patchBodies() {
      return vi
        .mocked(fetch)
        .mock.calls.filter(([, init]) => init?.method === "PATCH")
        .map(([, init]) => postedBody(init));
    }

    async function saveAgain() {
      const save = screen.getByRole("button", { name: "Save new version" });
      await waitFor(() => expect(unavailable(save)).toBe(false));
      fireEvent.click(save);
      await waitFor(() => expect(patchBodies()).toHaveLength(2));
    }

    it("closes the editor on the row the read stored when the entry moved, and Edit opens it at the read's version", async () => {
      const calls = serving(MEMORY, {
        GET: [
          { body: storedMemory },
          {
            body: {
              ...storedMemory,
              entries: [{ ...memoryEntry, title: typed, version: 2 }],
            },
          },
        ],
        PATCH: [{ raw: '{"entries":' }],
      });

      show(EveAdminMemoryPanel);
      await editAndSave();
      await waitFor(() =>
        expect(calls.filter((call) => call === "GET")).toHaveLength(2),
      );

      await waitFor(() =>
        expect(document.querySelector("#memory-title-entry-1")).toBeNull(),
      );
      const edit = screen.getByRole("button", { name: `Edit: ${typed}` });
      expect(screen.getByText(/^Version 2 ·/)).toBeTruthy();
      expect(document.activeElement).toBe(edit);

      fireEvent.click(edit);
      await saveAgain();
      expect(patchBodies()[1]).toMatchObject({
        action: "edit",
        entryId: "entry-1",
        expectedVersion: 2,
        title: typed,
      });
    });

    it("keeps what the person typed and the version it was opened at when the read shows the entry unmoved", async () => {
      const calls = serving(MEMORY, {
        GET: [{ body: storedMemory }],
        PATCH: [{ raw: '{"entries":' }],
      });

      show(EveAdminMemoryPanel);
      await editAndSave();
      await waitFor(() =>
        expect(calls.filter((call) => call === "GET")).toHaveLength(2),
      );
      await saveAgain();

      const title = document.querySelector("#memory-title-entry-1");
      assert.instanceOf(title, HTMLInputElement);
      expect(title.value).toBe(typed);
      expect(patchBodies()[1]).toMatchObject({
        entryId: "entry-1",
        expectedVersion: 1,
        title: typed,
      });
    });
  });

  it("shows each model allowance in force with its scope, amounts, expiry and reason (note 2)", async () => {
    serving(MODEL, { GET: [{ body: policyView([storedOverride]) }] });
    show(EveModelPolicyPanel);

    const allowances = await screen.findByRole("list", {
      name: "Allowances in force",
    });

    expect(within(allowances).getByText("role agent")).toBeTruthy();
    expect(
      within(allowances).getByText(/1\.00 USD and 10 requests until /),
    ).toBeTruthy();
    expect(
      within(allowances).getByText("Bounded review allowance"),
    ).toBeTruthy();
  });

  it("says no allowance is in force when the policy holds none (note 2)", async () => {
    serving(MODEL, { GET: [{ body: policyView([]) }] });
    show(EveModelPolicyPanel);

    await expect(
      screen.findByText("No emergency allowance is in force."),
    ).resolves.toBeTruthy();
  });
});
