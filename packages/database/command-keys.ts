export const UNKNOWN_ANSWER_MESSAGE =
  "We couldn’t tell whether this was saved. Try again: it won’t be saved twice.";

export function isFinalAnswer(status: number): boolean {
  return status < 500 && status !== 408;
}

const PROVES_THE_OUTCOME: ReadonlySet<string> = new Set([
  "idempotency_conflict",
  "task_changed",
]);

export function settlesCommand(
  answer: { status: number; code?: string | null },
  { unsure, taskId }: { unsure: boolean; taskId: string | null },
): boolean {
  if (!isFinalAnswer(answer.status)) {
    return false;
  }

  const code = answer.code ?? "";

  return (
    !unsure ||
    PROVES_THE_OUTCOME.has(code) ||
    (taskId !== null && code === "task_not_found")
  );
}

export type CommandAttempt = { key: string; unsure: boolean };

export function createCommandKeys() {
  const unanswered = new Map<string, CommandAttempt>();

  return {
    attempt(command: string): CommandAttempt {
      const attempt = unanswered.get(command) ?? {
        key: crypto.randomUUID(),
        unsure: false,
      };

      unanswered.set(command, attempt);

      return attempt;
    },
    lost(command: string, { key }: CommandAttempt): void {
      unanswered.set(command, { key, unsure: true });
    },
    answered(command: string): void {
      unanswered.delete(command);
    },
  };
}
