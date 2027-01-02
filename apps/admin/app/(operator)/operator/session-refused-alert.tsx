"use client";

import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";

export function SessionRefusedAlert({
  onCheckSession,
}: {
  onCheckSession: () => void;
}) {
  return (
    <Alert variant="destructive">
      <AlertDescription>
        <p>
          Core refused this. Your operator session isn’t verified with a second
          factor any more, or you are no longer an operator.
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onCheckSession}
        >
          Check my session
        </Button>
      </AlertDescription>
    </Alert>
  );
}
