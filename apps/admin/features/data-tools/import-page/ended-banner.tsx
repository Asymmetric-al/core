import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import {
  ENDED_TITLES,
  FILING_ACCESS_LOST,
  FILING_UNFINISHED,
  FILING_WORDS,
  PAGE_WORDS,
  RESULT_WORDS,
} from "@asym/api/admin/imports-migration/import-words";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { useEffect, useId, useRef, useState } from "react";

import { LOOKS } from "./status-badge";

import { runDetached } from "@/lib/detached";

type Code = ImportAnswer["status"]["code"];

export const isEnded = (code: Code): code is keyof typeof ENDED_TITLES =>
  Object.hasOwn(ENDED_TITLES, code);

function nextOf({ status, notice, rowsUnsure }: ImportAnswer): string | null {
  if (status.code === "needs_attention" && rowsUnsure !== true) {
    return RESULT_WORDS.someRows;
  }

  if (notice !== null) {
    return null;
  }

  return status.code === "done"
    ? RESULT_WORDS.nothingLeft
    : RESULT_WORDS.seeResults;
}

function wordsAfterLook(view: ImportAnswer | undefined) {
  if (view === undefined) {
    return PAGE_WORDS.notRefreshed;
  }

  return view.filing === true
    ? FILING_WORDS
    : ([FILING_ACCESS_LOST, FILING_UNFINISHED].find((words) =>
        view.notice?.includes(words),
      ) ?? RESULT_WORDS.duplicatesListed);
}

export function EndedBanner({
  view,
  lookAgain,
}: {
  view: ImportAnswer;
  lookAgain: () => Promise<ImportAnswer | undefined>;
}) {
  const id = useId();
  const banner = useRef<HTMLDivElement>(null);
  const announce = useStatusAnnouncer();
  const [looking, setLooking] = useState(false);
  const looked = useRef(false);
  const filing = view.filing === true;
  const { code } = view.status;

  useEffect(() => {
    if (!filing && looked.current) {
      looked.current = false;

      if (document.activeElement === document.body) {
        banner.current?.focus();
      }
    }
  }, [filing]);

  if (!isEnded(code)) {
    return null;
  }

  const { variant, icon: Icon } = LOOKS[code];
  const next = nextOf(view);

  const look = async () => {
    looked.current = true;
    setLooking(true);
    const found = await lookAgain();
    setLooking(false);
    announce("");
    announce(wordsAfterLook(found));
  };

  return (
    <Alert
      ref={banner}
      role="group"
      aria-labelledby={id}
      tabIndex={-1}
      variant={variant}
      className="max-w-2xl outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <Icon aria-hidden="true" />
      <AlertTitle id={id} className="line-clamp-none">
        {ENDED_TITLES[code]}
      </AlertTitle>
      <AlertDescription>
        {view.notice === null ? null : <p>{view.notice}</p>}
        {next === null ? null : <p>{next}</p>}
        {filing ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mt-2"
            aria-disabled={looking ? true : undefined}
            onClick={() => {
              if (!looking) {
                runDetached(look());
              }
            }}
          >
            {RESULT_WORDS.lookAgain}
          </Button>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}
