import { z } from "zod";

export const EXPENSE_FUNCTIONS = [
  "program",
  "management",
  "fundraising",
  "shared_cost_pool",
] as const;

export type ExpenseFunction = (typeof EXPENSE_FUNCTIONS)[number];

export const expenseFunctionSchema = z.enum(EXPENSE_FUNCTIONS);

export const ACTIVITY_REGIONS = [
  "united_states",
  "antarctica",
  "central_america_and_the_caribbean",
  "east_asia_and_the_pacific",
  "europe",
  "middle_east_and_north_africa",
  "north_america",
  "russia_and_neighboring_states",
  "south_america",
  "south_asia",
  "sub_saharan_africa",
] as const;

export type ActivityRegion = (typeof ACTIVITY_REGIONS)[number];

export const activityRegionSchema = z.enum(ACTIVITY_REGIONS);
