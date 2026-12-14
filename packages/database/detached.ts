function rethrowUnhandled(cause: unknown): void {
  queueMicrotask(() => {
    throw cause;
  });
}

export function runDetached(task: Promise<unknown>): void {
  task.catch(rethrowUnhandled);
}
