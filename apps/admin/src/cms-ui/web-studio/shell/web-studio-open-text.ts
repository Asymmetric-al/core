import { z } from "zod";

import type { Data } from "payload";

type ReadText = () => Data;

const PERSON_ACTS = [
  "beforeinput",
  "change",
  "cut",
  "drop",
  "input",
  "keydown",
  "paste",
  "pointerdown",
] as const;

const readers = new Map<string, readonly ReadText[]>();
let lastActAt = 0;

function noteAct() {
  lastActAt = Date.now();
}

export const hasPersonActedSince = (time: number): boolean => lastActAt >= time;

export function openText(key: string, read: ReadText): () => void {
  readers.set(key, [...(readers.get(key) ?? []), read]);

  for (const act of PERSON_ACTS) {
    window.addEventListener(act, noteAct, { capture: true, passive: true });
  }

  return () => {
    const others = (readers.get(key) ?? []).filter((other) => other !== read);

    if (others.length > 0) {
      readers.set(key, others);

      return;
    }

    readers.delete(key);

    if (readers.size === 0) {
      for (const act of PERSON_ACTS) {
        window.removeEventListener(act, noteAct, { capture: true });
      }
    }
  };
}

export const hasOpenText = (key: string): boolean => readers.has(key);

const sentTextSchema = z.looseObject({});

export const comparableText = (data: Data): string =>
  JSON.stringify({ ...data, _status: undefined, updatedAt: undefined });

export const comparableSentText = (sentText: string): string =>
  comparableText(sentTextSchema.parse(JSON.parse(sentText)));

export function isTextUnsent(key: string, sentText: string | null): boolean {
  const read = readers.get(key)?.at(-1);

  return (
    read !== undefined &&
    sentText !== null &&
    comparableText(read()) !== comparableSentText(sentText)
  );
}
