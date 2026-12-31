import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { AlertCircle } from "lucide-react";
import type { RefObject } from "react";

export function ReadProblem({
  title,
  description,
  warning = false,
  ref,
}: {
  title: string;
  description: string;
  warning?: boolean;
  ref?: RefObject<HTMLDivElement | null>;
}) {
  return (
    <Alert
      ref={ref}
      tabIndex={ref ? -1 : undefined}
      variant={warning ? "warning" : "destructive"}
    >
      <AlertCircle aria-hidden="true" />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>{description}</AlertDescription>
    </Alert>
  );
}
