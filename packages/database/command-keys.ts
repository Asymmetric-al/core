export const UNKNOWN_ANSWER_MESSAGE =
  "We couldn’t tell whether this was saved. Try again: it won’t be saved twice.";

export function isFinalAnswer(status: number): boolean {
  return status < 500 && status !== 408;
}

export function createCommandKeys() {
  const unanswered = new Map<string, string>();

  return {
    keyFor(command: string): string {
      const key = unanswered.get(command) ?? crypto.randomUUID();
      unanswered.set(command, key);

      return key;
    },
    answered(command: string): void {
      unanswered.delete(command);
    },
  };
}
