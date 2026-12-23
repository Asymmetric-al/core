import { z } from "zod";

export const taskStatusSchema = z.enum([
  "not_started",
  "in_progress",
  "waiting",
  "completed",
  "deferred",
]);

export const taskPrioritySchema = z.enum(["none", "low", "medium", "high"]);

export const taskTypeSchema = z.enum([
  "call",
  "email",
  "to_do",
  "follow_up",
  "thank_you",
  "meeting",
]);

export const taskPlaceSchema = z.strictObject({
  before_id: z.guid().nullable(),
  after_id: z.guid().nullable(),
});

export type TaskStatusValue = z.infer<typeof taskStatusSchema>;

export type TaskPlace = z.infer<typeof taskPlaceSchema>;
