import { describe, expect, it } from "vitest";

import { seedFactory } from "./fixtures/factory-fixture";
import { fixtureDocument } from "./fixtures/state-fixture";
import { isNonZero, scrubDeep } from "../src/lib/contracts";
import {
  describeAction,
  scopeDocSchema,
  workItemSchema,
} from "../src/lib/factory";
import {
  EVIDENCE_CATEGORIES,
  HISTORY_KINDS,
  historyEvents,
  queryEvidence,
  queryHistory,
} from "../src/lib/ledger";
import { MIN_SAMPLE, performanceView, statistic } from "../src/lib/performance";
import { ROUND_STEPS, plannedSteps } from "../src/lib/round";
import { union } from "../src/lib/timing";

import type { FixtureDocument } from "./fixtures/state-fixture";
import type { FeedbackDoc, WorkItem } from "../src/lib/factory";
import type { HistoryEvent, LedgerInput } from "../src/lib/ledger";

const BASE = Date.parse("2026-11-10T12:00:00Z");
const TOKEN = "ghp_abcdefghijklmnopqrstuv";

function seeded(
  name: "core/issues/101" | "core/issues/103" | "core/scope",
): FixtureDocument {
  return fixtureDocument.parse(structuredClone(seedFactory(BASE)[name]));
}

function ledger(items: WorkItem[]): LedgerInput {
  return {
    repository: null,
    factory: null,
    scope: null,
    items,
    feedback: new Map<number, FeedbackDoc>(),
    selection: [],
    attention: [],
    analysis: [],
    chats: [],
    proposals: new Map<string, boolean | null>(),
  };
}

function assignmentDetail(reason: string | null) {
  const value = seeded("core/issues/103");
  value.assignment = { ...fixtureDocument.parse(value.assignment), reason };

  return historyEvents(ledger([workItemSchema.parse(value)]))
    .filter((event) => event.kind === "assignment")
    .map((event) => event.detail);
}

function historyEvent(
  id: string,
  issue: number | null,
  kind: HistoryEvent["kind"] = "round",
): HistoryEvent {
  return {
    id,
    at: "2026-11-10T12:00:00Z",
    kind,
    issue,
    title: `Event ${id}`,
    detail: null,
    sources: [],
    actor: null,
    outcome: null,
    run: null,
    link: null,
  };
}

function nativeFaults(retryAfterMs: number | null) {
  const value = seeded("core/issues/103");
  value.nativeFaults = {
    schema: "core-native-faults/v1",
    runId: null,
    runStatus: "failed",
    action: "native-recovery",
    reason: "quota-reset-reported",
    preserveOwnership: true,
    automaticRetry: false,
    faults: [
      {
        nodeId: "build",
        eventId: "event-quota",
        failureKind: null,
        providerClass: null,
        resetAt: null,
        retryAfterMs,
      },
    ],
    wait: null,
  };

  return workItemSchema.parse(value).nativeFaults;
}

describe("deep scrubbing of state and engine values", () => {
  it("scrubs every nested string into a new value and leaves the input untouched", () => {
    const input = {
      title: `token ${TOKEN}`,
      nested: {
        list: ["/home/admin/notes", 3, null, true],
        deep: [{ path: String.raw`C:\Users\admin` }],
      },
      count: 2,
      missing: undefined,
    };

    const output = scrubDeep(input);

    expect(output).toEqual({
      title: "token [redacted]",
      nested: {
        list: ["[private path]", 3, null, true],
        deep: [{ path: "[private path]" }],
      },
      count: 2,
      missing: undefined,
    });
    expect(Object.keys(output)).toEqual([
      "title",
      "nested",
      "count",
      "missing",
    ]);
    expect(output).not.toBe(input);
    expect(output.nested).not.toBe(input.nested);
    expect(input.title).toBe(`token ${TOKEN}`);
    expect(input.nested.list[0]).toBe("/home/admin/notes");
    expect(input.nested.deep[0].path).toBe(String.raw`C:\Users\admin`);
  });

  it("scrubs a top-level string or array and returns other scalars unchanged", () => {
    expect(scrubDeep(`key ${TOKEN}`)).toBe("key [redacted]");
    expect(scrubDeep(["password=hunter2", 1, undefined])).toEqual([
      "[redacted credential]",
      1,
      undefined,
    ]);
    expect(scrubDeep(42)).toBe(42);
    expect(scrubDeep(false)).toBe(false);
    expect(scrubDeep(null)).toBeNull();
  });

  it("refuses a value that is not JSON-compatible instead of copying it", () => {
    const input = { title: `token ${TOKEN}`, read: () => TOKEN };

    expect(() => scrubDeep(input)).toThrow(
      "Only JSON-compatible values can be scrubbed.",
    );
    expect(input.title).toBe(`token ${TOKEN}`);
  });
});

describe("state document schemas", () => {
  it("keeps only well-formed protected grants under well-formed issue keys", () => {
    const value = seeded("core/scope");
    const longest = "g".repeat(200);
    const fifty = Array.from({ length: 50 }, (_, index) => `area-${index}/**`);

    value.allowProtected = {
      "101": true,
      "102": ["supabase/migrations/**", longest],
      "103": fifty,
      "104": [],
      "105": [...fifty, "area-50/**"],
      "106": ["ok/**", 3],
      "107": [`${longest}g`],
      "108": false,
      "109": "supabase/**",
      "12345678": true,
      "123456789": true,
      "0": true,
      "0101": true,
      issue: true,
    };

    expect(scopeDocSchema.parse(value).allowProtected).toEqual({
      "101": true,
      "102": ["supabase/migrations/**", longest],
      "103": fifty,
      "12345678": true,
    });
  });

  it("keeps only positive safe-integer holders of a parked round", () => {
    const value = seeded("core/issues/103");
    value.parked = {
      areas: ["supabase/migrations"],
      holders: {
        one: 1,
        largest: Number.MAX_SAFE_INTEGER,
        zero: 0,
        negative: -1,
        fraction: 1.5,
        text: "3",
        unsafe: Number.MAX_SAFE_INTEGER + 1,
        missing: null,
      },
      at: null,
    };

    expect(workItemSchema.parse(value).parked).toEqual({
      areas: ["supabase/migrations"],
      holders: { one: 1, largest: Number.MAX_SAFE_INTEGER },
      at: null,
    });
  });

  it("forwards only whether a request re-bound the owner profile", () => {
    const value = seeded("core/issues/103");

    const request = {
      action: "retry",
      by: "conrad",
      at: "2026-11-10T12:00:00Z",
      policy: null,
    };

    value.requests = [
      { ...request, id: "object", profile: { from: "a", to: "b" } },
      { ...request, id: "empty-object", profile: {} },
      { ...request, id: "array", profile: [] },
      { ...request, id: "null", profile: null },
      { ...request, id: "missing" },
      { ...request, id: "text", profile: "digest" },
      { ...request, id: "number", profile: 7 },
      { ...request, id: "flag", profile: true },
    ];

    const requests = workItemSchema.parse(value).requests;

    expect(
      requests.map(({ id, profileRebound }) => [id, profileRebound]),
    ).toEqual([
      ["object", true],
      ["empty-object", true],
      ["array", true],
      ["null", false],
      ["missing", false],
      ["text", false],
      ["number", false],
      ["flag", false],
    ]);
    expect(requests.some((entry) => Object.hasOwn(entry, "profile"))).toBe(
      false,
    );
  });

  it("keeps a native fault's retry delay only as a non-negative safe integer", () => {
    expect(nativeFaults(0)?.faults[0].retryAfterMs).toBe(0);
    expect(nativeFaults(null)?.faults[0].retryAfterMs).toBeNull();
    expect(nativeFaults(Number.MAX_SAFE_INTEGER)?.faults[0].retryAfterMs).toBe(
      Number.MAX_SAFE_INTEGER,
    );
    expect(nativeFaults(Number.MAX_SAFE_INTEGER + 1)).toBeNull();
    expect(nativeFaults(-1)).toBeNull();
    expect(nativeFaults(1.5)).toBeNull();
  });
});

describe("control descriptions", () => {
  it("describes an analysis of the factory or of one issue", () => {
    expect(describeAction({ kind: "analyze", scope: "factory" })).toBe(
      "Analyze the factory now",
    );
    expect(describeAction({ kind: "analyze", scope: "issue:42" })).toBe(
      "Analyze issue #42 now",
    );
  });
});

describe("ledger history and evidence", () => {
  it("shows the JSON admission summary and otherwise the recorded reason verbatim", () => {
    expect(
      assignmentDetail('{"summary":"Highest-value frontier issue","score":3}'),
    ).toEqual(["Highest-value frontier issue"]);

    const verbatim = [
      '{"summary":"   "}',
      '{"summary":7}',
      '{"reason":"x"}',
      '["summary"]',
      '"summary"',
      "null",
      "Picked by hand",
    ];

    expect(verbatim.map((raw) => assignmentDetail(raw))).toEqual(
      verbatim.map((raw) => [raw]),
    );
    expect(assignmentDetail(null)).toEqual([null]);
  });

  it("finds an event by #issue only when it names a real issue", () => {
    const events = [
      historyEvent("a", 7),
      historyEvent("b", 0),
      historyEvent("c", null),
      historyEvent("d", Number.NaN),
    ];

    const found = (q: string) =>
      queryHistory(events, { q, offset: 0, limit: 10 }).events.map(
        (event) => event.id,
      );

    expect(found("#7")).toEqual(["a"]);
    expect(found("#0")).toEqual([]);
    expect(found("#null")).toEqual([]);
    expect(found("#nan")).toEqual([]);
  });

  it("counts every history kind and evidence category in declared order", () => {
    expect(
      Object.entries(queryHistory([], { offset: 0, limit: 10 }).counts),
    ).toEqual(HISTORY_KINDS.map((kind) => [kind, 0]));
    expect(
      Object.entries(queryEvidence([], { offset: 0, limit: 10 }).counts),
    ).toEqual(
      EVIDENCE_CATEGORIES.map((category) => [
        category,
        { current: 0, superseded: 0 },
      ]),
    );

    const counts = queryHistory(
      [
        historyEvent("a", 1, "round"),
        historyEvent("b", 1, "round"),
        historyEvent("c", 2, "blocked"),
      ],
      { offset: 0, limit: 10 },
    ).counts;

    expect(counts).toMatchObject({ round: 2, blocked: 1, delivery: 0 });
  });
});

describe("performance samples", () => {
  it("takes the latest parseable time, skipping missing ones and keeping the first of a tie", () => {
    const latest = (sample: { value: number; at: string | null }[]) =>
      statistic(sample, 5).latestAt;

    expect(latest([])).toBeNull();
    expect(
      latest([
        { value: 1, at: null },
        { value: 2, at: "2026-11-02T00:00:00Z" },
        { value: 3, at: null },
      ]),
    ).toBe("2026-11-02T00:00:00Z");
    expect(
      latest([
        { value: 1, at: "2026-11-02T00:00:00Z" },
        { value: 2, at: "2026-11-02T00:00:00.000Z" },
      ]),
    ).toBe("2026-11-02T00:00:00Z");
    expect(
      latest([
        { value: 1, at: "not a time" },
        { value: 2, at: "2026-11-01T00:00:00Z" },
      ]),
    ).toBe("2026-11-01T00:00:00Z");
    expect(
      latest([
        { value: 1, at: "2026-11-01T00:00:00Z" },
        { value: 2, at: "not a time" },
      ]),
    ).toBe("2026-11-01T00:00:00Z");
  });

  it("measures cycle time per outcome in PR_READY, MERGED order and skips undelivered items", () => {
    const view = performanceView(
      [
        workItemSchema.parse(seeded("core/issues/101")),
        workItemSchema.parse(seeded("core/issues/103")),
      ],
      { observedAt: new Date(BASE).toISOString(), mergedOutside: () => null },
    );

    expect(Object.keys(view.cycle)).toEqual(["PR_READY", "MERGED"]);
    expect(view.deliveries.map((entry) => entry.issue)).toEqual([103]);
    expect(view.cycle.PR_READY.n).toBe(1);
    expect(view.cycle.MERGED).toEqual(statistic([], MIN_SAMPLE));
  });
});

describe("round plans and spans", () => {
  it("plans every step when no route or an unknown route is recorded", () => {
    const every = ROUND_STEPS.map((step) => step.id);

    expect([...plannedSteps(null)]).toEqual(every);
    expect([...plannedSteps("unknown-route")]).toEqual(every);
  });

  it("drops empty and malformed spans and merges copies, never its input", () => {
    const spans = [
      { start: 5, end: 9 },
      { start: 1, end: 1 },
      { start: Number.NaN, end: 4 },
      { start: 2, end: Number.POSITIVE_INFINITY },
      { start: 8, end: 7 },
      { start: 0, end: 3 },
      { start: 2, end: 4 },
    ];

    expect(union(spans)).toEqual([
      { start: 0, end: 4 },
      { start: 5, end: 9 },
    ]);
    expect(spans[5]).toEqual({ start: 0, end: 3 });
  });

  it("treats any number but zero or NaN as an issue number", () => {
    expect(
      [7, -3, 0, Number.NaN, null, undefined].map((value) => isNonZero(value)),
    ).toEqual([true, true, false, false, false, false]);
  });
});
