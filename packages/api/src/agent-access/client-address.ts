import { normalizeDomainHost } from "../domains/host-validator";

const MAX_LENGTH = 2048;

export interface ClientAddress {
  clientId: string;
  host: string;
  path: string;
}

export function parseClientAddress(clientId: string): ClientAddress | null {
  if (clientId.length > MAX_LENGTH || !URL.canParse(clientId)) {
    return null;
  }

  const url = new URL(clientId);
  const host = normalizeDomainHost(url.hostname);

  if (
    url.href !== clientId ||
    url.protocol !== "https:" ||
    url.port !== "" ||
    url.username !== "" ||
    url.password !== "" ||
    clientId.includes("#") ||
    url.pathname === "/" ||
    !host.ok ||
    host.host !== url.hostname
  ) {
    return null;
  }

  return { clientId, host: host.host, path: `${url.pathname}${url.search}` };
}
