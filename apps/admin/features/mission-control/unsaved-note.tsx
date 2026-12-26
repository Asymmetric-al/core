"use client";

import { registerUnsavedWork } from "@asym/database/unsaved-work";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import { useEffect } from "react";

export function UnsavedNote({
  text,
  reason,
  onDismiss,
}: {
  text: string;
  reason: string;
  onDismiss: () => void;
}) {
  useEffect(() => registerUnsavedWork(() => true), []);

  return (
    <Alert variant="warning">
      <AlertTitle>Your text is still here</AlertTitle>
      <AlertDescription>
        <p>{reason}</p>
        <p>Copy it if you need it. It is gone when you leave this page.</p>
        <Textarea
          aria-label="Your unsaved text"
          readOnly
          rows={4}
          value={text}
        />
        <Button variant="outline" size="sm" onClick={onDismiss}>
          Dismiss my text
        </Button>
      </AlertDescription>
    </Alert>
  );
}
