import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { ArrowRight } from "lucide-react";
import Image from "next/image";

import { buttonVariants } from "@asym/ui/components/shadcn/button";

import { HomeHeroAnimated } from "./home-hero-animated";
import { SampleFiguresNote } from "./sample-figures-note";

const HERO_IMAGE =
  "https://images.unsplash.com/photo-1488521787991-ed7bbaae773c?q=80&w=2070&auto=format&fit=crop";
const MISSION_IMAGE =
  "https://images.unsplash.com/photo-1594708767771-a7502209ff51?q=80&w=2000&auto=format&fit=crop";

const HERO_BLUR_DATA_URL =
  "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAAIAAoDASIAAhEBAxEB/8QAFgABAQEAAAAAAAAAAAAAAAAAAAUH/8QAIBAAAQMEAgMAAAAAAAAAAAAAAQIDBAAFESEGMRJBYf/EABQBAQAAAAAAAAAAAAAAAAAAAAX/xAAZEQACAwEAAAAAAAAAAAAAAAABAgADESH/2gAMAwEAAhEDEEA/";

export function HomeHero() {
  return (
    <HomeHeroAnimated
      heroImageSrc={HERO_IMAGE}
      blurDataURL={HERO_BLUR_DATA_URL}
    />
  );
}

export function HomeMission() {
  return (
    <section
      aria-labelledby="mission-heading"
      className="bg-muted/50 py-16 md:py-24"
    >
      <div className="container mx-auto grid items-center gap-8 px-6 md:grid-cols-2 md:gap-16">
        <div className="relative aspect-4/3 overflow-hidden rounded-2xl bg-muted">
          <Image
            src={MISSION_IMAGE}
            alt=""
            fill
            sizes="(min-width: 768px) 50vw, 100vw"
            className="object-cover"
          />
        </div>
        <div className="max-w-xl">
          <h2
            id="mission-heading"
            className="text-balance font-display text-4xl leading-tight font-semibold tracking-tight md:text-5xl"
          >
            Where missionaries serve
          </h2>
          <p className="mt-4 text-lg leading-relaxed text-muted-foreground">
            Explore the ministry map to see where missionaries live and work.
          </p>
          <Link
            href="/where-we-work"
            className={buttonVariants({ variant: "link", className: "mt-4" })}
          >
            Explore the map{" "}
            <ArrowRight data-icon="inline-end" aria-hidden="true" />
          </Link>
        </div>
      </div>
    </section>
  );
}

const ministryFigures = [
  { label: "Program funding", value: "$26M+" },
  { label: "Monthly partners", value: "42k" },
  { label: "Locations served", value: "64" },
];

export function HomeStats() {
  return (
    <section
      aria-labelledby="stats-heading"
      className="bg-invert py-16 text-invert-foreground md:py-24"
    >
      <div className="container mx-auto px-6">
        <h2
          id="stats-heading"
          className="font-display text-3xl font-semibold tracking-tight md:text-5xl"
        >
          Ministry in numbers
        </h2>
        <SampleFiguresNote tone="inverted" className="mt-3" />
        <dl className="mt-8 grid gap-6 border-y border-invert-foreground/20 py-8 sm:grid-cols-3">
          {ministryFigures.map(({ label, value }) => (
            <div key={label} className="flex flex-col-reverse gap-1">
              <dt className="text-sm text-invert-foreground/80">{label}</dt>
              <dd className="font-display text-4xl leading-tight font-semibold tracking-tight tabular-nums lg:text-6xl">
                {value}
              </dd>
            </div>
          ))}
        </dl>
        <Link
          href="/financials"
          className={buttonVariants({
            variant: "outline-inverse",
            className: "mt-6",
          })}
        >
          View financial information{" "}
          <ArrowRight data-icon="inline-end" aria-hidden="true" />
        </Link>
      </div>
    </section>
  );
}

interface FeaturedMissionary {
  id: string;
  title: string;
  image: string;
  location: string;
  category: string;
}

export function HomeFeatured({
  workers = [],
}: {
  workers?: readonly FeaturedMissionary[];
}) {
  return (
    <section
      aria-labelledby="featured-heading"
      className="bg-background py-16 md:py-24"
    >
      <div className="container mx-auto px-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2
              id="featured-heading"
              className="font-display text-4xl leading-tight font-semibold tracking-tight md:text-5xl"
            >
              Meet the missionaries
            </h2>
            {workers.length > 0 && (
              <SampleFiguresNote className="mt-2">
                Sample missionary profiles from the demo directory.
              </SampleFiguresNote>
            )}
          </div>
          <Link
            href="/workers"
            className={buttonVariants({ variant: "outline" })}
          >
            View all missionaries{" "}
            <ArrowRight data-icon="inline-end" aria-hidden="true" />
          </Link>
        </div>
        {workers.length > 0 && (
          <ul className="mt-8 grid gap-8 sm:grid-cols-3">
            {workers.map((worker) => (
              <li key={worker.id} className="min-w-0">
                <Link
                  href={`/workers/${encodeURIComponent(worker.id)}`}
                  prefetch
                  className="group block rounded-xl"
                >
                  <div className="relative aspect-4/3 overflow-hidden rounded-xl bg-muted">
                    <Image
                      src={worker.image}
                      alt=""
                      fill
                      sizes="(min-width: 640px) 33vw, 100vw"
                      className="object-cover"
                    />
                  </div>
                  <h3 className="mt-4 flex items-center gap-2 font-display text-xl font-semibold tracking-tight group-hover:underline">
                    {worker.title}
                    <ArrowRight
                      aria-hidden="true"
                      className="size-4 shrink-0"
                    />
                  </h3>
                </Link>
                <p className="mt-1 text-sm text-muted-foreground">
                  {worker.location} · {worker.category}
                </p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

export function HomeCTA() {
  return (
    <section aria-labelledby="cta-heading" className="bg-card py-16 md:py-24">
      <div className="container mx-auto grid items-center gap-6 px-6 md:grid-cols-2">
        <h2
          id="cta-heading"
          className="font-display text-4xl font-semibold tracking-tight md:text-5xl"
        >
          Ways to give
        </h2>
        <div>
          <p className="max-w-xl leading-relaxed text-muted-foreground">
            Learn about the giving options or choose a missionary to support.
          </p>
          <div className="mt-5 flex flex-wrap gap-3">
            <Link
              href="/ways-to-give"
              className={buttonVariants({ variant: "default" })}
            >
              Explore giving options
            </Link>
            <Link
              href="/workers"
              className={buttonVariants({ variant: "outline" })}
            >
              Find a missionary
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}
