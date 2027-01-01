import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import type { ReactNode, Ref } from "react";

export function ReceivingLink({
  href,
  children,
}: {
  href: string;
  children: ReactNode;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="underline underline-offset-4 hover:text-primary"
    >
      {children}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

export function ReceivingProblem({
  text,
  ref,
}: {
  text: string | null;
  ref?: Ref<HTMLDivElement>;
}) {
  return text === null ? null : (
    <Alert variant="destructive" ref={ref} tabIndex={-1}>
      <AlertDescription>
        <p className="wrap-anywhere">{text}</p>
      </AlertDescription>
    </Alert>
  );
}

export function KeyHint({ hint }: { hint: string }) {
  return (
    <>
      <span aria-hidden="true">********{hint}</span>
      <span className="sr-only">ends in {hint}</span>
    </>
  );
}
