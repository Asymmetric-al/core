"use client";

import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { createContext, useContext, useState } from "react";

import type { FormState } from "payload";
import type { ReactNode } from "react";

export type RecordedText = {
  readonly fields: FormState;
  readonly isSending: boolean;
  readonly savedAt: string | null;
};

type SavedTexts = {
  readonly read: (key: string) => RecordedText | null;
  readonly remember: (key: string, text: RecordedText) => void;
};

const TEXTS_KEPT = budgetLimit("save.cachedTexts");

const SavedTextsContext = createContext<SavedTexts>({
  read: () => null,
  remember: () => undefined,
});

function createSavedTexts(): SavedTexts {
  let texts: readonly (readonly [string, RecordedText])[] = [];

  return {
    read: (key) => texts.find(([known]) => known === key)?.[1] ?? null,
    remember: (key, text) => {
      texts = [
        [key, text] as const,
        ...texts.filter(([known]) => known !== key),
      ].slice(0, TEXTS_KEPT);
    },
  };
}

export const useSavedTexts = () => useContext(SavedTextsContext);

export function WebStudioSavedTexts({ children }: { children: ReactNode }) {
  const [texts] = useState(createSavedTexts);

  return (
    <SavedTextsContext.Provider value={texts}>
      {children}
    </SavedTextsContext.Provider>
  );
}
