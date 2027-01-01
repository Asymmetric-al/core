import { useEffect, useState } from "react";

const TYPING_PAUSE_MS = 500;

export function SpokenTotal({ text }: { text: string }) {
  const [said, setSaid] = useState({ settled: text, spoken: "" });

  useEffect(() => {
    const pause = window.setTimeout(
      () =>
        setSaid((before) =>
          before.settled === text ? before : { settled: text, spoken: text },
        ),
      TYPING_PAUSE_MS,
    );

    return () => window.clearTimeout(pause);
  }, [text]);

  return (
    <p aria-live="polite" className="sr-only">
      {said.spoken}
    </p>
  );
}
