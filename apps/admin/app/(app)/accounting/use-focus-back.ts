import { useEffect, useRef } from "react";

export function useFocusBack(pending: boolean) {
  const submitButton = useRef<HTMLButtonElement>(null);
  const wasPending = useRef(false);

  useEffect(() => {
    if (
      wasPending.current &&
      !pending &&
      document.activeElement === document.body
    ) {
      submitButton.current?.focus();
    }

    wasPending.current = pending;
  }, [pending]);

  return submitButton;
}
