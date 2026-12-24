import type { ConnectResult } from "@asym/api/admin/accounting/connection-answer";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { AlertCircle } from "lucide-react";
import { useEffect, useId, useRef } from "react";
import type { ReactNode } from "react";

import { NOT_LOADED, resultWords } from "./connection-words";

export function Problem({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <Alert variant="destructive">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}

export function ReturnNotice({ result }: { result: ConnectResult }) {
  const notice = useRef<HTMLDivElement>(null);
  const id = useId();
  const words = resultWords(result, NOT_LOADED);

  useEffect(() => {
    notice.current?.focus();
  }, []);

  return words ? (
    <Alert
      ref={notice}
      tabIndex={-1}
      role="group"
      variant="destructive"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-description`}
    >
      <AlertCircle aria-hidden="true" />
      <AlertTitle id={`${id}-title`}>{words.title}</AlertTitle>
      <AlertDescription id={`${id}-description`}>
        {words.description}
      </AlertDescription>
    </Alert>
  ) : null;
}
