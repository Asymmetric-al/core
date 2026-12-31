import {
  chmod,
  copyFile,
  mkdir,
  readFile,
  readdir,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  HOST,
  calls,
  refusal,
  replies,
  says,
} from "../api/agent-endpoint/endpoint-requests";
import { RECORDED } from "../api/command-registry/accounting-answers";
import {
  allows,
  asym,
  issued,
  newHome,
  openCore,
  problemIn,
  toCore,
} from "./asym-and-core";

vi.hoisted(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-agents-key");
});

const REPORT = "accounting report read --json";

const READ = "agent_read_accounting_report";

const TAKE = "take_agent_request";

const RENEW = "exchange_agent_refresh";

const END = "end_agent_connection_by_token";

const ANOTHER_LOGIN = "50000000-0000-4000-8000-000000000001";

const FOLDER_CAN_BE_CLOSED =
  process.platform !== "win32" && process.getuid?.() !== 0;

const recorded = (handler: string) =>
  says(
    RECORDED.find((row) => row.handler === handler && row.status === 200)
      ?.database.data,
  );

const connectionSchema = z
  .string()
  .transform((text) => z.record(z.string(), z.json()).parse(JSON.parse(text)));

const lockOf = (home: string) =>
  path.join(home, ".config", "asym", `${HOST}.json.lock`);

const fileOf = (home: string) =>
  path.join(home, ".config", "asym", `${HOST}.json`);

const savedIn = async (home: string) =>
  connectionSchema.parse(await readFile(fileOf(home), "utf-8"));

const during =
  (ending: string, meanwhile: () => Promise<void>) =>
  async (url: string, init: RequestInit) => {
    if (url.endsWith(ending)) {
      await meanwhile();
    }

    return await toCore(url, init);
  };

async function connectedHome(seconds = 600) {
  const home = await newHome();
  replies.set("exchange_agent_code", issued(seconds));
  await asym(home, `auth login --address ${HOST}`, { person: allows });
  calls.splice(0);

  return home;
}

function refuseOnce() {
  let refused = false;

  return async (url: string, init: RequestInit) => {
    if (url.endsWith("/api/mcp") && !refused) {
      refused = true;

      return new Response(null, { status: 401 });
    }

    return await toCore(url, init);
  };
}

describe("AL-2898: a program reads with the asym command line", () => {
  beforeEach(() => {
    openCore();
    replies.set(READ, recorded("accounting.report.read"));
    replies.set(
      "agent_read_accounting_report_gaps",
      recorded("accounting.report_gaps.read"),
    );
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("reads a report page by page, and only the fields it asked for", async () => {
    const home = await connectedHome();
    const first = await asym(home, `${REPORT} --limit 1`);
    expect(first).toMatchObject({ exit: 0, err: "" });

    const { nextCursor } = z
      .object({ nextCursor: z.string() })
      .parse(JSON.parse(first.out));

    const next = await asym(home, `${REPORT} --limit 1 --cursor ${nextCursor}`);
    expect(next.exit).toBe(0);
    expect(next.out).not.toBe(first.out);

    const narrow = await asym(
      home,
      `${REPORT} --fields report.figures.debitCents`,
    );

    expect(narrow.exit).toBe(0);
    expect(narrow.out).toContain("debitCents");
    expect(narrow.out).not.toContain("creditCents");

    const gaps = await asym(
      home,
      "accounting report-gaps read --last-month 2026-02-01 --json",
    );

    expect(gaps).toMatchObject({ exit: 0, err: "" });
  });

  it("answers on one line with --json and in lines without it", async () => {
    const home = await connectedHome();
    const one = await asym(home, REPORT);
    const many = await asym(home, "accounting report read");

    expect(one.out.split("\n")).toHaveLength(1);
    expect(many.out.split("\n").length).toBeGreaterThan(1);
    expect(JSON.parse(many.out)).toEqual(JSON.parse(one.out));
  });

  it("says who can help when it isn't connected", async () => {
    const home = await newHome();
    const none = await asym(home, REPORT);
    const named = await asym(home, `${REPORT} --address ${HOST}`);

    for (const { exit, out, err } of [none, named]) {
      expect(exit).toBe(10);
      expect(out).toBe("");
      const { code, suggestion } = problemIn(err);
      expect(code).toBe("not_connected");
      expect(suggestion).toContain("asym auth login --address");
    }

    expect(calls).toEqual([]);
  });

  it("sends nothing with --dry-run, and shows what it would send", async () => {
    const home = await newHome();

    const { exit, out } = await asym(
      home,
      `${REPORT} --address https://${HOST.toUpperCase()}/ --limit 5 --dry-run`,
      { env: { ASYM_ADDRESS: "elsewhere.example" } },
    );

    expect(exit).toBe(0);
    expect(JSON.parse(out)).toEqual({
      dryRun: true,
      changes: [],
      request: {
        to: `https://${HOST}/api/mcp`,
        tool: "accounting_report_read",
        arguments: { limit: 5 },
      },
    });
    expect(calls).toEqual([]);
  });

  it.each([
    ["a number out of range", "--limit 0"],
    ["a word for a number", "--limit five"],
    ["a month without a day", "--last-month 2026-13"],
    ["an option it doesn't have", "--entity 1"],
    ["an option without its value", "--limit"],
    ["a key for a command that changes nothing", "--idempotency-key a"],
    ["a loose word", "--json all"],
    ["an address with a path", "--address give.example.org/admin"],
    ["an address that is a number", "--address 127.0.0.1"],
  ])("stops with exit 2 and sends nothing for %s", async (_what, flags) => {
    const home = await connectedHome();
    const { exit, out, err } = await asym(home, `${REPORT} ${flags}`);

    expect(exit).toBe(2);
    expect(out).toBe("");
    expect(problemIn(err)).toMatchObject({ code: "invalid_input" });
    expect(calls).toEqual([]);
  });

  it.each([
    ["busy", READ, refusal("busy"), 40, "busy", 2],
    [
      "at this agent’s limit",
      TAKE,
      says({ outcome: "wait", retry_after_seconds: 17 }),
      40,
      "wait",
      17,
    ],
    [
      "changed in between",
      READ,
      says({ outcome: "refused", reason: "report_changed" }),
      30,
      "report_changed",
      undefined,
    ],
    [
      "without books",
      READ,
      says({ outcome: "not_found" }),
      20,
      "not_found",
      undefined,
    ],
    [
      "without this month",
      READ,
      says({ outcome: "refused", reason: "month_unknown" }),
      2,
      "month_unknown",
      undefined,
    ],
    ["without the right", READ, refusal("right"), 12, "not_allowed", undefined],
    ["broken", READ, new Error("no answer"), 40, "unavailable", 5],
  ])(
    "tells what to do when Core is %s",
    async (_what, call, reply, exit, code, retryAfterSeconds) => {
      const home = await connectedHome();
      replies.set(call, reply);
      const answer = await asym(home, REPORT);

      expect(answer).toMatchObject({ exit, out: "" });
      const problem = problemIn(answer.err);
      expect(problem.code).toBe(code);
      expect(problem.retryAfterSeconds).toBe(retryAfterSeconds);
    },
  );

  it("renews the connection once before the access ends", async () => {
    const home = await connectedHome(10);
    const answer = await asym(home, REPORT);

    expect(answer.exit).toBe(0);
    expect(calls).toEqual([RENEW, TAKE, READ]);
  });

  it("asks an address in another alphabet as the web writes it", async () => {
    const home = await newHome();

    for (const address of ["xn--e1afmkfd.xn--p1ai", "https://Пример.рф/"]) {
      const { exit, out } = await asym(
        home,
        `${REPORT} --dry-run --address ${address}`,
      );

      expect(exit).toBe(0);
      expect(out).toContain("https://xn--e1afmkfd.xn--p1ai/api/mcp");
    }
  });

  it.each([
    [
      "breaks off",
      () =>
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{"jsonrpc"'));
            controller.error(new Error("gone"));
          },
        }),
      40,
      "unavailable",
    ],
    ["isn't JSON", () => "<html>", 1, "unexpected_answer"],
    [
      "never ends",
      () =>
        new ReadableStream({
          pull(controller) {
            controller.enqueue(new Uint8Array(4 * 1024 * 1024));
          },
        }),
      1,
      "unexpected_answer",
    ],
  ])(
    "knows an answer that %s from one it can use",
    async (_what, body, exit, code) => {
      const home = await connectedHome();

      const answer = await asym(home, REPORT, {
        web: async () => new Response(body()),
      });

      expect(answer).toMatchObject({ exit, out: "" });
      expect(problemIn(answer.err).code).toBe(code);
    },
  );

  it("writes no character that steers a terminal", async () => {
    const home = await connectedHome();
    const steering = "\u009B31m \u202E \u2066 \u2028 \u007F";

    const answer = await asym(home, REPORT, {
      web: async () =>
        Response.json({
          result: { isError: false, structuredContent: { text: steering } },
        }),
    });

    expect(answer.out).toMatch(/^[ -~]+$/);
    expect(JSON.parse(answer.out)).toEqual({ text: steering });

    const refused = await asym(home, REPORT, {
      web: async () =>
        Response.json({
          result: {
            isError: true,
            _meta: {
              "al.asymmetric/refusal": { code: "a", message: steering },
            },
          },
        }),
    });

    expect(refused.err).toMatch(/^[ -~’]+$/);
    expect(problemIn(refused.err).message).toBe(steering);
  });

  it("goes on after a run that died with the lock, and leaves a living one alone", async () => {
    const home = await connectedHome(10);
    const folder = path.join(home, ".config", "asym");
    const lock = path.join(folder, `${HOST}.json.lock`);
    await writeFile(lock, "a dead run");
    const longAgo = new Date(Date.now() - 120_000);
    await utimes(lock, longAgo, longAgo);

    const answers = await Promise.all([
      asym(home, REPORT),
      asym(home, REPORT),
      asym(home, REPORT),
    ]);

    expect(answers.map(({ exit }) => exit)).toEqual([0, 0, 0]);
    expect(calls.filter((name) => name === RENEW)).toHaveLength(1);
    await expect(readdir(folder)).resolves.toEqual([`${HOST}.json`]);
  });

  it("takes away no lock that another run has taken meanwhile", async () => {
    const home = await connectedHome(10);

    const answer = await asym(home, REPORT, {
      web: async () => {
        await writeFile(lockOf(home), "another run");

        throw new TypeError("fetch failed");
      },
    });

    expect(answer.exit).toBe(40);
    await expect(readFile(lockOf(home), "utf-8")).resolves.toBe("another run");
  });

  it.each([
    { command: REPORT, ending: "/oauth/token", sent: [RENEW, END] },
    { command: "auth logout", ending: "/oauth/revoke", sent: [END] },
  ])(
    "waits in $command for a run that took over its lock, and leaves what that one saved",
    async ({ command, ending, sent }) => {
      const home = await connectedHome(10);

      const newer = JSON.stringify({
        ...(await savedIn(home)),
        loginId: ANOTHER_LOGIN,
      });

      const saveAndLeave = async () => {
        await pause(300);
        await writeFile(fileOf(home), newer);
        await rm(lockOf(home));
      };

      let other = Promise.resolve();

      const answer = await asym(home, command, {
        web: during(ending, async () => {
          if (calls.length > 0) {
            return;
          }

          await writeFile(lockOf(home), "another run");
          other = saveAndLeave();
        }),
      });

      await other;
      expect(answer).toMatchObject({ exit: 10, out: "" });
      expect(problemIn(answer.err).code).toBe("connection_replaced");
      expect(calls).toEqual(sent);
      await expect(readFile(fileOf(home), "utf-8")).resolves.toBe(newer);
    },
  );

  it.skipIf(!FOLDER_CAN_BE_CLOSED).each([
    {
      core: refusal("credential"),
      end: says({ outcome: "done" }),
      exit: 10,
      code: "not_connected",
      message: `There is no working connection to ${HOST}.`,
    },
    {
      core: issued(600),
      end: new Error("unavailable"),
      exit: 1,
      code: "not_kept",
      message: `asym couldn’t keep the connection to ${HOST}, and couldn’t end it either.`,
    },
  ])(
    "still says $code when its folder can't be written to any more",
    async ({ core, end, exit, code, message }) => {
      const home = await connectedHome(10);
      const folder = path.join(home, ".config", "asym");
      replies.set(RENEW, core);
      replies.set(END, end);

      try {
        const answer = await asym(home, REPORT, {
          web: during("/oauth/token", () => chmod(folder, 0o500)),
        });

        expect(answer.exit).toBe(exit);
        expect(problemIn(answer.err)).toMatchObject({ code, message });
      } finally {
        await chmod(folder, 0o700);
      }
    },
  );

  it("ends the connection at Core when it can't keep the new tokens", async () => {
    const home = await connectedHome(10);
    const file = path.join(home, ".config", "asym", `${HOST}.json`);

    const answer = await asym(home, REPORT, {
      web: async (url, init) => {
        await rm(file, { force: true, recursive: true });
        await mkdir(path.join(file, "in the way"), { recursive: true });

        return await toCore(url, init);
      },
    });

    expect(answer).toMatchObject({ exit: 1, out: "" });
    expect(problemIn(answer.err).code).toBe("not_kept");
    expect(calls).toEqual([RENEW, END]);
  });

  it.each([
    {
      core: issued(600),
      end: says({ outcome: "done" }),
      sent: [RENEW, END],
      isOpen: false,
    },
    {
      core: issued(600),
      end: new Error("unavailable"),
      sent: [RENEW, END],
      isOpen: true,
    },
    {
      core: refusal("credential"),
      end: says({ outcome: "done" }),
      sent: [RENEW],
      isOpen: false,
    },
  ])(
    "leaves a new sign-in alone when Core answers its own renewal, and says whether that one may still be open ($isOpen)",
    async ({ core, end, sent, isOpen }) => {
      const home = await connectedHome(10);

      const newer = JSON.stringify({
        ...(await savedIn(home)),
        loginId: ANOTHER_LOGIN,
        refreshToken: "newer",
      });

      replies.set(RENEW, core);
      replies.set(END, end);

      const answer = await asym(home, REPORT, {
        web: during("/oauth/token", () => writeFile(fileOf(home), newer)),
      });

      const problem = problemIn(answer.err);
      expect(answer.exit).toBe(10);
      expect(problem.code).toBe("connection_replaced");
      expect(problem.suggestion.includes("may still be open")).toBe(isOpen);
      expect(calls).toEqual(sent);
      await expect(readFile(fileOf(home), "utf-8")).resolves.toBe(newer);
    },
  );

  it.each([
    { end: says({ outcome: "done" }), isOpen: false },
    { end: new Error("unavailable"), isOpen: true },
  ])(
    "keeps no renewed connection that was signed out meanwhile, and says whether it may still be open ($isOpen)",
    async ({ end, isOpen }) => {
      const home = await connectedHome(10);
      replies.set(END, end);

      const answer = await asym(home, REPORT, {
        web: during("/oauth/token", () => rm(fileOf(home), { force: true })),
      });

      const problem = problemIn(answer.err);
      expect(answer.exit).toBe(10);
      expect(problem.code).toBe("not_connected");
      expect(problem.suggestion.includes("may still be open")).toBe(isOpen);
      expect(calls).toEqual([RENEW, END]);
      await expect(
        readdir(path.join(home, ".config", "asym")),
      ).resolves.toEqual([]);
    },
  );

  it("saves its own renewal over another token of the same sign-in", async () => {
    const home = await connectedHome(10);
    const older = { ...(await savedIn(home)), refreshToken: "another" };

    const answer = await asym(home, REPORT, {
      web: during("/oauth/token", () =>
        writeFile(fileOf(home), JSON.stringify(older)),
      ),
    });

    expect(answer.exit).toBe(0);
    expect(calls).toEqual([RENEW, TAKE, READ]);
    expect((await savedIn(home)).refreshToken).not.toBe("another");
  });

  it("forgets every token of a sign-in that Core has ended", async () => {
    const home = await connectedHome(10);
    const newer = { ...(await savedIn(home)), refreshToken: "newer" };
    replies.set(RENEW, refusal("credential"));

    const answer = await asym(home, REPORT, {
      web: during("/oauth/token", () =>
        writeFile(fileOf(home), JSON.stringify(newer)),
      ),
    });

    expect(answer.exit).toBe(10);
    expect(problemIn(answer.err).code).toBe("not_connected");
    expect(calls).toEqual([RENEW]);
    await expect(readdir(path.join(home, ".config", "asym"))).resolves.toEqual(
      [],
    );
  });

  it("says that Core has ended the connection when its file can't be read", async () => {
    const home = await connectedHome(10);
    replies.set(RENEW, refusal("credential"));

    const answer = await asym(home, REPORT, {
      web: during("/oauth/token", async () => {
        await rm(fileOf(home));
        await mkdir(fileOf(home));
      }),
    });

    expect(answer.exit).toBe(10);
    expect(problemIn(answer.err).code).toBe("not_connected");
  });

  it("uses a refresh token once when three commands start together", async () => {
    const home = await connectedHome(10);

    const answers = await Promise.all([
      asym(home, REPORT),
      asym(home, REPORT),
      asym(home, REPORT),
    ]);

    expect(answers.map(({ exit }) => exit)).toEqual([0, 0, 0]);
    expect(calls.filter((name) => name === RENEW)).toHaveLength(1);
  });

  it("renews once and asks again when Core no longer takes the access token", async () => {
    const home = await connectedHome();
    const answer = await asym(home, REPORT, { web: refuseOnce() });

    expect(answer.exit).toBe(0);
    expect(calls).toEqual([RENEW, TAKE, READ]);
  });

  it.each(["current", "legacy"])(
    "uses another command’s renewal of the same approval with a %s connection file",
    async (version) => {
      const home = await connectedHome();
      const file = path.join(home, ".config", "asym", `${HOST}.json`);
      const text = await readFile(file, "utf-8");
      const saved = z.record(z.string(), z.json()).parse(JSON.parse(text));
      expect(Object.hasOwn(saved, "loginId")).toBe(true);

      if (version === "legacy") {
        Reflect.deleteProperty(saved, "loginId");
        await writeFile(file, JSON.stringify(saved));
      }

      const original = refuseOnce();
      let otherExit: number | undefined;

      const report = await asym(home, REPORT, {
        web: async (url, init) => {
          const response = await original(url, init);

          if (response.status === 401) {
            const other = await asym(home, REPORT, { web: refuseOnce() });
            otherExit = other.exit;
          }

          return response;
        },
      });

      expect(otherExit).toBe(0);
      expect(report).toMatchObject({ exit: 0, err: "" });
      expect(calls).toEqual([RENEW, TAKE, READ, TAKE, READ]);
      await expect(asym(home, "auth logout")).resolves.toMatchObject({
        exit: 0,
      });
    },
  );

  it.each([401, 200])(
    "stops an outstanding report when a new login replaces its approval before HTTP %i arrives",
    async (status) => {
      const home = await connectedHome();
      const requests: string[] = [];
      let signedIn: number | undefined;

      if (status === 200) {
        replies.set(END, new Error("unavailable"));
      }

      const report = await asym(home, REPORT, {
        web: async (url, init) => {
          requests.push(new URL(url).pathname);

          if (requests.length > 1) {
            return await toCore(url, init);
          }

          const response =
            status === 401
              ? new Response(null, { status })
              : await toCore(url, init);

          const again = await asym(home, `auth login --address ${HOST}`, {
            person: allows,
          });

          signedIn = again.exit;

          return response;
        },
      });

      expect(signedIn).toBe(0);
      expect(requests).toEqual(["/api/mcp"]);
      expect(report).toMatchObject({ exit: 10, out: "" });
      expect(problemIn(report.err).code).toBe("connection_replaced");
      await expect(asym(home, REPORT)).resolves.toMatchObject({
        exit: 0,
        err: "",
      });
    },
  );

  it("stops with exit 10 when a person ended the connection, and forgets it", async () => {
    const home = await connectedHome();
    replies.set(READ, refusal("credential"));
    replies.set(RENEW, refusal("credential"));

    const answer = await asym(home, REPORT);

    expect(answer.exit).toBe(10);
    expect(calls).toEqual([TAKE, READ, RENEW]);
    await expect(readdir(path.join(home, ".config", "asym"))).resolves.toEqual(
      [],
    );
  });

  it("keeps the connection while Core can't be reached", async () => {
    const home = await connectedHome(10);

    const answer = await asym(home, REPORT, {
      web: () => Promise.reject(new TypeError("fetch failed")),
    });

    expect(answer.exit).toBe(40);
    await expect(readdir(path.join(home, ".config", "asym"))).resolves.toEqual([
      `${HOST}.json`,
    ]);
  });

  it("follows no redirect", async () => {
    const home = await connectedHome();
    const asked: (string | undefined)[] = [];

    const answer = await asym(home, REPORT, {
      web: async (_url, { redirect }) => {
        asked.push(redirect);

        return new Response(null, {
          status: 308,
          headers: { Location: "https://elsewhere.example/api/mcp" },
        });
      },
    });

    expect(answer.exit).toBe(1);
    expect(asked).toEqual(["manual"]);
  });

  it("asks which organization when it is connected to two", async () => {
    const home = await connectedHome();
    const folder = path.join(home, ".config", "asym");
    await copyFile(
      path.join(folder, `${HOST}.json`),
      path.join(folder, "other.example.json"),
    );

    const answer = await asym(home, REPORT);
    expect(answer.exit).toBe(2);
    expect(problemIn(answer.err).message).toContain("other.example");

    const named = await asym(home, REPORT, { env: { ASYM_ADDRESS: HOST } });
    expect(named.exit).toBe(0);
  });
});
