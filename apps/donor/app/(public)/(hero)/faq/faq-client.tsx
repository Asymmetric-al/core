"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { motion, useReducedMotion } from "@asym/lib/motion";
import { transitionStandard } from "@asym/lib/motion-presets";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@asym/ui/components/shadcn/accordion";
import { Button, buttonVariants } from "@asym/ui/components/shadcn/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupButton,
} from "@asym/ui/components/shadcn/input-group";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@asym/ui/components/shadcn/toggle-group";
import { cn } from "@asym/ui/lib/utils";
import {
  HelpCircle,
  Search,
  DollarSign,
  Users,
  ShieldCheck,
  Heart,
  Sparkles,
  X,
} from "lucide-react";
import React, { useState, useMemo, useRef } from "react";

import { FAQ_DATA, type FAQItem, type Category } from "./faq-data";

import type { LucideIcon } from "lucide-react";

const CATEGORY_CHIPS: {
  value: Category | "All";
  label: string;
  icon: LucideIcon;
}[] = [
  { value: "All", label: "All Questions", icon: Sparkles },
  { value: "Financials", label: "Financials", icon: DollarSign },
  { value: "Donations", label: "Donations", icon: Heart },
  { value: "Partners", label: "Partners", icon: Users },
  { value: "Account", label: "My Account", icon: ShieldCheck },
];

const FAQAccordionItem = ({
  item,
  value,
}: {
  item: FAQItem;
  value: number;
}) => {
  const reducedMotion = useReducedMotion();
  return (
    <AccordionItem
      value={value}
      // Siblings below an opening panel slide to their new position with a
      // transform; the answer keeps stable initial markup instead of sweeping height.
      render={<motion.div layout="position" initial={false} />}
      variant="card"
    >
      <AccordionTrigger>{item.question}</AccordionTrigger>
      <AccordionContent
        // This surface uses an opacity fade, not the shared height keyframes.
        render={(panelProps, state) => (
          <div {...panelProps} hidden={state.open ? panelProps.hidden : true} />
        )}
        variant="faq"
        animation="none"
      >
        <motion.div
          initial={false}
          animate={{ opacity: 1 }}
          transition={reducedMotion ? { duration: 0 } : transitionStandard}
        >
          <p>{item.answer}</p>
        </motion.div>
      </AccordionContent>
    </AccordionItem>
  );
};

export function FAQPageClient() {
  const [activeCategory, setActiveCategory] = useState<Category | "All">("All");
  const [searchQuery, setSearchQuery] = useState("");
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [openIndex, setOpenIndex] = useState<number | null>(0);

  const filteredData = useMemo<FAQItem[]>(() => {
    return FAQ_DATA.filter((item) => {
      const matchesSearch =
        item.question.toLowerCase().includes(searchQuery.toLowerCase()) ||
        item.answer.toLowerCase().includes(searchQuery.toLowerCase());
      const matchesCategory =
        activeCategory === "All" || item.category === activeCategory;

      return matchesSearch && matchesCategory;
    });
  }, [searchQuery, activeCategory]);

  return (
    <div className="relative bg-background min-h-dvh pt-20 pb-32">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-20 bg-invert"
      />
      <section className="bg-card border-b border-border pb-16 pt-12 relative overflow-hidden">
        <div className="absolute top-0 left-0 size-full overflow-hidden pointer-events-none opacity-[0.03]">
          <div className="absolute -top-20 -right-20 size-96 bg-radial from-info to-transparent rounded-full" />
          <div className="absolute top-40 -left-20 size-72 bg-radial from-success to-transparent rounded-full" />
        </div>

        <div className="container mx-auto px-6 relative z-10 text-center max-w-3xl">
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6 }}
          >
            <div className="inline-flex items-center justify-center p-2 bg-background border border-border rounded-2xl mb-6 shadow-sm">
              <div className="bg-card p-2 rounded-xl text-info">
                <HelpCircle className="size-6" />
              </div>
            </div>
            <h1 className="text-4xl md:text-6xl font-semibold tracking-normal text-foreground mb-6">
              How can we help?
            </h1>
            <p className="text-xl text-muted-foreground font-light mb-10 text-balance">
              Find information about giving, missionary profiles and your donor
              account.
            </p>

            <InputGroup className="max-w-lg mx-auto">
              <InputGroupAddon>
                <Search aria-hidden="true" />
              </InputGroupAddon>
              <InputGroupInput
                ref={searchInputRef}
                aria-label="Search frequently asked questions"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search for answers..."
              />
              {searchQuery && (
                <InputGroupAddon align="inline-end">
                  <InputGroupButton
                    size="icon-sm"
                    aria-label="Clear"
                    onClick={() => {
                      setSearchQuery("");
                      searchInputRef.current?.focus();
                    }}
                  >
                    <X aria-hidden="true" />
                  </InputGroupButton>
                </InputGroupAddon>
              )}
            </InputGroup>
          </motion.div>
        </div>
      </section>

      <section className="container mx-auto px-6 max-w-4xl -mt-8 relative z-20">
        <ToggleGroup
          aria-label="Question category"
          spacing={3}
          value={[activeCategory]}
          // Pressing the chosen category sends an empty list; one stays on.
          onValueChange={(next) => {
            const chosen = CATEGORY_CHIPS.find(
              (chip) => chip.value === next[0],
            );
            if (chosen) setActiveCategory(chosen.value);
          }}
          className="w-full flex-wrap justify-center gap-3 mb-12"
        >
          {CATEGORY_CHIPS.map(({ value, label, icon: Icon }) => (
            <ToggleGroupItem
              key={value}
              value={value}
              // The item brings the toggle behavior; Button keeps the chip look.
              render={(props, state) => (
                <Button
                  {...props}
                  className={undefined}
                  size="lg"
                  variant={state.pressed ? "maia" : "maia-outline"}
                />
              )}
            >
              <Icon data-icon="inline-start" />
              {label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>

        <h2 className="sr-only">Questions and answers</h2>
        <div className="min-h-100">
          {filteredData.length > 0 ? (
            <Accordion
              className="flex flex-col gap-4"
              value={openIndex === null ? [] : [openIndex]}
              onValueChange={(value) => setOpenIndex(value[0] ?? null)}
            >
              {filteredData.map((item, idx) => (
                <FAQAccordionItem
                  key={`${item.category}-${item.question}`}
                  item={item}
                  value={idx}
                />
              ))}
            </Accordion>
          ) : (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              className="text-center py-20"
            >
              <div className="size-16 bg-card rounded-full flex items-center justify-center mx-auto mb-4 shadow-sm border border-border">
                <Search className="size-8 text-muted-foreground" />
              </div>
              <h3 className="text-lg font-semibold text-foreground">
                No results found
              </h3>
              <p className="text-muted-foreground">
                Try adjusting your search terms or browse by category.
              </p>
              <Button
                variant="link"
                onClick={() => {
                  setSearchQuery("");
                  setActiveCategory("All");
                  // This button leaves with the empty state.
                  searchInputRef.current?.focus();
                }}
                className="mt-2 text-info"
              >
                View all questions
              </Button>
            </motion.div>
          )}
        </div>
      </section>

      <section className="container mx-auto px-6 mt-24 max-w-5xl">
        <div className="bg-invert rounded-3xl p-8 md:p-12 text-invert-foreground relative overflow-hidden flex flex-col md:flex-row items-center justify-between gap-8 shadow-sm ">
          <div
            className="absolute inset-0 opacity-10"
            style={{
              backgroundImage:
                "radial-gradient(circle at 2px 2px, var(--invert-foreground) 1px, transparent 0)",
              backgroundSize: "32px 32px",
            }}
          />
          <div className="absolute -top-24 -left-24 size-64 bg-radial from-info to-transparent rounded-full opacity-50" />

          <div className="relative z-10 text-center md:text-left">
            <h2 className="text-3xl font-semibold mb-3 tracking-tight">
              Still have questions?
            </h2>
            <p className="text-invert-foreground/75 text-lg max-w-md font-light leading-relaxed">
              Your gifts, receipts and saved payment methods are all in the
              donor portal.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row gap-4 relative z-10 w-full md:w-auto">
            <Link
              href="/donor-dashboard"
              className={cn(buttonVariants({ variant: "inverse", size: "lg" }))}
            >
              Open the donor portal
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}
