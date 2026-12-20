import { AsyncLocalStorage } from "node:async_hooks";
import { getAuthContext } from "@asym/auth/context";
import { supportHubAdapter } from "./adapter";
import type { SupportHubAdapter } from "./adapter";

interface SupportRouteServices {
  readAuth: typeof getAuthContext;
  adapter: SupportHubAdapter;
}

const defaults: SupportRouteServices = {
  readAuth: getAuthContext,
  adapter: supportHubAdapter,
};

const services = new AsyncLocalStorage<SupportRouteServices>();

export function supportRouteServices() {
  return services.getStore() ?? defaults;
}

export function runWithSupportRouteServices<T>(
  resources: SupportRouteServices,
  run: () => T,
) {
  return services.run(resources, run);
}
