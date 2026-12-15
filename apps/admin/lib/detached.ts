function rethrowUnhandled(cause: unknown): void {
  queueMicrotask(() => {
    throw cause instanceof Error
      ? cause
      : new Error("Unhandled detached rejection", { cause });
  });
}

export function runDetached(task: Promise<unknown>): void {
  task.catch(rethrowUnhandled);
}
