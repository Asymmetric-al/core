"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";

export function UnconfirmedSave({ onReadAgain }: { onReadAgain: () => void }) {
  return (
    <Alert variant="warning" role="status">
      <AlertTitle>Your change isn’t confirmed</AlertTitle>
      <AlertDescription>
        <p>
          It may have been saved. Check what is stored before you change
          anything else here.
        </p>
        <Button type="button" variant="outline" size="sm" onClick={onReadAgain}>
          Read again
        </Button>
      </AlertDescription>
    </Alert>
  );
}
