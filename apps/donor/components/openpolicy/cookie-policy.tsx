"use client";

import { CookiePolicy } from "@openpolicy/react";

import { policyComponents, policyDocumentStyle } from "./policy-component-map";

export function CookiePolicyDocument() {
  return (
    <CookiePolicy components={policyComponents} style={policyDocumentStyle} />
  );
}
