import type { Task as TaskRecord } from "@asym/database/missionary-tasks";

export type {
  TaskPriority,
  TaskStatus,
  TaskType,
} from "@asym/database/missionary-tasks";

export interface Task extends TaskRecord {
  auto_generation_source?: string | null;
}
