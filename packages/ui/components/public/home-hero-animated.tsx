"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import {
  useReducedMotion,
  LazyMotion,
  domAnimation,
  motion as m,
} from "@asym/lib/motion";
import { propsHeroEntrance, STAGGER_TIGHT } from "@asym/lib/motion-presets";
import { Activity, ArrowRight, Users } from "lucide-react";
import Image from "next/image";

import { buttonVariants } from "@asym/ui/components/shadcn/button";

import { SampleFiguresNote } from "./sample-figures-note";

const heroStatIcons = {
  activity: Activity,
  users: Users,
} as const;

type HomeHeroIcon = keyof typeof heroStatIcons;

export type HomeHeroStat = {
  label: string;
  val: string;
  icon: HomeHeroIcon;
};

export function HomeHeroAnimated({
  heroImageSrc,
  blurDataURL,
  stats = [],
}: {
  heroImageSrc: string;
  blurDataURL: string;
  stats?: readonly HomeHeroStat[];
}) {
  const reduceMotion = useReducedMotion();

  return (
    <LazyMotion features={domAnimation}>
      <section
        aria-labelledby="hero-heading"
        className="relative flex min-h-140 items-end overflow-hidden py-16 sm:min-h-160 sm:py-20 lg:min-h-176 lg:py-24 bg-invert text-media-foreground"
      >
        <div className="absolute inset-0 z-0 select-none">
          <Image
            src={heroImageSrc}
            alt=""
            fill
            className="object-cover opacity-60 saturate-75 contrast-100"
            priority
            sizes="100vw"
            quality={75}
            placeholder="blur"
            blurDataURL={blurDataURL}
          />
          <div className="absolute inset-0 bg-media-scrim/55" />
          <div className="absolute inset-0 bg-linear-to-t from-media-scrim/60 to-transparent" />
        </div>

        <div className="container relative z-10 mx-auto px-6">
          <div className="max-w-3xl">
            <m.div {...propsHeroEntrance(reduceMotion, 0)} initial={false}>
              <h1
                id="hero-heading"
                className="max-w-2xl text-balance font-display text-5xl leading-none font-semibold tracking-tight sm:text-7xl lg:text-8xl"
              >
                Ministry in the field
              </h1>
              <p className="mt-5 max-w-xl text-pretty text-lg leading-relaxed text-media-foreground/90 sm:text-xl">
                Meet the missionaries, read about their work and choose a
                ministry to support.
              </p>
            </m.div>
            <m.div
              {...propsHeroEntrance(reduceMotion, STAGGER_TIGHT)}
              initial={false}
              className="mt-8 flex flex-wrap gap-3"
            >
              <Link
                href="/workers"
                className={buttonVariants({ size: "lg", variant: "inverse" })}
              >
                Find a missionary{" "}
                <ArrowRight data-icon="inline-end" aria-hidden="true" />
              </Link>
              <Link
                href="/about"
                className={buttonVariants({
                  size: "lg",
                  variant: "outline-inverse",
                })}
              >
                About our ministry
              </Link>
            </m.div>
          </div>
        </div>

        {stats.length > 0 && (
          <div
            className="absolute bottom-24 right-6 hidden xl:flex flex-col gap-4"
            aria-hidden="true"
          >
            {stats.map((stat, i) => {
              const Icon = heroStatIcons[stat.icon];

              return (
                <m.div
                  key={stat.label}
                  {...propsHeroEntrance(
                    reduceMotion,
                    STAGGER_TIGHT * 3 + i * STAGGER_TIGHT,
                  )}
                  initial={false}
                  className="bg-media-foreground/5 backdrop-blur-2xl border border-media-foreground/10 p-4 rounded-2xl flex items-center gap-4 w-56"
                >
                  <div className="size-10 rounded-xl bg-media-foreground/10 flex items-center justify-center text-media-foreground">
                    <Icon className="size-3" />
                  </div>
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-widest text-media-foreground/90">
                      {stat.label}
                    </p>
                    <p className="text-xl font-semibold font-display">
                      {stat.val}
                    </p>
                  </div>
                </m.div>
              );
            })}
            <SampleFiguresNote tone="media" className="w-56" />
          </div>
        )}
      </section>
    </LazyMotion>
  );
}
