import type { Donor, Missionary, Profile } from "../types/database";

type Assert<T extends true> = T;

export type RetiredColumnsContract = [
  Assert<"role" extends keyof Profile ? false : true>,
  Assert<"tenant_id" extends keyof Profile ? false : true>,
  Assert<"profile_id" extends keyof Donor ? false : true>,
  Assert<"profile_id" extends keyof Missionary ? false : true>,
];
