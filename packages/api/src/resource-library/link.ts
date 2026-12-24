import {
  matchesSuffix,
  NON_PUBLIC_DOMAIN_SUFFIXES,
  normalizeDomainHost,
} from "../domains/host-validator";

export function publicLink(text: string): string | null {
  const typed = text.trim();

  if (!URL.canParse(typed)) {
    return null;
  }

  const link = new URL(typed);

  if (
    link.protocol !== "https:" ||
    link.username ||
    link.password ||
    link.port
  ) {
    return null;
  }

  const named = normalizeDomainHost(link.hostname);

  if (
    !named.ok ||
    NON_PUBLIC_DOMAIN_SUFFIXES.some((suffix) =>
      matchesSuffix(named.host, suffix),
    )
  ) {
    return null;
  }

  link.hostname = named.host;

  return link.href;
}
