"use client";

import { custodyImageSource } from "@asym/database/media-address";
import { motion, AnimatePresence } from "@asym/lib/motion";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@asym/ui/components/shadcn/avatar";
import { UserRound } from "lucide-react";
import * as React from "react";

import {
  DESKTOP_PREVIEW_HEIGHT,
  DESKTOP_PREVIEW_WIDTH,
  MOBILE_PREVIEW_HEIGHT,
  MOBILE_PREVIEW_WIDTH,
} from "./profile-model";
import { fadeInUp, gentleTransition, springTransition } from "./profile-motion";
import {
  DesktopPreviewFrame,
  MobilePreviewFrame,
  PreviewToggle,
} from "./profile-primitives";

import type { PreviewMode, ProfileData } from "./profile-model";

import { QuickGive } from "@/features/giving/components/quick-give";

const NO_PUBLIC_NAME = "Support this work";

export type ProfilePreviewFrameProps = {
  profile: ProfileData;
};

function PreviewAvatar({
  avatarUrl,
  className,
}: {
  avatarUrl: string;
  className?: string;
}) {
  return (
    <Avatar className={className}>
      <AvatarImage src={custodyImageSource(avatarUrl) ?? undefined} alt="" />
      <AvatarFallback>
        <UserRound aria-hidden className="size-1/2 text-muted-foreground" />
      </AvatarFallback>
    </Avatar>
  );
}

function MobileProfilePreview({ profile }: ProfilePreviewFrameProps) {
  return (
    <MobilePreviewFrame>
      <motion.div
        key="mobile-preview"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={gentleTransition}
        className="border-12 border-border rounded-4xl overflow-hidden shadow-2xl bg-card relative"
        style={{
          width: MOBILE_PREVIEW_WIDTH,
          height: MOBILE_PREVIEW_HEIGHT,
        }}
      >
        <div className="absolute top-0 left-0 right-0 h-30">
          <div aria-hidden className="size-full bg-muted" />
          <div className="absolute inset-0 bg-linear-to-t from-background/60 via-transparent to-transparent" />
        </div>

        <div className="absolute top-18 left-0 right-0 flex justify-center">
          <motion.div
            className="rounded-full border-3 border-background bg-card overflow-hidden shadow-lg ring-4 ring-background/50 size-18"
            layout
            transition={springTransition}
          >
            <PreviewAvatar
              avatarUrl={profile.avatarUrl}
              className="size-full"
            />
          </motion.div>
        </div>

        <div className="absolute top-38 left-0 right-0 bottom-0 px-5 text-center flex flex-col overflow-hidden">
          <h2 className="shrink-0 text-lg font-semibold text-foreground tracking-tight break-words">
            {profile.displayName || NO_PUBLIC_NAME}
          </h2>

          <div className="mt-4 flex justify-center shrink-0">
            <QuickGive workerId="preview" size="sm" />
          </div>

          <div className="mt-6 flex-1 min-h-0 overflow-y-auto pb-4 space-y-3 text-left">
            <p className="text-xs font-semibold text-foreground leading-relaxed italic border-l-2 border-success pl-3">
              {profile.ministryFocus || "Your tagline will appear here"}
            </p>
            <div className="text-xs text-muted-foreground leading-relaxed whitespace-pre-wrap">
              {profile.bio ||
                "Your story will appear here. Share your calling and ministry work with potential supporters."}
            </div>

            <div className="border-t border-border pt-3">
              <h3 className="text-sm font-semibold text-foreground">Updates</h3>
              <p className="mt-1 text-xs text-muted-foreground">
                Your newest approved public posts appear here.
              </p>
            </div>
          </div>
        </div>

        <div className="absolute top-0 left-0 right-0 h-6 flex justify-center pt-0.5 pointer-events-none">
          <div className="bg-primary h-4 w-24 rounded-full" />
        </div>
        <div className="absolute bottom-1 left-0 right-0 flex justify-center pointer-events-none">
          <div className="bg-muted h-1 w-28 rounded-full" />
        </div>
      </motion.div>
    </MobilePreviewFrame>
  );
}

function DesktopProfilePreview({ profile }: ProfilePreviewFrameProps) {
  return (
    <DesktopPreviewFrame>
      <motion.div
        key="desktop-preview"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={gentleTransition}
        className="border border-border rounded-xl overflow-hidden shadow-lg bg-card"
        style={{
          width: DESKTOP_PREVIEW_WIDTH,
          height: DESKTOP_PREVIEW_HEIGHT,
        }}
      >
        <div className="h-6 bg-muted border-b border-border flex items-center px-3 gap-1.5">
          <div className="size-2 rounded-full bg-muted" />
          <div className="size-2 rounded-full bg-muted" />
          <div className="size-2 rounded-full bg-muted" />
        </div>

        <div
          className="relative"
          style={{ height: DESKTOP_PREVIEW_HEIGHT - 24 }}
        >
          <div className="h-18">
            <div aria-hidden className="size-full bg-muted" />
            <div className="absolute inset-x-0 top-0 h-18 bg-linear-to-t from-background/40 via-transparent to-transparent" />
          </div>

          <div className="px-5 pb-4">
            <div className="flex items-end gap-3 -mt-6">
              <PreviewAvatar
                avatarUrl={profile.avatarUrl}
                className="size-12"
              />
              <h2 className="flex-1 min-w-0 pb-0.5 text-base font-semibold text-foreground tracking-tight truncate">
                {profile.displayName || NO_PUBLIC_NAME}
              </h2>
            </div>

            <div className="mt-3 flex items-center">
              <QuickGive workerId="preview" size="xs" />
            </div>

            <p className="text-xs font-semibold text-muted-foreground mt-3 line-clamp-1 leading-relaxed italic border-l border-success pl-2">
              {profile.ministryFocus || "Your tagline will appear here"}
            </p>
            <p className="text-xs text-muted-foreground mt-2 line-clamp-3 leading-relaxed whitespace-pre-wrap">
              {profile.bio ||
                "Your story will appear here. Share it with supporters."}
            </p>
          </div>
        </div>
      </motion.div>
    </DesktopPreviewFrame>
  );
}

export type ProfilePreviewColumnProps = {
  profile: ProfileData;
  previewMode: PreviewMode;
  setPreviewMode: (value: React.SetStateAction<PreviewMode>) => void;
};

export function ProfilePreviewColumn({
  profile,
  previewMode,
  setPreviewMode,
}: ProfilePreviewColumnProps) {
  return (
    <motion.div
      className="lg:col-span-5"
      variants={fadeInUp}
      transition={{ ...gentleTransition, delay: 0.15 }}
    >
      <div className="sticky top-24 pb-6">
        <div className="flex items-center justify-between mb-3 px-1">
          <span className="text-xs font-medium text-muted-foreground">
            Draft preview
          </span>
          <PreviewToggle value={previewMode} onChange={setPreviewMode} />
        </div>

        {/* Look-only: the give box here belongs to the donor page and
            has nothing to act on in this app. */}
        <div inert data-giving-page-preview="">
          <AnimatePresence mode="wait">
            {previewMode === "mobile" ? (
              <MobileProfilePreview profile={profile} />
            ) : (
              <DesktopProfilePreview profile={profile} />
            )}
          </AnimatePresence>
        </div>

        <p className="text-xs text-muted-foreground text-center mt-3">
          Updates as you type.
        </p>
        <p className="text-xs text-muted-foreground text-center mt-1">
          Supporters see your public name, photo, tagline and story only after
          your organization approves them and publishes your page.
        </p>
      </div>
    </motion.div>
  );
}
