import { z } from "zod";

export const TaskDonorSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  email: z.string().nullish(),
  avatar_url: z.string().nullish(),
});

export const TaskSchema = z.looseObject({
  id: z.string(),
  donor_id: z.string().nullish(),
  donor: TaskDonorSchema.nullish(),
  title: z.string(),
  description: z.string().nullish(),
  description_cut: z.boolean().optional(),
  notes: z.string().nullish(),
  task_type: z.enum([
    "call",
    "email",
    "to_do",
    "follow_up",
    "thank_you",
    "meeting",
  ]),
  status: z.enum([
    "not_started",
    "in_progress",
    "waiting",
    "completed",
    "deferred",
  ]),
  priority: z.enum(["none", "low", "medium", "high"]),
  due_date: z.string().nullish(),
  reminder_date: z.string().nullish(),
  completed_at: z.string().nullish(),
  sort_key: z.number(),
  row_version: z.number().optional(),
  is_auto_generated: z.boolean(),
  created_at: z.string().nullable(),
  updated_at: z.string().nullable(),
});

export const TaskListResponseSchema = z.object({ tasks: z.array(TaskSchema) });

export const TaskPageResponseSchema = TaskListResponseSchema.extend({
  next: z.string().nullable(),
});

const TaskColumnSchema = TaskPageResponseSchema.extend({ total: z.number() });

export const TaskBoardResponseSchema = z.object({
  columns: z.object({
    not_started: TaskColumnSchema,
    in_progress: TaskColumnSchema,
    waiting: TaskColumnSchema,
    completed: TaskColumnSchema,
  }),
  deferred: z.number(),
});

export const TaskCountsSchema = z.object({
  by_status: z.object({
    not_started: z.number(),
    in_progress: z.number(),
    waiting: z.number(),
    completed: z.number(),
    deferred: z.number(),
  }),
  overdue: z.number(),
  due_today: z.number(),
  oldest_overdue: z
    .object({ id: z.string(), title: z.string(), due_date: z.string() })
    .nullable(),
});

export type TaskCounts = z.infer<typeof TaskCountsSchema>;

export type Task = z.infer<typeof TaskSchema>;

export type TaskPriority = Task["priority"];

export type TaskStatus = Task["status"];

export type TaskType = Task["task_type"];
