import { spawn } from "node:child_process";

import { createClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { lookUpDonorAccountName } from "../../../packages/auth/donor-account-name";
import { withinReadDeadline } from "../../../packages/auth/read-deadline";
import { withinPublicReadDeadline } from "../../../packages/auth/release-admission";
import {
  lookUpVerifiedName,
  VERIFIED_NAME_TIMEOUT_MS,
} from "../../../packages/auth/verified-name";
import { allowUnitLoopback } from "../../setup/unit-network.mjs";

import type { Database } from "@asym/database/types";

const TA = "00000000-0000-0000-0000-000000000001";

async function startResponder(script: string): Promise<{
  origin: string;
  close: () => Promise<void>;
}> {
  const child = spawn(process.execPath, ["-e", script], {
    stdio: ["ignore", "pipe", "pipe"],
  });

  const port = await new Promise<number>((resolve, reject) => {
    let stderr = "";

    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf-8");
    });

    child.once("error", reject);
    child.once("exit", (code) => {
      reject(new Error(`responder exited early (${String(code)}): ${stderr}`));
    });

    child.stdout.once("data", (chunk: Buffer) => {
      resolve(Number(chunk.toString("utf-8").trim()));
    });
  });

  const origin = `http://127.0.0.1:${String(port)}`;
  const revoke = allowUnitLoopback(origin);

  return {
    origin,
    async close() {
      child.kill("SIGTERM");

      await new Promise<void>((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null) {
          resolve();

          return;
        }

        child.once("exit", () => resolve());
      });

      revoke();
    },
  };
}

function blockAfterSending(blockMs: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(() => {
      setImmediate(() => {
        const until = Date.now() + blockMs;

        while (Date.now() < until) {
          Math.imul(1, 1);
        }

        resolve();
      });
    }, 10);
  });
}

function block(blockMs: number): void {
  const until = Date.now() + blockMs;

  while (Date.now() < until) {
    Math.imul(1, 1);
  }
}

const ANSWERS_AFTER = (delayMs: number): string =>
  `const http = require("node:http");
const s = http.createServer((_req, res) => {
  setTimeout(() => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ state: "active" }));
  }, ${String(delayMs)});
});
s.listen(0, "127.0.0.1", () => console.log(s.address().port));`;

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("withinReadDeadline when the process stalls before the question is sent", () => {
  it("still waits for an answer the database gives in time", async () => {
    const server = await startResponder(ANSWERS_AFTER(30));

    try {
      const read = withinReadDeadline(async (signal) => {
        const response = await fetch(server.origin, { signal });

        const answer: unknown = await response.json();

        return answer;
      }, 200);

      block(300);

      await expect(read).resolves.toEqual({ state: "active" });
    } finally {
      await server.close();
    }
  });

  it("gives up once, soon after the stall, when no answer comes", async () => {
    const server = await startResponder(ANSWERS_AFTER(5000));

    try {
      let captured: AbortSignal | undefined;

      const read = withinReadDeadline(async (signal) => {
        captured = signal;
        await fetch(server.origin, { signal }).catch(() => null);

        return await new Promise<string>(() => {});
      }, 200);

      block(300);
      const resumed = performance.now();

      await expect(read).resolves.toBeNull();
      expect(captured?.aborted).toBe(true);
      expect(performance.now() - resumed).toBeLessThan(2000);
    } finally {
      await server.close();
    }
  });

  it.each([
    { frozenFor: 300, givesMore: true },
    { frozenFor: 5000, givesMore: true },
    { frozenFor: 5001, givesMore: false },
    { frozenFor: 45_000, givesMore: false },
  ])(
    "after $frozenFor ms of standstill, gives the read more time: $givesMore",
    async ({ frozenFor, givesMore }) => {
      vi.useFakeTimers();
      const clock = vi.spyOn(performance, "now");
      clock.mockReturnValueOnce(0).mockReturnValue(200 + frozenFor);
      let captured: AbortSignal | undefined;

      const read = withinReadDeadline((signal) => {
        captured = signal;

        return new Promise<string>(() => {});
      }, 200);

      await vi.advanceTimersByTimeAsync(200);
      expect(captured?.aborted).toBe(!givesMore);

      await vi.advanceTimersByTimeAsync(500);
      expect(captured?.aborted).toBe(true);
      await expect(read).resolves.toBeNull();
    },
  );

  it.each([
    { stalls: "once", readAt: [0, 5700], answer: "active" },
    { stalls: "once", readAt: [0, 5701], answer: null },
    {
      stalls: "again in the extra time",
      readAt: [0, 300, 5700],
      answer: "active",
    },
    { stalls: "again in the extra time", readAt: [0, 300, 9300], answer: null },
  ])(
    "when the process stalls $stalls and the answer is read at $readAt, returns $answer",
    async ({ readAt, answer }) => {
      vi.useFakeTimers();
      const clock = vi.spyOn(performance, "now");

      for (const at of readAt) {
        clock.mockReturnValueOnce(at);
      }

      const answersAfter = readAt.length === 2 ? 100 : 600;

      const read = withinReadDeadline(
        () =>
          new Promise<string>((resolve) => {
            setTimeout(resolve, answersAfter, "active");
          }),
        200,
      );

      await vi.advanceTimersByTimeAsync(answersAfter);
      await expect(read).resolves.toBe(answer);
    },
  );

  it("gives no extra time when the process did not stall", async () => {
    vi.useFakeTimers();
    let captured: AbortSignal | undefined;

    const read = withinReadDeadline((signal) => {
      captured = signal;

      return new Promise<string>(() => {});
    }, 200);

    await vi.advanceTimersByTimeAsync(200);
    expect(captured?.aborted).toBe(true);
    await expect(read).resolves.toBeNull();
  });
});

describe("withinPublicReadDeadline under an event-loop stall", () => {
  it("returns an HTTP answer that already arrived while the event loop was blocked past the deadline", async () => {
    const server = await startResponder(
      `const http = require("node:http");
const s = http.createServer((_req, res) => {
  setTimeout(() => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ state: "active", user_id: "u1", session_id: "s1" }));
  }, 30);
});
s.listen(0, "127.0.0.1", () => console.log(s.address().port));`,
    );

    try {
      const client = createClient<Database>(server.origin, "test-anon-key", {
        auth: { autoRefreshToken: false, persistSession: false },
      });

      const read = withinPublicReadDeadline((signal) =>
        client
          .rpc("check_staff_session", { p_tenant_id: null })
          .abortSignal(signal),
      );

      await blockAfterSending(VERIFIED_NAME_TIMEOUT_MS + 150);

      const answer = await read;
      expect(answer?.error).toBeNull();
      expect(answer?.data).toEqual({
        state: "active",
        user_id: "u1",
        session_id: "s1",
      });
    } finally {
      await server.close();
    }
  }, 15_000);

  it("still aborts and returns null when the server never answers", async () => {
    const server = await startResponder(
      `const http = require("node:http");
const s = http.createServer(() => {});
s.listen(0, "127.0.0.1", () => console.log(s.address().port));`,
    );

    try {
      let captured: AbortSignal | undefined;
      let settledFetch: Promise<unknown> | undefined;

      const answer = await withinPublicReadDeadline((signal) => {
        captured = signal;
        settledFetch = fetch(server.origin, { signal }).catch(() => null);

        return settledFetch;
      });

      await settledFetch;
      expect(answer).toBeNull();
      expect(captured?.aborted).toBe(true);
    } finally {
      await server.close();
    }
  }, 15_000);

  it("keeps lookUpVerifiedName and lookUpDonorAccountName from dropping an already-arrived answer after an event-loop stall", async () => {
    const server = await startResponder(
      `const http = require("node:http");
const s = http.createServer((req, res) => {
  setTimeout(() => {
    res.writeHead(200, { "content-type": "application/json" });
    if (req.url && req.url.includes("resolve_donor_account_name")) {
      res.end(JSON.stringify([{ tenant_id: "${TA}", display_name: "Harbor", current_label: "harbor" }]));
      return;
    }
    res.end(JSON.stringify([{ tenant_id: "${TA}", site_id: null, generation: 1, surfaces: ["website"], state: "active", is_home: false }]));
  }, 30);
});
s.listen(0, "127.0.0.1", () => console.log(s.address().port));`,
    );

    try {
      vi.stubEnv("DONOR_ACCOUNT_ZONE", "donor.asymmetric.al");

      const client = createClient<Database>(server.origin, "test-anon-key", {
        auth: { autoRefreshToken: false, persistSession: false },
      });

      const verified = lookUpVerifiedName(
        "harbor.example.test",
        "website",
        client,
      );

      const account = lookUpDonorAccountName(
        "harbor.donor.asymmetric.al",
        client,
      );

      await blockAfterSending(VERIFIED_NAME_TIMEOUT_MS + 150);

      await expect(verified).resolves.toEqual({
        kind: "admitted",
        tenantId: TA,
        generation: 1,
      });
      await expect(account).resolves.toEqual({
        kind: "named",
        tenantId: TA,
        displayName: "Harbor",
        movedTo: null,
      });
    } finally {
      vi.unstubAllEnvs();
      await server.close();
    }
  }, 20_000);

  it("aborts an unanswered read at VERIFIED_NAME_TIMEOUT_MS under fake timers", async () => {
    vi.useFakeTimers();
    let captured: AbortSignal | undefined;

    const pending = withinPublicReadDeadline((signal) => {
      captured = signal;

      return new Promise<string>(() => {});
    });

    await vi.advanceTimersByTimeAsync(VERIFIED_NAME_TIMEOUT_MS - 1);
    expect(captured?.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toBeNull();
    expect(captured?.aborted).toBe(true);
  });
});
