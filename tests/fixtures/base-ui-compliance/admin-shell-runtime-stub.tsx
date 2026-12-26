import React from "react";

export function usePathname() {
  return "/web-studio/templates";
}

export function useSearchParams() {
  return new URLSearchParams(location.search);
}

export function useRouter() {
  return { push: (href: string) => location.assign(href) };
}

export function useMC() {
  return {
    role: "admin",
    capabilities: [],
    user: { id: "fixture-admin" },
    tenant: { id: "fixture-tenant", name: "Fixture", slug: "fixture" },
  };
}

export function useAuth() {
  return { user: { email: "fixture@example.test" } };
}

const payloadConfig = {
  config: {
    serverURL: "",
    routes: { admin: "/admin", api: "/api" },
    admin: { routes: { account: "/account", logout: "/logout" } },
  },
};

export function useConfig() {
  return payloadConfig;
}

export const toast = {
  success: () => undefined,
  error: () => undefined,
  info: () => undefined,
};

const preferences = {
  getPreference: async () => undefined,
  setPreference: async () => undefined,
};

export function usePreferences() {
  return preferences;
}

const serverFunctions = {};

export function useServerFunctions() {
  return serverFunctions;
}

const modal = {
  closeModal: () => undefined,
  isModalOpen: () => false,
};

export function useModal() {
  return modal;
}

const translation = {
  t: (key: string) => key,
};

export function useTranslation() {
  return translation;
}

export function Link({ children, ...props }: React.ComponentProps<"a">) {
  return <a {...props}>{children}</a>;
}
