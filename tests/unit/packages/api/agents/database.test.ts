import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { inspect } from "node:util";

import type { JsonObject } from "@asym/database/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  AgentAccessUnavailableError,
  readReportForAgent,
  readReportGapsForAgent,
  trimAgentCredentials,
} from "../../../../../packages/api/src/agents/database";
import {
  ACCOUNTING_REPORT_GAPS_READ,
  ACCOUNTING_REPORT_READ,
} from "../../../../../packages/api/src/command-registry/accounting";
import { readRow } from "../../../acceptance/issue-2681/postgres-result";
import { ENTITY, RECORDED } from "../command-registry/accounting-answers";

const ENVIRONMENT = vi.hoisted(() => {
  const values = {
    NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "fixture-agents-key",
  };

  for (const [name, value] of Object.entries(values)) {
    vi.stubEnv(name, value);
  }

  return Object.keys(values);
});

const TOKEN = "a-token-that-nobody-may-find-in-a-log";

const DIGEST = createHash("sha256").update(TOKEN).digest("hex");

const REQUEST = { token: TOKEN, address: "a.example" };

const MONTH = "2026-11-01";

type Reply = { status?: number; body: unknown } | Error;

const says = (body: unknown): Reply => ({ body });

const ADMITTED = says({ outcome: "admitted" });

const refusal = (reason: string) => says({ outcome: "agent_refused", reason });

const fails = (code: string): Reply => ({
  status: 500,
  body: {
    code,
    message: `failed with ${TOKEN}`,
    details: `\\x${DIGEST}`,
    hint: TOKEN,
  },
});

const calls: [name: string, args: unknown][] = [];

const replies = new Map<string, Reply>();

const REPORT = "accounting.report.read";

const GAPS = "accounting.report_gaps.read";

type Read = {
  name: typeof REPORT | typeof GAPS;
  rpc: string;
  asked: JsonObject;
  read: (
    ...asked: Parameters<typeof readReportForAgent>
  ) => Promise<{ outcome: string }>;
  tooLong: string;
};

const READS: readonly Read[] = [
  {
    name: REPORT,
    rpc: "agent_read_accounting_report",
    asked: {},
    read: readReportForAgent,
    tooLong: "This report took too long to read. Ask for fewer months.",
  },
  {
    name: GAPS,
    rpc: "agent_read_accounting_report_gaps",
    asked: { lastMonth: MONTH },
    read: readReportGapsForAgent,
    tooLong: "This list took too long to read. A person can open it in Core.",
  },
];

const answers = (admission: Reply, read: Reply = says(null)) => {
  replies.set("take_agent_request", admission);

  for (const { rpc } of READS) {
    replies.set(rpc, read);
  }
};

const named = () => calls.map(([name]) => name);

async function thrownBy<Answer>(work: () => Promise<Answer>) {
  try {
    await work();
  } catch (error) {
    if (error instanceof Error) {
      return error;
    }
  }

  throw new Error("no error was thrown");
}

const everythingIn = (error: Error) =>
  [
    String(error),
    error.stack,
    JSON.stringify(error),
    inspect(error, { depth: Infinity, showHidden: true }),
  ].join("\n");

describe("AL-2898: the server's reads for an agent", () => {
  const written: unknown[] = [];

  beforeEach(() => {
    calls.splice(0);
    written.splice(0);
    replies.clear();

    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...line) => {
        written.push(line);
      });
    }

    vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
      const name = String(url).split("/rpc/")[1] ?? "";
      calls.push([name, await new Request(url, init).json()]);
      const reply = replies.get(name) ?? new Error(`unexpected ${name}`);

      if (reply instanceof Error) {
        throw reply;
      }

      return Response.json(reply.body, { status: reply.status ?? 200 });
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("sends the token's digest and the address, to the limit first and then to the read", async () => {
    answers(ADMITTED, refusal("right"));
    await readReportForAgent(REQUEST, { firstMonth: "2026-10-01" });
    await readReportGapsForAgent(REQUEST, { lastMonth: MONTH });

    const caller = { p_access_digest: `\\x${DIGEST}`, p_address: "a.example" };

    expect(calls).toEqual([
      ["take_agent_request", caller],
      [
        "agent_read_accounting_report",
        { ...caller, p_first_month: "2026-10-01", p_last_month: null },
      ],
      ["take_agent_request", caller],
      ["agent_read_accounting_report_gaps", { ...caller, p_last_month: MONTH }],
    ]);
  });

  it.each(
    RECORDED.filter(
      ({ handler, database }) =>
        handler !== "accounting.month.change" && database.error === null,
    ),
  )(
    "answers $handler, $outcome, as a person's page is answered, without the names",
    async ({ handler, database, status, body }) => {
      answers(ADMITTED, says(database.data));

      const answer = await (handler === REPORT
        ? readReportForAgent(REQUEST, {})
        : readReportGapsForAgent(REQUEST, { lastMonth: MONTH }));

      const page = readRow(
        JSON.parse(body, (field, value: unknown) =>
          field === "name" ? undefined : value,
        ),
      );

      const expected = new Map<number, unknown>([
        [200, { outcome: "answered", answer: page }],
        [404, { outcome: page.code }],
      ]);

      expect(answer).toEqual(
        expected.get(status) ?? {
          outcome: "refused",
          reason: page.code,
          ...(page.code === "before_opening" && {
            openingDate: readRow(database.data).opening_date,
          }),
        },
      );
    },
  );

  describe.each(READS)("$name", ({ name, rpc, asked, read, tooLong }) => {
    it.each(["credential", "right", "busy"])(
      "passes the refusal %s on",
      async (reason) => {
        answers(ADMITTED, refusal(reason));
        await expect(read(REQUEST, asked)).resolves.toEqual({
          outcome: reason,
        });
      },
    );

    it("does not read when the limit says no", async () => {
      answers(says({ outcome: "wait", retry_after_seconds: 17 }));
      await expect(read(REQUEST, asked)).resolves.toEqual({
        outcome: "wait",
        retryAfterSeconds: 17,
      });
      answers(refusal("credential"));
      await expect(read(REQUEST, asked)).resolves.toEqual({
        outcome: "credential",
      });
      expect(named()).toEqual(["take_agent_request", "take_agent_request"]);
    });

    it("is busy when a lock was not free in time, for the count and for the read", async () => {
      const busy = { outcome: "busy" };
      answers(fails("55P03"));
      await expect(read(REQUEST, asked)).resolves.toEqual(busy);
      answers(fails("57014"));
      await expect(read(REQUEST, asked)).resolves.toEqual(busy);
      expect(named()).toEqual(["take_agent_request", "take_agent_request"]);
      answers(ADMITTED, fails("55P03"));
      await expect(read(REQUEST, asked)).resolves.toEqual(busy);
    });

    it("says which read took too long, and what helps", async () => {
      answers(ADMITTED, fails("57014"));
      await expect(read(REQUEST, asked)).resolves.toEqual({
        outcome: "too_long",
        read: name,
        message: tooLong,
      });
    });

    it.each([
      ["the legal entity", { ...asked, legalEntityId: ENTITY }],
      ["an empty legal entity", { ...asked, legalEntityId: undefined }],
      ["a field it doesn't know", { ...asked, tenantId: ENTITY }],
      ["a month that is none", { ...asked, lastMonth: "November" }],
      ["a year that is none", { ...asked, lastMonth: "0000-01-01" }],
      ["no object", "2026-11-01"],
      ["nothing", null],
    ])("refuses input that names %s, before any call", async (_what, given) => {
      answers(ADMITTED);
      await expect(read(REQUEST, given)).resolves.toEqual({
        outcome: "invalid_input",
      });
      expect(calls).toEqual([]);
    });

    it("throws one error that holds neither the token nor its digest", async () => {
      const lost = new Error(`lost ${TOKEN} \\x${DIGEST}`);

      const noAnswer = { reason: "no_answer", code: null, paths: [] };
      const ofDatabase = { reason: "database_error", paths: [] };

      const unknown = (...paths: string[]) => ({
        reason: "unknown_answer",
        code: null,
        paths,
      });

      const failures: [Reply, Reply, object][] = [
        [lost, says(null), noAnswer],
        [fails("42501"), says(null), { ...ofDatabase, code: "42501" }],
        [fails(`42501 ${TOKEN}`), says(null), { ...ofDatabase, code: null }],
        [says({ outcome: TOKEN }), says(null), unknown("outcome")],
        [says({ outcome: "wait" }), says(null), unknown("retry_after_seconds")],
        [
          says({ outcome: "wait", retry_after_seconds: 0 }),
          says(null),
          unknown("retry_after_seconds"),
        ],
        [says({ outcome: "admitted", [TOKEN]: 1 }), says(null), unknown("")],
        [says(null), says(null), unknown("")],
        [ADMITTED, lost, noAnswer],
        [ADMITTED, fails("42501"), { ...ofDatabase, code: "42501" }],
        [ADMITTED, fails("PGRST202"), { ...ofDatabase, code: "PGRST202" }],
        [ADMITTED, fails("42P01"), { ...ofDatabase, code: "42P01" }],
        [ADMITTED, fails(DIGEST), { ...ofDatabase, code: null }],
        [ADMITTED, fails(""), { ...ofDatabase, code: null }],
        [ADMITTED, says(null), unknown("")],
        [
          ADMITTED,
          says({ outcome: "found", said: TOKEN }),
          { reason: "unknown_answer", code: null },
        ],
        [
          ADMITTED,
          says({ outcome: "agent_refused", reason: TOKEN }),
          { reason: "unknown_answer", code: null },
        ],
      ];

      for (const [admission, answer, expected] of failures) {
        answers(admission, answer);
        const error = await thrownBy(() => read(REQUEST, asked));
        expect(error).toBeInstanceOf(AgentAccessUnavailableError);
        expect(error).toMatchObject(expected);
        expect(error).not.toHaveProperty("cause");
        expect(everythingIn(error)).not.toContain(TOKEN);
        expect(everythingIn(error)).not.toContain(DIGEST);
      }

      expect(named()).toContain(rpc);
      expect(inspect(written, { depth: Infinity })).not.toContain(TOKEN);
      expect(inspect(written, { depth: Infinity })).not.toContain(DIGEST);
    });
  });

  it.each<
    [
      name: string,
      entry: { agents: { answer: z.ZodType } },
      read: () => Promise<{ outcome: string }>,
    ]
  >([
    [REPORT, ACCOUNTING_REPORT_READ, () => readReportForAgent(REQUEST, {})],
    [
      GAPS,
      ACCOUNTING_REPORT_GAPS_READ,
      () => readReportGapsForAgent(REQUEST, { lastMonth: MONTH }),
    ],
  ])(
    "%s: names the places that differ from the answer its entry promises, ten at most",
    async (name, entry, read) => {
      const recorded = RECORDED.find(
        ({ handler, status }) => handler === name && status === 200,
      );

      answers(ADMITTED, says(recorded?.database.data));
      await expect(read()).resolves.toMatchObject({ outcome: "answered" });

      vi.spyOn(entry.agents.answer, "safeParse").mockReturnValue({
        success: false,
        error: new z.ZodError(
          Array.from({ length: 11 }, (_each, line) => ({
            code: "custom",
            path: ["lines", line, "amount"],
            message: `wrong in ${TOKEN}`,
          })),
        ),
      });

      const error = await thrownBy(read);
      expect(error).toMatchObject({
        reason: "unknown_answer",
        paths: Array.from(
          { length: 10 },
          (_each, line) => `lines.${line}.amount`,
        ),
      });
      expect(everythingIn(error)).not.toContain(TOKEN);
    },
  );

  it.each(READS)(
    "$name: ends a call that nobody answers after six seconds, the count and the read",
    async ({ rpc, asked, read }) => {
      const limits: number[] = [];
      const short = AbortSignal.timeout.bind(AbortSignal);
      vi.spyOn(AbortSignal, "timeout").mockImplementation((milliseconds) => {
        limits.push(milliseconds);

        return short(20);
      });

      const answering = globalThis.fetch;

      for (const [silent, calledBefore] of [
        ["take_agent_request", 1],
        [rpc, 2],
      ] as const) {
        limits.splice(0);
        answers(ADMITTED);
        vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) =>
          String(url).endsWith(`/rpc/${silent}`)
            ? await new Promise((_resolve, reject) => {
                init?.signal?.addEventListener("abort", () => {
                  reject(
                    new DOMException(
                      "The operation timed out.",
                      "TimeoutError",
                    ),
                  );
                });
              })
            : await answering(url, init),
        );

        const error = await thrownBy(() => read(REQUEST, asked));
        expect(error).toBeInstanceOf(AgentAccessUnavailableError);
        expect(error).toMatchObject({ reason: "no_answer", code: null });
        expect(everythingIn(error)).not.toContain(TOKEN);
        expect(limits).toEqual(
          Array.from({ length: calledBefore }, () => 6000),
        );
      }
    },
  );

  it("hashes a token as UTF-8", async () => {
    answers(refusal("credential"));
    await readReportForAgent({ ...REQUEST, token: "tökén-✓" }, {});
    expect(calls).toEqual([
      [
        "take_agent_request",
        {
          p_access_digest:
            "\\x72672f0b396b6ad2ebe98058b95b23bb55a2264e56b84991b09c9ef694144290",
          p_address: "a.example",
        },
      ],
    ]);
  });

  it("keeps what the client itself throws to itself", async () => {
    vi.stubGlobal(
      "URL",
      new Proxy(URL, {
        construct() {
          throw new Error(`lost ${TOKEN}`);
        },
      }),
    );

    const error = await thrownBy(() => readReportForAgent(REQUEST, {}));
    expect(error).toBeInstanceOf(AgentAccessUnavailableError);
    expect(error).toMatchObject({ reason: "no_answer" });
    expect(everythingIn(error)).not.toContain(TOKEN);
  });

  it("starts nothing when it is imported, and without a key fails with the same error", async () => {
    for (const name of ENVIRONMENT) {
      vi.stubEnv(name, undefined);
    }

    vi.resetModules();

    const timers = [
      vi.spyOn(globalThis, "setTimeout"),
      vi.spyOn(globalThis, "setInterval"),
    ];

    const fresh =
      await import("../../../../../packages/api/src/agents/database");

    expect(calls).toEqual([]);
    expect(written).toEqual([]);
    expect(timers.map(({ mock }) => mock.calls.length)).toEqual([0, 0]);

    const error = await thrownBy(() => fresh.readReportForAgent(REQUEST, {}));
    expect(error).toBeInstanceOf(fresh.AgentAccessUnavailableError);
    expect(error).toMatchObject({ reason: "no_client" });
    expect(everythingIn(error)).not.toContain(TOKEN);
    expect(calls).toEqual([]);
  });

  it("asks for old credentials to be removed a part at a time, and says why it can't", async () => {
    const TRIM = "trim_agent_credentials";
    replies.set(TRIM, says(12));
    await expect(trimAgentCredentials()).resolves.toBe(12);
    expect(calls).toEqual([[TRIM, { p_limit: 500 }]]);

    replies.set(TRIM, fails("57014"));
    await expect(thrownBy(trimAgentCredentials)).resolves.toMatchObject({
      reason: "database_error",
      code: "57014",
    });

    replies.set(TRIM, says(null));
    await expect(thrownBy(trimAgentCredentials)).resolves.toMatchObject({
      reason: "unknown_answer",
    });
  });

  it("is imported only by the OAuth paths, the endpoint and the clean-up, and no package exports it", () => {
    const found = execFileSync(
      "git",
      [
        "grep",
        "--untracked",
        "-lE",
        'agents/database|from "\\./database"|(readReport|readReportGaps)ForAgent',
        "--",
        "apps",
        "packages",
        "scripts",
      ],
      { encoding: "utf-8" },
    )
      .trim()
      .split("\n")
      .filter((file) => !file.startsWith("packages/database/"));

    expect(found).toEqual([
      "packages/api/src/agent-endpoint/mcp.ts",
      "packages/api/src/agent-endpoint/tools.ts",
      "packages/api/src/agents/database.ts",
      "packages/api/src/oauth/answers.ts",
      "packages/api/src/oauth/revoke.ts",
      "packages/api/src/oauth/token.ts",
      "packages/api/src/workflows/functions/dispatch-recovery-scan.ts",
      "scripts/verify/service-role-client-gate.mjs",
    ]);
  });
});
