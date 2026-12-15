"use client";

import { useQuery } from "@tanstack/react-query";

import type { ImportApi, Status } from "../types/imports";

export class ImportRequestError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ImportRequestError";
    this.status = status;
  }
}

const notBuilt = () =>
  Promise.reject(new Error("The import client is not built yet."));

export const importApi = {} as ImportApi;

export function putImportFile(_signedUrl: string, _file: Blob): Promise<void> {
  return notBuilt();
}

export function importBatchIsActive(_status: Status): boolean {
  return false;
}

export function useImportBatch(
  batchId: string | null,
  _options: { pollMs?: number } = {},
) {
  return useQuery<Status>({
    queryKey: ["admin", "crm", "imports", batchId],
    queryFn: notBuilt,
    enabled: false,
  });
}
