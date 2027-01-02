import { useEffect, useState } from "react";

const SEARCH_WAIT_MS = 300;

export function useValueSearch(initial = "") {
  const [typed, setTyped] = useState(initial);
  const [search, setSearch] = useState(initial);

  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(typed.replaceAll(/\p{Surrogate}/gu, "").trim());
    }, SEARCH_WAIT_MS);

    return () => {
      clearTimeout(timer);
    };
  }, [typed]);

  return { typed, search, setTyped };
}
