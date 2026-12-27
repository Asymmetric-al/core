import { useRef } from "react";

export function useSingleFlight() {
  const running = useRef(false);

  const settle = () => {
    running.current = false;
  };

  const start = (send: () => void) => {
    if (running.current) {
      return;
    }

    running.current = true;

    try {
      send();
    } catch (error) {
      settle();
      throw error;
    }
  };

  return { start, settle };
}
