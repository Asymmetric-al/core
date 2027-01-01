"use client";

import { createContext } from "react";

export const PageAddressContext = createContext<ReadonlyMap<
  string,
  string
> | null>(null);

export const PageParentTitlesContext = createContext<ReadonlyMap<
  string,
  string
> | null>(null);
