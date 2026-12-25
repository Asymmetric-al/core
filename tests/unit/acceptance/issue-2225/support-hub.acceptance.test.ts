/**
 * #2225 acceptance, C3: tests/e2e/support-hub.smoke.spec.ts (spec r2 §4
 * criteria 1-4, 9). Q1 ruling: the unknown-id case is titled for the
 * load-failure state CI exercises, not a real not-found.
 */
import { describe, expect, it, vi } from "vitest";

import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import { HUB, asserted, loadSpec, read, runOne } from "./harness";
import { SUPPORT_CONVERSATIONS_FIXTURE } from "../../../../packages/api/src/admin/support-hub/adapter/fixtures";
import { DEMO_TENANT_ID } from "../../../../packages/auth/constants";
import * as fixtureContract from "../../../e2e/helpers/fixture-contract";

function isNavigation(
  value: unknown,
): value is (url: string) => void | Promise<void> {
  return typeof value === "function";
}

const UNKNOWN = /unknown|non-?existent/i;

const HUB_OPTIONS = {
  modules: {
    "../../packages/api/src/admin/support-hub/adapter/fixtures": {
      SUPPORT_CONVERSATIONS_FIXTURE,
    },
    "../../packages/auth/constants": { DEMO_TENANT_ID },
    "./helpers/fixture-contract": fixtureContract,
  },
};

const runHub = (
  test: RegExp | number,
  options: Omit<NonNullable<Parameters<typeof runOne>[2]>, "modules"> = {},
) => runOne(HUB, test, { ...options, ...HUB_OPTIONS });

describe("#2225 C3 Support Hub smoke", () => {
  it("criterion 1: no assertion accepts the John Anderson success state", () => {
    expect(read(HUB)).not.toMatch(/John Anderson|john\\?\.anderson/i);
  });

  it("criterion 1: only the unknown-id test asserts not-found, honestly titled", async () => {
    const spec = loadSpec(HUB, HUB_OPTIONS);
    const hits: string[] = [];

    for (const t of spec.tests) {
      const { steps } = await spec.run(t);

      if (!asserted(steps, /not found/i).length) {
        continue;
      }

      hits.push(t.title);

      const urls = steps
        .filter((s) => s.kind === "goto")
        .map((s) => new URL(s.path));

      const ids = urls.map((u) => u.searchParams.get("id"));
      expect(
        ids.some(
          (id) => id !== null && id !== "" && id !== "conv-failed-receipt",
        ),
        t.title,
      ).toBe(true);
      expect(asserted(steps, /#__next_error__/, /toHaveCount/)).not.toEqual([]);
    }

    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatch(UNKNOWN);
    expect(hits[0], "Q1").toMatch(
      /\b(load|loading|unloadable|fail|failure|failed)\b/i,
    );
  });

  it("criterion 1: the unknown-id test fails when the route crashes", async () => {
    expect((await runHub(UNKNOWN)).outcome).toBe("passed");
    const crashed = await runHub(UNKNOWN, { world: { crashed: true } });
    expect(crashed.outcome).toBe("failed");
  });

  it("criterion 2: the Table switch keeps the same conversation visible", async () => {
    const [conversation] = SUPPORT_CONVERSATIONS_FIXTURE;

    if (!conversation) {
      throw new Error("Support Hub needs a conversation fixture.");
    }

    const spec = loadSpec(HUB, HUB_OPTIONS);
    const cases = spec.tests.filter(({ title }) => /click/i.test(title));
    expect(cases).toHaveLength(1);
    const [layoutTest] = cases;

    if (!layoutTest) {
      throw new Error("Missing Support Hub click case");
    }

    const routeReply = (method: string) => ({
      request: () => ({ method: () => method }),
      fulfill: vi.fn(),
      abort: vi.fn(),
    });

    const readConversation = routeReply("GET");
    const writeConversation = routeReply("POST");

    const r = await spec.run({
      ...layoutTest,
      fn: async (...args) => {
        const [fixtures] = args;

        if (!isRecord(fixtures) || !isRecord(fixtures.page)) {
          throw new Error("Missing Support Hub page fixture");
        }

        const original = fixtures.page;
        const goto = original.goto;

        if (!isNavigation(goto)) {
          throw new Error("Missing Support Hub page navigation");
        }

        type Handler = (
          route: ReturnType<typeof routeReply>,
        ) => Promise<void> | void;

        let conversations: Handler | undefined;

        const page = {
          route(url: string, handler: Handler) {
            if (new URL(url).pathname === "/api/admin/support/conversations") {
              conversations = handler;
            }
          },
          async goto(url: string) {
            if (!conversations) {
              throw new Error(
                "Register the conversation GET before navigation.",
              );
            }

            await conversations(readConversation);
            await conversations(writeConversation);

            await goto.call(original, url);
          },
        };

        Object.setPrototypeOf(page, original);

        await layoutTest.fn({ ...fixtures, page }, ...args.slice(1));
      },
    });

    expect(r.outcome, r.error).toBe("passed");
    expect(layoutTest.title).toMatch(/table/i);
    expect(readConversation.fulfill).toHaveBeenCalledExactlyOnceWith({
      json: { conversations: [{ ...conversation, tenantId: DEMO_TENANT_ID }] },
    });
    expect(readConversation.abort).not.toHaveBeenCalled();
    expect(writeConversation.abort).toHaveBeenCalledExactlyOnceWith(
      "blockedbyclient",
    );
    expect(writeConversation.fulfill).not.toHaveBeenCalled();

    const at = r.steps.findIndex(
      (s) => s.kind === "click" && /\bTable\b/.test(s.path),
    );

    expect(at).toBeGreaterThan(0);
    const [before, after] = [r.steps.slice(0, at), r.steps.slice(at)];
    const gotos = r.steps.filter((s) => s.kind === "goto").map((s) => s.path);
    expect(gotos.filter((u) => u.includes("layout=board"))).toHaveLength(1);
    expect(gotos.filter((u) => u.includes("layout=table"))).toEqual([]);
    const subject = JSON.stringify(conversation.subject);
    expect(
      asserted(before, /Conversation board/, /toBeVisible/).some(({ path }) =>
        path.includes(subject),
      ),
    ).toBe(true);
    expect(asserted(after, /\bTable\b/, /pressed|checked/i)).not.toEqual([]);
    expect(asserted(after, /\bBoard\b/, /pressed|checked/i)).not.toEqual([]);
    const gone = /toHaveCount.*\[0\]|toBeHidden/;
    expect(asserted(after, /Conversation board/, gone)).not.toEqual([]);
    expect(
      asserted(after, /"region".*"Conversations"/, /toBeVisible/).some(
        ({ path }) => path.includes(subject),
      ),
    ).toBe(true);
    const noop = await runHub(/click/i, { world: { noopToggle: true } });
    expect(noop.outcome, "mutation: no-op onValueChange").toBe("failed");
  });

  it("criterion 3: ?status=open is proven by the visible 'Status filter' trigger", async () => {
    const r = await runHub(/status/i);
    expect(r.outcome, r.error).toBe("passed");
    expect(asserted(r.steps, /Status filter/, /Text/)).not.toEqual([]);
    const ignored = await runHub(/status/i, { world: { ignoreStatus: true } });
    expect(ignored.outcome, "mutation: StatusFilter ignores value").toBe(
      "failed",
    );
  });

  it.each([
    ["non-2xx readiness", { demoStatus: 503 }],
    ["no admin role", { roles: {} }],
    ["failed session install", { installOk: false }],
  ])("criterion 4: %s fails under CI, skips locally", async (_n, world) => {
    expect(loadSpec(HUB, HUB_OPTIONS).tests).toHaveLength(6);

    for (let i = 0; i < 6; i++) {
      const ci = await runHub(i, { env: { CI: "1" }, world });
      expect(ci.outcome, `${ci.title} (CI)`).toBe("failed");
      expect(ci.error).toMatch(/^Required E2E setup unavailable: \S/);
      expect((await runHub(i, { world })).outcome, ci.title).toBe("skipped");
    }
  });

  it.each([
    ["/support", /Mission Control/i],
    ["/support/reports/overview", null],
    ["/support/settings/inbox", null],
  ] as const)(
    "criterion 9: under CI=1, a smoke case checks visibility on %s and fails on a simulated crash there",
    async (pathname, chrome) => {
      const env = { CI: "1" };
      const spec = loadSpec(HUB, { ...HUB_OPTIONS, env });
      const candidates: { title: string; problems: string[] }[] = [];

      for (const [index, testCase] of spec.tests.entries()) {
        const healthy = await spec.run(testCase);

        const visits = healthy.steps.some(
          (step) => step.kind === "goto" && step.pathname === pathname,
        );

        if (!visits) {
          continue;
        }

        const visible = healthy.steps.filter(
          (step) => step.pathname === pathname && step.requiresVisible,
        );

        const crashed = await runHub(index, {
          env,
          world: { crashPathname: pathname },
        });

        const crashAssertion = crashed.steps.findLast(
          (step) => step.error === crashed.error,
        );

        const problems = [
          healthy.outcome === "passed"
            ? ""
            : `${healthy.outcome} under CI=1: ${healthy.error}`,
          visible.some((step) => step.namedHeading)
            ? ""
            : "asserts no visible heading by name",
          !chrome || visible.some((step) => chrome.test(step.path))
            ? ""
            : `asserts no visible ${chrome} shell chrome`,
          crashed.outcome === "failed" &&
          crashAssertion?.pathname === pathname &&
          crashAssertion.path.includes("#__next_error__")
            ? ""
            : "does not fail when #__next_error__ renders",
        ].filter(Boolean);

        candidates.push({ title: testCase.title, problems });
      }

      expect(
        candidates.flatMap(({ problems, title }) =>
          problems.length === 0 ? [title] : [],
        ),
        `Support Hub smoke must keep a passing case for ${pathname} under CI=1 that asserts a visible heading by name${chrome ? ` and visible ${chrome} shell chrome` : ""} on that path and fails there when the harness renders #__next_error__. Cases that load it: ${JSON.stringify(candidates)}`,
      ).not.toEqual([]);
    },
  );
});
