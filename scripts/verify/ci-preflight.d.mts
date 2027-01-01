import type { ChildProcess, SpawnOptions } from "node:child_process";

type Profile = "fast" | "full";

type Environment = Record<string, string>;

type Sink = { write: (chunk: Uint8Array) => boolean };

interface Stage {
  id: string;
  script?: string;
  env?: Environment;
  runs?: { command?: string; args: string[]; env?: Environment }[];
  skip?: string;
}

export declare const FULL_PASS_LINE: "==> PASS ci:preflight";

export declare function touchesInputs(
  changedFiles: readonly string[],
  inputs: readonly (string | RegExp)[],
): boolean;

export declare function formatChunks(
  files: readonly string[],
  limit?: number,
): string[][];

export declare function changedUiWorkspaces(
  changedFiles: readonly string[],
  workspaces?: readonly string[],
): string[];

export declare function getFastStages(options: {
  changedFiles: readonly string[] | null;
  root?: string;
  exists?: (file: string) => boolean;
  typecheckPilot?: boolean;
  affectedBase?: string;
}): Stage[];

export declare function getPreflightStages(options?: {
  full?: boolean;
  branch?: string;
  changedFiles?: readonly string[] | null;
}): (Stage & { script: string })[];

export declare function parsePreflightArgs(argv: readonly string[]): {
  profile: Profile;
  full: boolean;
  only: string | null;
};

export declare function selectStages<T extends Stage>(
  selected: T[],
  only: string | null,
): T[];

export declare function rerunCommand(
  stage: Stage,
  profile: Profile,
  full?: boolean,
): string;

export declare function failureLines(options: {
  stage: Stage;
  profile: Profile;
  full?: boolean;
  exit: number | null;
  error?: string;
  tail: string;
}): string[];

export declare function completionLines(options: {
  profile: Profile;
  ran: number;
  skipped?: number;
  seconds: number;
  only?: string | null;
  onlySkipped?: Stage;
}): string[];

export declare function stagePassLine(id: string, milliseconds: number): string;

export declare function runTeed(
  args: readonly string[],
  env: Record<string, string | undefined>,
  options?: {
    command?: string;
    spawnProcess?: (
      command: string,
      args: readonly string[],
      options: SpawnOptions,
    ) => ChildProcess;
    stdout?: Sink;
    stderr?: Sink;
    exitDrainIdleMs?: number;
    exitDrainMaxMs?: number;
  },
): Promise<{ status: number | null; tail: string; error?: string }>;
