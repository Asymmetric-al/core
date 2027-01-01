"use client";

import { cn } from "@asym/ui/lib/utils";
import { useEffect, useReducer } from "react";

import { MissionariesLink } from "./missionaries-link";
import {
  SupportFragmentScroll,
  isSupportAsked,
} from "./support-fragment-scroll";

type Visit = { asked: boolean | null; isLate: boolean };

const readVisit = (visit: Visit, asked: boolean): Visit =>
  asked === visit.asked ? visit : { asked, isLate: visit.asked !== null };

export function NoGiftsHere() {
  const [{ asked, isLate }, setAsked] = useReducer(readVisit, {
    asked: null,
    isLate: false,
  });

  useEffect(() => {
    const readAddress = () => setAsked(isSupportAsked());

    const readRouterMove = () => queueMicrotask(readAddress);
    const { navigation } = window;

    readAddress();
    window.addEventListener("hashchange", readAddress);
    navigation?.addEventListener("currententrychange", readRouterMove);

    return () => {
      window.removeEventListener("hashchange", readAddress);
      navigation?.removeEventListener("currententrychange", readRouterMove);
    };
  }, []);

  return (
    <div aria-live="polite">
      <section
        aria-labelledby="support-our-ministry-heading"
        className={cn(
          "border-t border-border bg-background py-16",
          !asked && "hidden",
          asked === null && "group-target:block",
        )}
      >
        {asked ? <SupportFragmentScroll isLateToShow={isLate} /> : null}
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
