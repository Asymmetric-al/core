"use client";

import { TenantLink, useTenantHref } from "@asym/auth/tenant-navigation";
import { withAppBasePath } from "@asym/database/document-reload";
import { buttonVariants } from "@asym/ui/components/shadcn/button";
import { cn } from "@asym/ui/lib/utils";
import { useEffect, useState } from "react";

import { SUPPORT_FRAGMENT } from "./support-fragment-scroll";

const MISSIONARIES_PATH = "/missionaries";

function isListedPage(answer: Response) {
  const robots = answer.headers.get("x-robots-tag") ?? "";

  return answer.ok && !robots.includes("noindex");
}

export function MissionariesLink() {
  const toHref = useTenantHref();
  const address = withAppBasePath(toHref(MISSIONARIES_PATH));
  const [listed, setListed] = useState(false);

  useEffect(() => {
    let visit = new AbortController();

    const askWhenVisited = () => {
      visit.abort();
      visit = new AbortController();

      if (window.location.hash !== SUPPORT_FRAGMENT) {
        return;
      }

      const { signal } = visit;

      const show = (answer: boolean) => {
        if (!signal.aborted) {
          setListed(answer);
        }
      };

      fetch(address, { method: "HEAD", cache: "no-store", signal })
        .then(isListedPage)
        .then(show)
        .catch(() => show(false));
    };

    askWhenVisited();
    window.addEventListener("hashchange", askWhenVisited);

    return () => {
      window.removeEventListener("hashchange", askWhenVisited);
      visit.abort();
    };
  }, [address]);

  return listed ? (
    <TenantLink
      href={MISSIONARIES_PATH}
      className={cn(buttonVariants({ variant: "outline" }), "mt-6")}
    >
      Meet our missionaries
    </TenantLink>
  ) : null;
}
