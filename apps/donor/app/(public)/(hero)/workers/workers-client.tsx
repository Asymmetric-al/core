"use client";

import {
  useWithinViewTransitionRouteLayer,
  workerHeroImageTransitionName,
  workerTitleTransitionName,
} from "@asym/lib/view-transitions";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  DropdownMenuGroup,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@asym/ui/components/shadcn/dropdown-menu";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@asym/ui/components/shadcn/input-group";
import { SharedNamedViewTransition } from "@asym/ui/components/view-transitions";
import { cn } from "@asym/ui/lib/utils";
import {
  Search,
  MapPin,
  Filter,
  ChevronDown,
  X,
  ArrowRight,
  Info,
} from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { useRef, useState, useMemo } from "react";

import type { Dispatch, ReactNode, RefObject, SetStateAction } from "react";

import { QuickGiveInput } from "@/features/giving/components/QuickGiveInput";
import { getFieldWorkers, type FieldWorker } from "@/lib/mock-data";

function WorkerCard({
  worker,
  animateEntrance,
}: {
  worker: FieldWorker;
  animateEntrance: boolean;
}) {
  return (
    <article
      className={cn(
        "group flex flex-col",
        animateEntrance && "animate-fade-in-up",
      )}
    >
      <div className="relative aspect-[4/5] rounded-2xl overflow-hidden bg-invert shadow-sm  ring-1 ring-media-scrim/5 transition-[box-shadow,transform] duration-500 ease-out [@media(hover:hover)_and_(pointer:fine)]:group-hover:shadow-sm [@media(hover:hover)_and_(pointer:fine)]:group-hover:-translate-y-1 [@media(hover:hover)_and_(pointer:fine)]:group-hover:ring-success/20">
        <Link
          href={`/workers/${worker.id}`}
          // The App Shell is shared across every link to /workers/[id], so it
          // cannot carry per-worker content. That content is still instant
          // because `generateStaticParams` prerenders each worker as its own
          // static page — the click pulls a static file, not a server render,
          // so the route needs no runtime prefetch (that would cost one
          // server render per visible card for content that is already
          // static). Giving progress streams in after.
          prefetch
          className="absolute inset-0 z-10 focus:outline-none focus-visible:ring-2 focus-visible:ring-success focus-visible:ring-offset-2 focus-visible:ring-offset-background rounded-2xl"
          aria-label={`View ${worker.title}'s profile`}
        >
          <span className="sr-only">View {worker.title}&apos;s profile</span>
        </Link>

        <SharedNamedViewTransition
          name={workerHeroImageTransitionName(worker.id)}
        >
          <Image
            src={worker.image}
            alt=""
            fill
            className="object-cover transition-transform duration-700 opacity-90 group-hover:opacity-100 [@media(hover:hover)_and_(pointer:fine)]:group-hover:scale-[1.02]"
            sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 33vw"
          />
        </SharedNamedViewTransition>

        <div className="absolute inset-0 bg-linear-to-t from-media-scrim/95 via-media-scrim/35 to-transparent pointer-events-none" />

        <div className="absolute top-4 left-4 z-20 transition-transform duration-500 ease-out group-hover:translate-x-0.5">
          <Badge>{worker.category}</Badge>
        </div>

        <div className="absolute bottom-0 left-0 right-0 p-5 z-20">
          <div className="flex items-center gap-2 text-xs font-medium text-media-foreground/80 mb-2 transition-colors duration-300 group-hover:text-media-foreground">
            <MapPin
              className="size-3 shrink-0 text-media-foreground transition-transform duration-300 [@media(hover:hover)_and_(pointer:fine)]:group-hover:scale-110"
              aria-hidden="true"
            />
            <span className="truncate">{worker.location}</span>
          </div>

          <h2 className="text-xl sm:text-2xl font-semibold text-media-foreground leading-tight mb-4">
            <Link
              href={`/workers/${worker.id}`}
              // Same target as the card link above, so it must prefetch the same
              // way — siblings that disagree leave this one committing a shell
              // with no worker content.
              prefetch
              className="group/name inline-flex items-center gap-2 cursor-pointer hover:text-media-foreground transition-colors duration-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-success focus-visible:ring-offset-2 focus-visible:ring-offset-invert rounded-sm"
            >
              <SharedNamedViewTransition
                name={workerTitleTransitionName(worker.id)}
              >
                <span className="relative inline-block">
                  {worker.title}
                  <span className="absolute -bottom-0.5 left-0 w-full h-0.5 bg-media-foreground origin-left scale-x-0 transition-transform duration-300 ease-out group-hover/name:scale-x-100" />
                </span>
              </SharedNamedViewTransition>
              <ArrowRight className="size-4 sm:h-5 sm:w-5 text-media-foreground opacity-0 -translate-x-2 transition-[opacity,transform] duration-300 ease-out group-hover/name:opacity-100 group-hover/name:translate-x-0" />
            </Link>
          </h2>

          <div className="relative z-30">
            <QuickGiveInput
              missionaryId={worker.givingMissionaryId}
              workerId={worker.id}
            />
          </div>
        </div>
      </div>

      <div className="pt-4 px-1">
        <p className="text-muted-foreground text-sm leading-relaxed line-clamp-2 font-medium transition-colors duration-300 group-hover:text-foreground">
          {worker.description}
        </p>
      </div>
    </article>
  );
}

export function WorkersPageClient({
  ministryFunds,
}: { ministryFunds?: ReactNode } = {}) {
  const [searchTerm, setSearchTerm] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  // Route VT owns the entrance when active (incl. hero/title share morphs);
  // only run the card fade/stagger on plain mounts.
  const withinRouteVt = useWithinViewTransitionRouteLayer();
  const [categoryFilter, setCategoryFilter] = useState<string>("All");
  const [regionFilter, setRegionFilter] = useState<string>("All");

  const workers = getFieldWorkers();

  const categories = useMemo(
    () => ["All", ...Array.from(new Set(workers.map((w) => w.category)))],
    [workers],
  );

  const regions = useMemo(
    () => [
      "All",
      ...Array.from(
        new Set(workers.map((w) => w.location.split(", ").pop() || "Global")),
      ),
    ],
    [workers],
  );

  const filteredWorkers = useMemo(() => {
    const query = searchTerm.trim().toLowerCase();
    return workers.filter((worker) => {
      const matchesSearch =
        !query ||
        worker.title.toLowerCase().includes(query) ||
        worker.location.toLowerCase().includes(query) ||
        worker.category.toLowerCase().includes(query) ||
        worker.description.toLowerCase().includes(query);

      const matchesCategory =
        categoryFilter === "All" || worker.category === categoryFilter;
      const matchesRegion =
        regionFilter === "All" || worker.location.includes(regionFilter);

      return matchesSearch && matchesCategory && matchesRegion;
    });
  }, [searchTerm, categoryFilter, regionFilter, workers]);

  const clearFilters = () => {
    setSearchTerm("");
    setCategoryFilter("All");
    setRegionFilter("All");
    searchRef.current?.focus();
  };

  const hasActiveFilters =
    categoryFilter !== "All" || regionFilter !== "All" || searchTerm !== "";

  return (
    <div className="min-h-dvh bg-card">
      <WorkersHero />

      <WorkerDirectoryFilters
        searchRef={searchRef}
        searchTerm={searchTerm}
        setSearchTerm={setSearchTerm}
        categoryFilter={categoryFilter}
        categories={categories}
        setCategoryFilter={setCategoryFilter}
        regionFilter={regionFilter}
        regions={regions}
        setRegionFilter={setRegionFilter}
        hasActiveFilters={hasActiveFilters}
        clearFilters={clearFilters}
      />

      <WorkerDirectoryResults
        filteredWorkers={filteredWorkers}
        withinRouteVt={withinRouteVt}
        clearFilters={clearFilters}
      />

      {ministryFunds}
    </div>
  );
}

function WorkersHero() {
  return (
    <section className="bg-invert pb-16 pt-28 text-invert-foreground sm:pb-20 sm:pt-32">
      <div className="container-responsive space-y-3">
        <h1 className="text-balance text-4xl font-semibold tracking-tight sm:text-6xl">
          Missionary directory
        </h1>
        <p className="max-w-2xl text-pretty text-base leading-relaxed text-invert-foreground/80 sm:text-lg">
          Explore ministries by location or mission focus. Open a profile to
          read the story and see giving options.
        </p>
      </div>
    </section>
  );
}

function WorkerDirectoryFilters({
  searchRef,
  searchTerm,
  setSearchTerm,
  categoryFilter,
  categories,
  setCategoryFilter,
  regionFilter,
  regions,
  setRegionFilter,
  hasActiveFilters,
  clearFilters,
}: {
  searchRef: RefObject<HTMLInputElement | null>;
  searchTerm: string;
  setSearchTerm: Dispatch<SetStateAction<string>>;
  categoryFilter: string;
  categories: string[];
  setCategoryFilter: Dispatch<SetStateAction<string>>;
  regionFilter: string;
  regions: string[];
  setRegionFilter: Dispatch<SetStateAction<string>>;
  hasActiveFilters: boolean;
  clearFilters: () => void;
}) {
  return (
    <div className="container-responsive relative z-20 -mt-8">
      <div className="rounded-xl border border-border bg-card p-3 shadow-sm sm:p-4">
        <div className="flex flex-col lg:flex-row gap-3 items-stretch lg:items-center">
          <div className="flex-1">
            <label htmlFor="worker-search" className="sr-only">
              Search missionaries by name, region, or mission focus
            </label>
            <InputGroup>
              <InputGroupAddon>
                <Search aria-hidden="true" />
              </InputGroupAddon>
              <InputGroupInput
                ref={searchRef}
                id="worker-search"
                type="text"
                placeholder="Search by name, location or mission focus"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
              />
            </InputGroup>
          </div>

          <div className="flex gap-2 flex-wrap sm:flex-nowrap">
            <DirectoryFilter
              label="Mission focus"
              value={categoryFilter}
              options={categories}
              icon={Filter}
              onChange={setCategoryFilter}
            />
            <DirectoryFilter
              label="Region"
              value={regionFilter}
              options={regions}
              icon={MapPin}
              onChange={setRegionFilter}
            />

            <span
              className={cn(
                "inline-flex shrink-0",
                !hasActiveFilters && "invisible",
              )}
            >
              <Button
                variant="ghost"
                onClick={clearFilters}
                disabled={!hasActiveFilters}
                aria-label="Clear all filters"
              >
                <X className="size-5" aria-hidden="true" />
              </Button>
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

function DirectoryFilter({
  label,
  value,
  options,
  icon: Icon,
  onChange,
}: {
  label: string;
  value: string;
  options: string[];
  icon: typeof Filter;
  onChange: (value: string) => void;
}) {
  return (
    <DropdownMenu>
      <div className="min-w-0 grow basis-0 sm:w-48 sm:flex-none">
        <DropdownMenuTrigger
          render={
            <Button
              variant="outline"
              className="w-full"
              aria-label={`${label}: ${value}`}
            >
              <Icon data-icon="inline-start" aria-hidden />
              <span className="min-w-0 flex-1 truncate text-left">
                {value === "All" ? label : value}
              </span>
              <ChevronDown data-icon="inline-end" aria-hidden />
            </Button>
          }
        />
      </div>
      <DropdownMenuContent align="end">
        <DropdownMenuGroup>
          <DropdownMenuLabel>{label}</DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
            {options.map((option) => (
              <DropdownMenuRadioItem key={option} value={option}>
                {option}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function WorkerDirectoryResults({
  filteredWorkers,
  withinRouteVt,
  clearFilters,
}: {
  filteredWorkers: FieldWorker[];
  withinRouteVt: boolean;
  clearFilters: () => void;
}) {
  return (
    <div className="container-responsive py-6 sm:py-8">
      {/* The directory is static demo data (@asym/mock-data). */}
      <Alert variant="info" role="note" className="mb-6">
        <Info aria-hidden="true" />
        <AlertTitle>Sample profiles</AlertTitle>
        <AlertDescription>
          <p>
            Everyone in this directory is demo content, including their stories,
            photos and funding progress.
          </p>
        </AlertDescription>
      </Alert>
      <p
        role="status"
        aria-atomic="true"
        className="mb-4 text-lg font-medium tabular-nums text-foreground"
      >
        {filteredWorkers.length}{" "}
        {filteredWorkers.length === 1 ? "missionary" : "missionaries"}
      </p>

      {filteredWorkers.length > 0 ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6 sm:gap-8 lg:gap-10">
          {filteredWorkers.map((worker) => (
            <div key={worker.id}>
              <WorkerCard worker={worker} animateEntrance={!withinRouteVt} />
            </div>
          ))}
        </div>
      ) : (
        <div className="text-center py-16 sm:py-20 bg-background rounded-2xl border border-border">
          <div className="size-12 sm:w-14 sm:h-14 bg-card rounded-xl flex items-center justify-center mb-5 sm:mb-6 shadow-sm border border-border mx-auto">
            <Search
              className="size-5 sm:h-6 sm:w-6 text-muted-foreground"
              aria-hidden="true"
            />
          </div>
          <h3 className="text-lg sm:text-xl font-semibold text-foreground mb-2">
            No matches found
          </h3>
          <p className="text-muted-foreground max-w-sm mx-auto mb-6 sm:mb-8 text-sm px-4">
            We couldn&apos;t find any partners matching your criteria. Try
            adjusting your filters.
          </p>
          <Button onClick={clearFilters} variant="outline">
            Show all missionaries
          </Button>
        </div>
      )}
    </div>
  );
}
