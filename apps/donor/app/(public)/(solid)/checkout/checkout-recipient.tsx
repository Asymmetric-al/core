import { Button } from "@asym/ui/components/shadcn/button";
import { useEffect, useRef, useState } from "react";

import { CHECKOUT_WORDS } from "./checkout-words";

export const RECIPIENT_DEADLINE_MS = 10_000;

export type RecipientReading = "reading" | "unread" | null;

export function useRecipient<Answer>(
  ask: (signal: AbortSignal) => Promise<Answer>,
  take: (answer: Answer) => boolean,
) {
  const [reading, setReading] = useState<RecipientReading>(null);
  const question = useRef<AbortController | null>(null);
  useEffect(() => () => question.current?.abort(), []);

  const readAgain = () => {
    question.current?.abort();
    const asked = new AbortController();
    question.current = asked;

    const unread = () => {
      if (!asked.signal.aborted) {
        asked.abort();
        setReading("unread");
      }
    };

    const deadline = setTimeout(unread, RECIPIENT_DEADLINE_MS);
    asked.signal.addEventListener("abort", () => clearTimeout(deadline));
    setReading("reading");
    ask(asked.signal)
      .then((answer) => {
        if (!asked.signal.aborted) {
          clearTimeout(deadline);
          setReading(take(answer) ? null : "unread");
        }

        return null;
      })
      .catch(unread);
  };

  return { reading, readAgain };
}

export function RecipientNotice(props: {
  reading: RecipientReading;
  onReadAgain: () => void;
}) {
  if (!props.reading) {
    return null;
  }

  if (props.reading === "reading") {
    return (
      <p className="mt-3 text-sm text-muted-foreground">
        {CHECKOUT_WORDS.readingRecipient}
      </p>
    );
  }

  return (
    <div className="mt-3 flex flex-col items-start gap-3">
      <p className="text-sm">{CHECKOUT_WORDS.recipientUnread}</p>
      <Button
        type="button"
        variant="outline"
        size="multiline"
        onClick={props.onReadAgain}
      >
        {CHECKOUT_WORDS.readRecipientAgain}
      </Button>
    </div>
  );
}
