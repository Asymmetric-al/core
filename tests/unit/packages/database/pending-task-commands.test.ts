// @vitest-environment jsdom
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { renderDocumentScope } from "./scope-fixture";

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

const KEY = "11111111-1111-4111-8111-111111111111";
const OTHER_KEY = "22222222-2222-4222-8222-222222222222";

async function documentIn(scope: typeof HERE) {
  cleanup();
  vi.resetModules();
  await renderDocumentScope(scope);

  return await import("../../../../packages/database/pending-task-commands");
}

beforeEach(() => window.sessionStorage.clear());

afterEach(cleanup);

test("keeps only the organization, assignment, key, command, task ID and how often no answer could be read, for this tab", async () => {
  const pending = await documentIn(HERE);

  const command = {
    key: KEY,
    command: "update" as const,
    taskId: "task-1",
    title: "Call Ana Example",
  };

  pending.rememberTaskCommand(command);

  expect(window.localStorage).toHaveLength(0);
  expect(window.sessionStorage).toHaveLength(1);

  const stored = window.sessionStorage.getItem(
    window.sessionStorage.key(0) ?? "",
  );

  expect(JSON.parse(stored ?? "null")).toEqual([
    {
      tenantId: HERE.tenantId,
      assignmentId: HERE.assignmentId,
      key: KEY,
      command: "update",
      taskId: "task-1",
      unread: 0,
    },
  ]);
});

test("shows another organization nothing, and gives the entry back on return", async () => {
  (await documentIn(HERE)).rememberTaskCommand({
    key: KEY,
    command: "create",
    taskId: null,
  });

  const there = await documentIn(ELSEWHERE);
  expect(there.pendingTaskCommands()).toEqual([]);
  there.rememberTaskCommand({
    key: OTHER_KEY,
    command: "delete",
    taskId: "task-9",
  });
  there.forgetTaskCommand(OTHER_KEY);

  expect((await documentIn(HERE)).pendingTaskCommands()).toEqual([
    { key: KEY, command: "create", taskId: null },
  ]);
});

test("forgets an answered command and nothing else", async () => {
  const pending = await documentIn(HERE);
  pending.rememberTaskCommand({ key: KEY, command: "create", taskId: null });
  pending.rememberTaskCommand({
    key: OTHER_KEY,
    command: "delete",
    taskId: "task-2",
  });

  pending.forgetTaskCommand(KEY);
  expect(pending.pendingTaskCommands().map(({ key }) => key)).toEqual([
    OTHER_KEY,
  ]);
  pending.forgetTaskCommand(OTHER_KEY);
  expect(window.sessionStorage).toHaveLength(0);
});

test("the clean-up of a sign-out or a lost right removes every entry", async () => {
  const pending = await documentIn(HERE);
  pending.rememberTaskCommand({ key: KEY, command: "create", taskId: null });

  const { clearScopedBrowserStorage } =
    await import("../../../../packages/database/document-storage-cleanup");

  clearScopedBrowserStorage({ liveOwner: "another-person" });
  expect(window.sessionStorage).toHaveLength(0);
  expect(pending.pendingTaskCommands()).toEqual([]);
});

test("a stored value it cannot read counts as nothing", async () => {
  const pending = await documentIn(HERE);
  pending.rememberTaskCommand({ key: KEY, command: "create", taskId: null });
  const name = window.sessionStorage.key(0) ?? "";
  window.sessionStorage.setItem(name, "{broken");
  expect(pending.pendingTaskCommands()).toEqual([]);
  window.sessionStorage.setItem(name, JSON.stringify([{ key: 1 }]));
  expect(pending.pendingTaskCommands()).toEqual([]);
});
