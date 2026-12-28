"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";
import { ArrowLeft, ArrowRightLeft } from "lucide-react";
import { useEffect, useRef } from "react";

export function ConversationTransferred({ onClose }: { onClose: () => void }) {
  const notice = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (
        document.activeElement === null ||
        document.activeElement === document.body
      ) {
        notice.current?.focus();
      }
    });

    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <Empty className="h-full">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <ArrowRightLeft aria-hidden="true" />
        </EmptyMedia>
        <EmptyTitle>
          <h2 ref={notice} tabIndex={-1} className="outline-none">
            This conversation was transferred
          </h2>
        </EmptyTitle>
        <EmptyDescription>
          It is no longer in Support, and there is nothing more to do here.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button type="button" variant="outline" size="sm" onClick={onClose}>
          <ArrowLeft aria-hidden="true" />
          Back to inbox
        </Button>
      </EmptyContent>
    </Empty>
  );
}
