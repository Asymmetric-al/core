import type { Capability } from "@asym/auth/context";
import type { Database } from "@asym/database/types";

import type { FileContentType } from "./content-type";

type CommandName = keyof Database["public"]["Functions"];

export interface FileKindRule {
  readonly bucket: string;
  readonly addBy: readonly Capability[];
  readonly readBy: readonly Capability[];
  readonly holdBy: readonly Capability[];
  readonly retentionClass: string;
  readonly maxBytes: number;
  readonly contentTypes: readonly FileContentType[];
  readonly commands: {
    readonly start: CommandName;
    readonly pending: CommandName;
    readonly open: CommandName;
  };
}

export const FILE_KINDS = {} as const satisfies Readonly<
  Record<string, FileKindRule>
>;

export type FileKind = keyof typeof FILE_KINDS;

export function fileKindRule(kind: FileKind): FileKindRule {
  if (!Object.hasOwn(FILE_KINDS, kind)) {
    throw new Error("Core knows no such kind of private file.");
  }

  return FILE_KINDS[kind];
}
