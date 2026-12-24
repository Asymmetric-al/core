import type { ConnectResult } from "@asym/api/admin/accounting/connection-answer";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { AlertCircle } from "lucide-react";
import { useEffect, useRef } from "react";
import type { ComponentProps, ReactNode } from "react";

import { NOT_LOADED, resultWords } from "./connection-words";

export function Problem({
  title,
  children,
  ...props
}: {
  title: string;
  children: ReactNode;
} & Pick<ComponentProps<typeof Alert>, "ref" | "tabIndex">) {
  return (
    <Alert variant="destructive" {...props}>
      <AlertCircle aria-hidden="true" />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}

export function ReturnNotice({ result }: { result: ConnectResult }) {
  const notice = useRef<HTMLDivElement>(null);
  const words = resultWords(result, NOT_LOADED);

  useEffect(() => {
    notice.current?.focus();
  }, []);

  return words ? (
    <Problem ref={notice} tabIndex={-1} title={words.title}>
      {words.description}
    </Problem>
  ) : null;
}
