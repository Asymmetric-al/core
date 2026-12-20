import { publicLeafMetadata } from "../../site-chrome";

import type { Metadata } from "next";

import { CookiePolicyDocument } from "@/components/openpolicy/cookie-policy";
import { LegalPageShell } from "@/components/openpolicy/legal-page-shell";
import { openPolicyConfig } from "@/openpolicy";

export async function generateMetadata(): Promise<Metadata> {
  return await publicLeafMetadata("cookies");
}

export default function CookiePolicyPage() {
  return (
    <LegalPageShell
      currentRoute="cookies"
      effectiveDate={openPolicyConfig.cookie?.effectiveDate}
      intro="This cookie policy explains how we use cookies and similar technologies in the donor application and what choices you have."
      title="Cookie Policy"
    >
      <CookiePolicyDocument />
    </LegalPageShell>
  );
}
