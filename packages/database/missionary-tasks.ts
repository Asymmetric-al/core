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
  is_auto_generated: z.boolean(),
  created_at: z.string(),
  updated_at: z.string(),
});

export const TaskListResponseSchema = z.object({ tasks: z.array(TaskSchema) });
export const TaskResponseSchema = z.object({ task: TaskSchema });

export type Task = z.infer<typeof TaskSchema>;

export type TaskPriority = Task["priority"];

export type TaskStatus = Task["status"];

export type TaskType = Task["task_type"];
