"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { useEffect, useId, useRef } from "react";

export function CheckoutRepeatPrompt(props: {
  title: string;
  text: string;
  confirm: string;
  stop: string;
  confirmReady: boolean;
  busy: boolean;
  onConfirm: () => void;
  onStop: () => void;
}) {
  const titleId = useId();
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    const node = panel.current;
    if (!node) return;
    node.focus();
    node.scrollIntoView?.({ block: "nearest" });
  }, []);
  return (
    <section
      ref={panel}
      role="region"
      aria-labelledby={titleId}
      tabIndex={-1}
      aria-busy={props.busy}
      className="scroll-mt-28 outline-none"
    >
      <Alert variant="default" role="none">
        <AlertTitle id={titleId}>{props.title}</AlertTitle>
        <AlertDescription>{props.text}</AlertDescription>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <Button
            type="button"
            onClick={props.onConfirm}
            disabled={!props.confirmReady}
            aria-disabled={props.busy || undefined}
            aria-busy={props.busy}
          >
            {props.confirm}
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={props.onStop}
            disabled={props.busy}
          >
            {props.stop}
          </Button>
        </div>
      </Alert>
    </section>
  );
}
