"use client";

import {
  AuthButton,
  AuthCard,
  AuthCardContent,
  AuthCardDescription,
  AuthCardHeader,
  AuthCardTitle,
  AuthMark,
  AuthMessage,
} from "./auth-primitives";
import { runDetached } from "../../lib/detached";

export interface DemoOnlyLoginCardProps {
  title: string;
  subtitle?: string;
  helperText?: string;
  buttonLabel?: string;
  isLoading?: boolean;
  error?: string | null;
  notice?: string | null;
  onDemoLogin: () => void | Promise<void>;
}

export function DemoOnlyLoginCard({
  title,
  subtitle = "Enter the demo environment",
  helperText,
  buttonLabel = "Demo access",
  isLoading = false,
  error,
  notice,
  onDemoLogin,
}: DemoOnlyLoginCardProps) {
  return (
    <AuthCard>
      <AuthCardHeader>
        <AuthMark />
        <AuthCardTitle>{title}</AuthCardTitle>
        <AuthCardDescription>{subtitle}</AuthCardDescription>
      </AuthCardHeader>
      <AuthCardContent>
        <p role="status" aria-atomic="true" className="sr-only">
          {isLoading ? "Opening demo…" : ""}
        </p>
        {notice ? <AuthMessage tone="info">{notice}</AuthMessage> : null}
        {error ? <AuthMessage tone="error">{error}</AuthMessage> : null}
        <AuthButton
          type="button"
          loading={isLoading}
          onClick={() => {
            runDetached(Promise.resolve(onDemoLogin()));
          }}
        >
          {buttonLabel}
        </AuthButton>
        {helperText ? (
          <p className="text-center text-sm text-muted-foreground">
            {helperText}
          </p>
        ) : null}
      </AuthCardContent>
    </AuthCard>
  );
}
