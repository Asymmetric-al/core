"use client";

import { useCallback, useEffect, useState } from "react";

import {
  signOutClientSession,
  subscribeToClientAuthState,
} from "./client-session";
import type { ClientAuthState } from "./client-session";

export function useAuth() {
  const [state, setState] = useState<ClientAuthState>({
    user: null,
    profile: null,
    loading: true,
  });

  const [readFailed, setReadFailed] = useState(false);

  useEffect(
    () => subscribeToClientAuthState(setState, { onReadFailed: setReadFailed }),
    [],
  );

  const signOut = useCallback(async () => {
    await signOutClientSession();
  }, []);

  return { ...state, readFailed, signOut };
}
