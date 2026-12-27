"use client";

import {
  signOutClientSession,
  subscribeToClientAuthState,
} from "@asym/auth/client-session";
import { retireDocumentScope } from "@asym/database/document-scope";
import type { GrantedDestination } from "@asym/config/granted-destination";
import { runtimeEnvFlags } from "@asym/env";
import {
  createContext,
  use,
  useCallback,
  useReducer,
  useEffect,
  useMemo,
  useRef,
} from "react";
import type { ReactNode } from "react";

import type { MCBootstrapState } from "./bootstrap";
import { ROLE_LABELS } from "./roles";

import type { Role, User, Tenant } from "./types";

interface MCContextValue {
  user: User | null;
  tenant: Tenant | null;
  role: Role;
  capabilities: readonly string[];
  granted: readonly GrantedDestination[];
  hasCapability: (capability: string) => boolean;
  canManageMembers: boolean;
  currentMembershipId: string | null;
  setRole: (role: Role) => void;
  isDevMode: boolean;
  sidebarCollapsed: boolean;
  setSidebarCollapsed: (collapsed: boolean) => void;
  loading: boolean;
  signOut: () => Promise<void>;
}

type MCState = {
  user: User | null;
  tenant: Tenant | null;
  role: Role;
  capabilities: readonly string[];
  granted: readonly GrantedDestination[];
  canManageMembers: boolean;
  currentMembershipId: string | null;
  sidebarCollapsed: boolean;
  loading: boolean;
};

const MCContext = createContext<MCContextValue | null>(null);

const INITIAL_MC_STATE: MCState = {
  user: null,
  // No tenant until the server bootstrap provides one; never a placeholder
  // id that could be sent to Eve as the signed-in organization.
  tenant: null,
  role: "admin",
  capabilities: [],
  granted: [],
  canManageMembers: true,
  currentMembershipId: null,
  sidebarCollapsed: false,
  loading: false,
};

type MCAction =
  | { type: "setRole"; role: Role }
  | { type: "setSidebarCollapsed"; collapsed: boolean }
  | { type: "setSignedOut"; clearCapabilities: boolean }
  | { type: "setLoadingComplete" };

function createInitialMCState(initialState?: MCBootstrapState | null): MCState {
  if (!initialState) {
    return INITIAL_MC_STATE;
  }

  return {
    user: initialState.user,
    tenant: initialState.tenant ?? null,
    role: initialState.role,
    capabilities: [...initialState.capabilities],
    granted: initialState.granted ?? [],
    canManageMembers:
      initialState.canManageMembers ?? initialState.role === "admin",
    currentMembershipId: initialState.currentMembershipId ?? null,
    sidebarCollapsed: false,
    loading: false,
  };
}

function mcReducer(state: MCState, action: MCAction): MCState {
  switch (action.type) {
    case "setRole": {
      return {
        ...state,
        role: action.role,
        canManageMembers: action.role === "admin",
      };
    }

    case "setSidebarCollapsed": {
      return { ...state, sidebarCollapsed: action.collapsed };
    }

    case "setSignedOut": {
      return {
        ...state,
        user: null,
        role: "admin",
        capabilities: action.clearCapabilities ? [] : state.capabilities,
        granted: action.clearCapabilities ? [] : state.granted,
        canManageMembers: action.clearCapabilities
          ? false
          : state.canManageMembers,
        currentMembershipId: action.clearCapabilities
          ? null
          : state.currentMembershipId,
        loading: false,
      };
    }

    case "setLoadingComplete": {
      return { ...state, loading: false };
    }

    default: {
      return state;
    }
  }
}

export function MCProvider({
  children,
  initialState,
}: {
  children: ReactNode;
  initialState?: MCBootstrapState | null;
}) {
  const [state, dispatch] = useReducer(
    mcReducer,
    initialState,
    createInitialMCState,
  );

  const {
    user,
    tenant,
    role,
    capabilities,
    granted,
    canManageMembers,
    currentMembershipId,
    sidebarCollapsed,
    loading,
  } = state;

  const isDevMode = runtimeEnvFlags.NODE_ENV === "development";
  const currentUserRef = useRef(user);
  const hadBrowserSessionRef = useRef(false);

  const hasCapability = useCallback(
    (capability: string) => capabilities.includes(capability),
    [capabilities],
  );

  useEffect(() => {
    currentUserRef.current = user;
  }, [user]);

  const setRole = useCallback((nextRole: Role) => {
    dispatch({ type: "setRole", role: nextRole });
  }, []);

  const setSidebarCollapsed = useCallback((collapsed: boolean) => {
    dispatch({ type: "setSidebarCollapsed", collapsed });
  }, []);

  const applySignedOutState = useCallback((clearCapabilities: boolean) => {
    dispatch({ type: "setSignedOut", clearCapabilities });
  }, []);

  const markLoadingComplete = useCallback(() => {
    dispatch({ type: "setLoadingComplete" });
  }, []);

  useEffect(
    () =>
      subscribeToClientAuthState(
        ({ user: sessionUser }) => {
          if (!sessionUser) {
            applySignedOutState(hadBrowserSessionRef.current);

            return;
          }

          hadBrowserSessionRef.current = true;

          // Another person's session in this document: never show the first
          // person as signed in. The document's scope retires and the page
          // reloads once, where the proxy decides (plan 5.2; AL-2675, JB1).
          const bootstrapUser = currentUserRef.current;

          if (bootstrapUser && bootstrapUser.id !== sessionUser.id) {
            applySignedOutState(true);
            retireDocumentScope();

            return;
          }

          if (!currentUserRef.current) {
            markLoadingComplete();
          }
        },
        { includeProfile: false, keepStateWhenUnread: true },
      ),
    [applySignedOutState, markLoadingComplete],
  );

  const signOut = useCallback(async () => {
    await signOutClientSession();
  }, []);

  const value = useMemo<MCContextValue>(
    () => ({
      user,
      tenant,
      role,
      capabilities,
      granted,
      hasCapability,
      canManageMembers,
      currentMembershipId,
      setRole,
      isDevMode,
      sidebarCollapsed,
      setSidebarCollapsed,
      loading,
      signOut,
    }),
    [
      user,
      tenant,
      role,
      capabilities,
      granted,
      hasCapability,
      canManageMembers,
      currentMembershipId,
      setRole,
      isDevMode,
      sidebarCollapsed,
      setSidebarCollapsed,
      loading,
      signOut,
    ],
  );

  return <MCContext.Provider value={value}>{children}</MCContext.Provider>;
}

export function useMC() {
  const ctx = use(MCContext);

  if (!ctx) {
    throw new Error("useMC must be used within MCProvider");
  }

  return ctx;
}

export function useRole() {
  const { role, setRole, isDevMode } = useMC();

  return { role, setRole, isDevMode, roleLabel: ROLE_LABELS[role] };
}
