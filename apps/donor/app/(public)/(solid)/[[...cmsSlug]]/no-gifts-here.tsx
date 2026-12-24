"use client";

import { cn } from "@asym/ui/lib/utils";
import { useEffect, useState } from "react";

import { MissionariesLink } from "./missionaries-link";
import {
  SUPPORT_FRAGMENT,
  SupportFragmentScroll,
} from "./support-fragment-scroll";

export function NoGiftsHere() {
  const [asked, setAsked] = useState(false);

  useEffect(() => {
    const readAddress = () => {
      setAsked(window.location.hash === SUPPORT_FRAGMENT);
    };

    readAddress();
    window.addEventListener("hashchange", readAddress);

    return () => window.removeEventListener("hashchange", readAddress);
  }, []);

  return (
    <div aria-live="polite">
      <section
        aria-labelledby="support-our-ministry-heading"
        className={cn(
          "border-t border-border bg-background py-16",
          !asked && "hidden group-target:block",
        )}
      >
        {asked ? <SupportFragmentScroll /> : null}
        <div className="container mx-auto max-w-5xl px-6">
          <h2
            id="support-our-ministry-heading"
            className="text-3xl font-semibold tracking-tight text-foreground text-balance"
          >
            Support our ministry
          </h2>
          <p className="mt-3 max-w-2xl text-muted-foreground text-pretty">
            Gifts to the organization can’t be made here right now.
          </p>
          <MissionariesLink />
        </div>
      </section>
    </div>
  );
}
