import { cache } from "react";

import type { AssignmentReader, AssignmentRow } from "./types";

interface RenderRead {
  rows: Promise<readonly AssignmentRow[]> | null;
}

const readOfRender = cache((_accessToken: string): RenderRead => ({
  rows: null,
}));

export function shareReadInRender(
  reader: AssignmentReader,
  accessToken: string | null,
): AssignmentReader {
  if (!accessToken) {
    return reader;
  }

  return {
    async listActiveAssignments() {
      const read = readOfRender(accessToken);
      read.rows ??= reader.listActiveAssignments();

      return await read.rows;
    },
  };
}
