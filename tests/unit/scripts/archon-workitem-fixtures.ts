export type Lease = { runId: string; live: boolean } | null;

export type Run = { id: string; route?: string; head?: string | null };

export type WorkItem = {
  issue: number;
  areas: unknown[];
  lane?: number;
  assignment: {
    id: string;
    owner: string;
    profileDigest: string;
    policyRevision: string;
    endState: string;
    reason: string | null;
    transitions?: { from: string; to: string }[];
  };
  control: string;
  controlReason: string | null;
  status: string;
  route: string | null;
  round: number;
  run: Run | null;
  branch: string | null;
  base: string | null;
  head: string | null;
  reviews: unknown;
  pr: unknown;
  brief: unknown;
  blocker: { code: string; route: string } | null;
  workRounds: number;
  feedbackRounds: number;
  repeats: Partial<Record<string, number>>;
  parked: {
    areas: string[];
    holders: Partial<Record<string, number>>;
    at: string;
  } | null;
  history: {
    round: number;
    route: string;
    outcome: string;
    external?: boolean;
    summary: string | null;
  }[];
  requests: { id: string; by: string | null }[];
  updatedAt: string;
  lastRefusal?: { run: string | null; code: string | null; at: string };
  cleanup?: { runId: string; receipt?: { cleanupConfirmed?: boolean } };
  nativeFaults?: unknown;
};

export type WorkItemDocument = {
  name: string;
  revision: number;
  value: WorkItem;
  lease: Lease;
};

export type WorkItemWrite = {
  name: string;
  ifRevision: number;
  lease: string | undefined;
  value: WorkItem;
};

export type ClaimPlan = WorkItemWrite & {
  resuming: boolean;
  value: WorkItem & { run: Run };
};

export type SettlementPlan = WorkItemWrite & { outcome: string };

export type ControlPlan =
  | {
      noop: boolean;
      value: WorkItem;
      name?: never;
      ifRevision?: never;
      lease?: never;
    }
  | (WorkItemWrite & { noop?: never });
