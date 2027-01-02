"use client";

import type { NamedFact } from "@asym/api/admin/accounting/named-facts";
import { Button } from "@asym/ui/components/shadcn/button";
import { useOwnApiDownload } from "@asym/ui/hooks";

import { runDetached } from "../_lib/route-guards";
import { FILES_NOT_SCANNED } from "./bank-words";
import { NOT_ALLOWED } from "./books-words";
import { Fact } from "./fact";
import { useDayName } from "./moment";
import { ACT_WORDS, namedGiftWords } from "./named-entries-words";
import { openingFilePath } from "./opening-api";

const DOWNLOAD_FAILURES = {
  403: NOT_ALLOWED,
};

export function NamedFacts({
  named: { act, given, valued, file, gifts },
  takesBack = false,
  mayOpenFile,
}: {
  named: NamedFact;
  takesBack?: boolean;
  mayOpenFile?: boolean;
}) {
  const dayName = useDayName();
  const { download, buttonProps } = useOwnApiDownload();

  return (
    <>
      <Fact term={takesBack ? "What it takes back" : "What it records"}>
        {ACT_WORDS[act].records}
      </Fact>
      {given ? <Fact term="What was given">{given}</Fact> : null}
      {valued ? <Fact term="How its value was found">{valued}</Fact> : null}
      {gifts.length > 0 ? (
        <Fact term={gifts.length === 1 ? "Gift" : "Gifts"}>
          <ul className="flex flex-col gap-0.5">
            {gifts.map((gift) => (
              <li key={`${gift.giftId}-${gift.openingLine}`}>
                {namedGiftWords(gift, dayName)}
              </li>
            ))}
          </ul>
        </Fact>
      ) : null}
      {file ? (
        <Fact term="File">
          {mayOpenFile ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                runDetached(
                  download(openingFilePath(file.fileId), {
                    fileName: "entry-evidence",
                    failures: DOWNLOAD_FAILURES,
                  }),
                )
              }
              {...buttonProps}
            >
              Download file
            </Button>
          ) : (
            <>
              A file is attached.
              {mayOpenFile === false
                ? " Finance staff and administrators can open it under Entries."
                : null}
            </>
          )}
          {mayOpenFile ? (
            <p className="text-sm text-muted-foreground">{FILES_NOT_SCANNED}</p>
          ) : null}
        </Fact>
      ) : null}
    </>
  );
}
