import {
  usePathname as useWorkspacePathname,
  useRouter as useWorkspaceRouter,
} from "./workspace-navigation-stub";

export function usePathname() {
  const pathname = useWorkspacePathname();

  return new URLSearchParams(location.search).has("workspace")
    ? pathname
    : null;
}

export function useRouter() {
  return useWorkspaceRouter();
}
