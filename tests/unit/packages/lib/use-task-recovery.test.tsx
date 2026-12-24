// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { StrictMode } from "react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { renderDocumentScope } from "../database/scope-fixture";

const HERE = {
  userId: "00000000-0000-4000-8000-000000000001",
  tenantId: "00000000-0000-4000-8000-00000000000a",
  assignmentId: "00000000-0000-4000-8000-0000000000a1",
  addressPrefix: "/00000000-0000-4000-8000-00000000000a",
};

const ELSEWHERE = {
  ...HERE,
  tenantId: "00000000-0000-4000-8000-00000000000b",
  assignmentId: "00000000-0000-4000-8000-0000000000b1",
  addressPrefix: "/00000000-0000-4000-8000-00000000000b",
};

const RECEIPTS = "/api/missionary/tasks/receipts/";

let asked: string[] = [];
let writes: string[] = [];
let write: () => Response = () => Response.json({});
let receipt: () => Response = () => Response.json({});

const refusal = (status: number, code: string) =>
  Response.json({ code, error: "Refused: Call Ana" }, { status });

const STORED_TASK = { id: "task-1", title: "Call Ana" };

const saved = (task: unknown = STORED_TASK) =>
  Response.json({ status: "succeeded", taskId: "task-1", rowVersion: 2, task });

const settle = () =>
  act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 40);
    });
  });

async function load(scope: typeof HERE) {
  cleanup();
  vi.resetModules();
  await renderDocumentScope(scope);
  const { toast } = await import("sonner");
  const { QueryProvider } = await import("@asym/database/providers");
  const recovery = await import("@asym/lib/hooks/use-task-recovery");

  const api =
    await import("../../../../packages/missionary/components/task-api");

  const said = {
    success: vi.spyOn(toast, "success"),
    warning: vi.spyOn(toast, "warning"),
    error: vi.spyOn(toast, "error"),
  };

  const wrapper = ({ children }: { children: ReactNode }) => (
    <StrictMode>
      <QueryProvider>{children}</QueryProvider>
    </StrictMode>
  );

  return {
    said,
    api,
    recover: recovery.recoverTaskCommand,
    async openPage() {
      renderHook(() => recovery.useTaskRecovery(), { wrapper });
      await settle();
    },
  };
}

type Page = Awaited<ReturnType<typeof load>>;

async function loseAnswer(
  { api }: Page,
  shown: { id: string; row_version: number } | null = null,
) {
  const key = crypto.randomUUID();

  write = () => {
    throw new TypeError("Failed to fetch");
  };

  await expect(
    api.saveMissionaryTask(
      shown,
      {
        title: "Call Ana Example",
        description: "About her gift",
        task_type: "call",
        status: "not_started",
        priority: "none",
        due_date: null,
        donor_id: null,
      },
      { key, unsure: false },
    ),
  ).rejects.toThrow("Failed to fetch");

  return key;
}

function spoken({ said }: Page) {
  return [...said.success.mock.calls, ...said.warning.mock.calls].map(
    ([message]) => message,
  );
}

beforeEach(() => {
  asked = [];
  writes = [];
  receipt = () => saved();
  window.sessionStorage.clear();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", async (path: string, init: RequestInit = {}) => {
    if (path.startsWith(RECEIPTS)) {
      asked.push(path.slice(RECEIPTS.length));

      return receipt();
    }

    if (init.method === "POST" || init.method === "PATCH") {
      writes.push(path);

      return write();
    }

    throw new Error(`Unexpected request ${path}`);
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("a new page asks once for a lost answer, says it was saved, and forgets it", async () => {
  const key = await loseAnswer(await load(HERE));
  const reloaded = await load(HERE);
  await reloaded.openPage();

  expect(asked).toEqual([key]);
  expect(spoken(reloaded)).toEqual(["The task you added was saved."]);
  expect(window.sessionStorage).toHaveLength(0);

  const again = await load(HERE);
  await again.openPage();
  expect(asked).toHaveLength(1);
  expect(spoken(again)).toEqual([]);
});

test("another organization neither asks nor says anything, and the return does", async () => {
  const key = await loseAnswer(await load(HERE), {
    id: "task-1",
    row_version: 1,
  });

  const there = await load(ELSEWHERE);
  await there.openPage();
  expect(asked).toEqual([]);
  expect(spoken(there)).toEqual([]);

  const back = await load(HERE);
  await back.openPage();
  expect(asked).toEqual([key]);
  expect(spoken(back)).toEqual(["Your last change to a task was saved."]);
});

const askAgainLater = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });

test("a change still running at the reload is asked for again before anything is said", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const key = await loseAnswer(await load(HERE));
  const answers = [refusal(404, "receipt_not_found"), saved()];
  receipt = () => answers.shift() ?? saved();
  const page = await load(HERE);
  await page.openPage();
  expect(spoken(page)).toEqual([]);
  expect(window.sessionStorage).toHaveLength(1);

  await askAgainLater();
  expect(asked).toEqual([key, key]);
  expect(page.said.warning).not.toHaveBeenCalled();
  expect(spoken(page)).toEqual(["The task you added was saved."]);
  expect(window.sessionStorage).toHaveLength(0);
});

test("a later success on a task retires the older entries of that task only", async () => {
  const page = await load(HERE);
  await loseAnswer(page, { id: "task-1", row_version: 1 });
  const other = await loseAnswer(page, { id: "task-2", row_version: 1 });
  write = () =>
    Response.json({
      task: {
        id: "task-1",
        title: "Call Ana",
        task_type: "call",
        status: "waiting",
        priority: "none",
        sort_key: 1,
        row_version: 2,
        is_auto_generated: false,
        created_at: "2026-12-03T00:00:00Z",
        updated_at: "2026-12-03T00:00:00Z",
      },
    });
  await page.api.saveMissionaryTask(
    { id: "task-1", row_version: 1 },
    {
      task_type: "call",
      status: "waiting",
      priority: "none",
      due_date: null,
      donor_id: null,
    },
    { key: crypto.randomUUID(), unsure: false },
  );

  const reloaded = await load(HERE);
  await reloaded.openPage();
  expect(asked).toEqual([other]);
});

test("an expired session or too many requests keep the entry for the next page", async () => {
  const key = await loseAnswer(await load(HERE));

  for (const status of [401, 429]) {
    receipt = () => refusal(status, "LATER");
    const page = await load(HERE);
    await page.openPage();
  }

  receipt = () => saved();
  const online = await load(HERE);
  await online.openPage();
  expect(asked).toEqual([key, key, key]);
  expect(spoken(online)).toEqual(["The task you added was saved."]);
});

test("says when there is no record and when the task has been deleted since", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  await loseAnswer(await load(HERE));
  receipt = () => refusal(404, "receipt_not_found");
  const missing = await load(HERE);
  await missing.openPage();
  await askAgainLater();
  expect(spoken(missing)).toEqual([
    "We found no record of the task you added. Check your tasks before you add it again.",
  ]);

  await loseAnswer(await load(HERE));
  receipt = () => saved(null);
  const deleted = await load(HERE);
  await deleted.openPage();
  expect(spoken(deleted)).toEqual([
    "The task you added was saved, and has been deleted since.",
  ]);
});

test("a refusal for a lost right clears the entry and says nothing", async () => {
  await loseAnswer(await load(HERE));
  receipt = () => refusal(403, "FORBIDDEN");
  const refused = await load(HERE);
  await refused.openPage();

  expect(asked).toHaveLength(1);
  expect(spoken(refused)).toEqual([]);
  expect(refused.said.error).not.toHaveBeenCalled();
  expect(window.sessionStorage).toHaveLength(0);
});

test("a receipt that cannot be read keeps the entry for the next page", async () => {
  await loseAnswer(await load(HERE));
  receipt = () => refusal(503, "SESSION_UNAVAILABLE");
  const offline = await load(HERE);
  await offline.openPage();
  expect(spoken(offline)).toEqual([
    "We couldn’t check whether the task you added was saved. Check your tasks before you add it again.",
  ]);

  receipt = () => saved();
  const online = await load(HERE);
  await online.openPage();
  expect(asked).toHaveLength(2);
  expect(spoken(online)).toEqual(["The task you added was saved."]);
});

test("a receipt that can never be read is asked for on five pages, then goes", async () => {
  await loseAnswer(await load(HERE));
  receipt = () => refusal(503, "SESSION_UNAVAILABLE");
  const said: unknown[] = [];

  for (let page = 0; page < 6; page += 1) {
    const reloaded = await load(HERE);
    await reloaded.openPage();
    said.push(...spoken(reloaded));
  }

  expect(asked).toHaveLength(5);
  expect(said).toHaveLength(5);
  expect(said.at(-1)).toBe(
    "We couldn’t check whether the task you added was saved. Check your tasks before you add it again.",
  );
  expect(window.sessionStorage).toHaveLength(0);
});

test("an answer that asks to come back later does not use up the five", async () => {
  await loseAnswer(await load(HERE));
  receipt = () => refusal(429, "LATER");

  for (let page = 0; page < 6; page += 1) {
    const reloaded = await load(HERE);
    await reloaded.openPage();
  }

  expect(asked).toHaveLength(6);
  expect(window.sessionStorage).toHaveLength(1);
});

test("says nothing about a change whose second try succeeded while its receipt was asked for", async () => {
  const lost = await loseAnswer(await load(HERE));
  const page = await load(HERE);

  receipt = () => {
    window.sessionStorage.clear();

    return refusal(503, "LATER");
  };

  await page.openPage();
  expect(asked).toEqual([lost]);
  expect(spoken(page)).toEqual([]);
  expect(window.sessionStorage).toHaveLength(0);
});

test("several lost answers are told in one message", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const page = await load(HERE);
  await loseAnswer(page);
  await loseAnswer(page, { id: "task-1", row_version: 1 });
  await loseAnswer(page, { id: "task-2", row_version: 1 });
  const answers = [saved(), saved()];
  receipt = () => answers.shift() ?? refusal(404, "receipt_not_found");

  const reloaded = await load(HERE);
  await reloaded.openPage();
  await askAgainLater();
  expect(asked).toHaveLength(4);
  expect(spoken(reloaded)).toEqual([
    "2 of your last task changes were saved. 1 has no record. Check your tasks before you repeat a change.",
  ]);
});

test("an answered save leaves nothing behind", async () => {
  const { api } = await load(HERE);
  write = () => refusal(409, "task_changed");
  await expect(
    api.saveMissionaryTask(
      { id: "task-1", row_version: 1 },
      {
        task_type: "call",
        status: "waiting",
        priority: "none",
        due_date: null,
        donor_id: null,
      },
      { key: crypto.randomUUID(), unsure: false },
    ),
  ).rejects.toThrow("Refused");
  expect(writes).toHaveLength(1);
  expect(window.sessionStorage).toHaveLength(0);
});

test("one lost answer can be asked for on its own, without the others", async () => {
  const page = await load(HERE);
  const first = await loseAnswer(page);
  const second = await loseAnswer(page, { id: "task-1", row_version: 1 });
  await page.recover(first);
  expect(asked).toEqual([first]);
  expect(spoken(page)).toEqual(["The task you added was saved."]);
  expect(
    window.sessionStorage.getItem(window.sessionStorage.key(0) ?? ""),
  ).toContain(second);
});
