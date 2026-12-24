import { z } from "zod";

import { getDocumentScope } from "./document-scope";
import { PENDING_TASK_COMMANDS_KEY } from "./document-storage-cleanup";

const pendingTaskCommandSchema = z.object({
  tenantId: z.string(),
  assignmentId: z.string(),
  key: z.uuid(),
  command: z.enum(["create", "update", "delete"]),
  taskId: z.string().nullable(),
  unread: z.number(),
});

const MOST_UNREAD = 5;

type StoredTaskCommand = z.infer<typeof pendingTaskCommandSchema>;

export type PendingTaskCommand = Pick<
  StoredTaskCommand,
  "key" | "command" | "taskId"
>;

function readStored(): StoredTaskCommand[] {
  try {
    const stored: unknown = JSON.parse(
      window.sessionStorage.getItem(PENDING_TASK_COMMANDS_KEY) ?? "[]",
    );

    const parsed = z.array(pendingTaskCommandSchema).safeParse(stored);

    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

function store(entries: readonly StoredTaskCommand[]): void {
  try {
    if (entries.length === 0) {
      window.sessionStorage.removeItem(PENDING_TASK_COMMANDS_KEY);
    } else {
      window.sessionStorage.setItem(
        PENDING_TASK_COMMANDS_KEY,
        JSON.stringify(entries),
      );
    }
  } catch (error) {
    console.warn("This tab can not keep an unanswered task change:", error);
  }
}

export function rememberTaskCommand({
  key,
  command,
  taskId,
}: PendingTaskCommand): void {
  const scope = getDocumentScope();

  if (!scope) {
    return;
  }

  const { tenantId, assignmentId } = scope;
  const others = readStored().filter((entry) => entry.key !== key);
  store([
    ...others,
    { tenantId, assignmentId, key, command, taskId, unread: 0 },
  ]);
}

export function forgetTaskCommand(key: string): void {
  const entries = readStored();
  const kept = entries.filter((entry) => entry.key !== key);

  if (kept.length !== entries.length) {
    store(kept);
  }
}

export function taskCommandUnread(key: string): void {
  store(
    readStored()
      .map((entry) =>
        entry.key === key ? { ...entry, unread: entry.unread + 1 } : entry,
      )
      .filter(({ unread }) => unread < MOST_UNREAD),
  );
}

export function taskCommandSucceeded(key: string, taskId: string | null): void {
  const scope = getDocumentScope();
  const entries = readStored();
  const own = entries.findIndex((entry) => entry.key === key);

  const kept = entries.filter((entry, index) => {
    const isOlder =
      scope !== null &&
      taskId !== null &&
      (own === -1 || index < own) &&
      entry.taskId === taskId &&
      entry.tenantId === scope.tenantId &&
      entry.assignmentId === scope.assignmentId;

    return index !== own && !isOlder;
  });

  if (kept.length !== entries.length) {
    store(kept);
  }
}

export function pendingTaskCommands(): PendingTaskCommand[] {
  const scope = getDocumentScope();

  return scope
    ? readStored()
        .filter(
          ({ tenantId, assignmentId }) =>
            tenantId === scope.tenantId && assignmentId === scope.assignmentId,
        )
        .map(({ key, command, taskId }) => ({ key, command, taskId }))
    : [];
}
