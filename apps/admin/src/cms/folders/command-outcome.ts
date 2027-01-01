import type { JsonBodyObject } from "../../../lib/value-guards";

export const FOLDER_NOT_FOUND = "That folder isn’t available on this website.";
export const SITE_NOT_FOUND = "That website isn’t available.";

export type FolderCommandResult = {
  status: number;
  body: JsonBodyObject;
};

export type FolderActionLog = {
  action: "create" | "rename" | "move_folder" | "move_items" | "remove";
  siteId: string;
  folderId: string | null;
  fromParentId: string | null;
  toParentId: string | null;
  itemCount: number;
  childFolderCount: number;
  revision: number | null;
};

export type FolderCommandRefusal = {
  commit: false;
  response: FolderCommandResult;
};

export type FolderCommandOutcome =
  | FolderCommandRefusal
  | { commit: true; response: FolderCommandResult; log: FolderActionLog };

export type FolderCommandScope = {
  generation: string;
  tenant: string;
  siteId: string;
  actorId: string;
  requestKey: string;
  digest: string;
  savedAt: string;
};

export function refuseCommand(
  status: number,
  body: { code: string; error: string } & JsonBodyObject,
): FolderCommandRefusal {
  return { commit: false, response: { status, body } };
}

export class FolderWriteConflictError extends Error {
  readonly response: FolderCommandResult;

  constructor({ response }: FolderCommandRefusal) {
    super("A folder or page changed between the check and the write.");
    this.name = "FolderWriteConflictError";
    this.response = response;
  }
}

export function requireChangedRows(
  changed: number,
  expected: number,
  otherwise: FolderCommandRefusal,
) {
  if (changed !== expected) {
    throw new FolderWriteConflictError(otherwise);
  }
}
