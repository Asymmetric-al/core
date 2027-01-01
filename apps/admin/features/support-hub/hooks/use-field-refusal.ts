"use client";

import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { focusOn } from "@asym/ui/hooks";
import { useEffect, useRef } from "react";

export function useFieldRefusal(refusal: string | undefined) {
  const announce = useStatusAnnouncer();
  const form = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (refusal === undefined) {
      return;
    }

    if (form.current?.contains(document.activeElement)) {
      focusOn(form.current.querySelector('[aria-invalid="true"]'));
    } else {
      announce(refusal);
    }
  }, [announce, refusal]);

  return form;
}
