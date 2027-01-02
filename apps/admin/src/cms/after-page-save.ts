import { AsyncLocalStorage } from "node:async_hooks";
import { after } from "next/server";

type Task = () => Promise<void>;

const pending = new AsyncLocalStorage<Set<Task>>();

export function afterPageSave(task: Task) {
  pending.getStore()?.add(task);
}

export async function finishPageSaves(write: () => Promise<Response>) {
  const tasks = new Set<Task>();
  const response = await pending.run(tasks, write);

  if (response.ok) {
    for (const task of tasks) {
      after(task);
    }
  }

  return response;
}
