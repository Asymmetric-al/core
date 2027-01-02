import { readImport } from "./import-api";

export type ImportRead = Awaited<ReturnType<typeof readInTurn>>;

let asked = 0;

export const nextTurn = () => asked + 1;

export async function readInTurn(importId: string, signal: AbortSignal) {
  asked += 1;
  const turn = asked;

  return { turn, view: await readImport(importId, signal) };
}
