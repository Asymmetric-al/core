"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { Eye, EyeOff } from "lucide-react";
import * as React from "react";

import {
  AuthButton,
  AuthCard,
  AuthCardContent,
  AuthCardDescription,
  AuthCardHeader,
  AuthCardTitle,
  AuthInput,
  AuthLabel,
  AuthMark,
  AuthMessage,
} from "./auth-primitives";
import { runDetached } from "../../lib/detached";
import { isEmptyNode } from "../../lib/react-node";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "../shadcn/input-group";

export interface FullLoginCardProps {
  title: string;
  subtitle?: string;
  email: string;
  password: string;
  isLoading?: boolean;
  error?: string | null;
  invalidCredentials?: boolean;
  demoEnabled?: boolean;
  demoLoading?: boolean;
  /** Null hides the link where password reset is not offered. */
  forgotPasswordHref?: string | null;
  accountAddressHref?: string | null;
  registerHref?: string;
  showRegisterLink?: boolean;
  /** Shown in place of the register link when there is no self sign-up. */
  accountNote?: React.ReactNode;
  notice?: string | null;
  onEmailChange: (value: string) => void;
  onPasswordChange: (value: string) => void;
  onSubmit: (event: React.SubmitEvent<HTMLFormElement>) => void | Promise<void>;
  onDemoLogin?: () => void | Promise<void>;
}

export function FullLoginCard({
  title,
  subtitle = "Sign in to continue",
  email,
  password,
  isLoading = false,
  error,
  invalidCredentials = false,
  demoEnabled = false,
  demoLoading = false,
  forgotPasswordHref = "/forgot-password",
  accountAddressHref = null,
  registerHref = "/register",
  showRegisterLink = true,
  accountNote,
  notice,
  onEmailChange,
  onPasswordChange,
  onSubmit,
  onDemoLogin,
}: FullLoginCardProps) {
  const [showPassword, setShowPassword] = React.useState(false);
  const errorId = React.useId();
  const fieldsInvalid = error && invalidCredentials ? true : undefined;
  const describedBy = error ? errorId : undefined;
  const emailRef = React.useRef<HTMLInputElement>(null);
  const submitRef = React.useRef<HTMLButtonElement>(null);
  const wasLoading = React.useRef(isLoading);

  React.useEffect(() => {
    const settled = wasLoading.current && !isLoading;
    wasLoading.current = isLoading;

    if (!settled || !error) {
      return;
    }

    const focused = document.activeElement;

    if (
      focused === null ||
      focused === document.body ||
      focused === submitRef.current
    ) {
      emailRef.current?.focus();
    }
  }, [isLoading, error]);

  return (
    <>
      <AuthCard className="max-sm:gap-3 max-sm:py-2">
        <AuthCardHeader>
          <AuthMark />
          <AuthCardTitle>{title}</AuthCardTitle>
          <AuthCardDescription>{subtitle}</AuthCardDescription>
        </AuthCardHeader>

        <AuthCardContent className="max-sm:gap-2 max-sm:pb-2">
          {notice ? <AuthMessage tone="info">{notice}</AuthMessage> : null}
          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              runDetached(Promise.resolve(onSubmit(event)));
            }}
          >
            <div className="flex flex-col gap-2">
              <AuthLabel htmlFor="email">Email</AuthLabel>
              <AuthInput
                ref={emailRef}
                id="email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(event) => onEmailChange(event.target.value)}
                placeholder="you@example.com"
                aria-invalid={fieldsInvalid}
                aria-describedby={describedBy}
                required
              />
            </div>

            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <AuthLabel htmlFor="password">Password</AuthLabel>
                {forgotPasswordHref ? (
                  <Link
                    href={forgotPasswordHref}
                    // Touch screens give links a 44px minimum height; centre
                    // the text so it lines up with the Password label.
                    className="inline-flex items-center text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                  >
                    Forgot password?
                  </Link>
                ) : null}
              </div>
              <InputGroup>
                <InputGroupInput
                  id="password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  value={password}
                  onChange={(event) => onPasswordChange(event.target.value)}
                  aria-invalid={fieldsInvalid}
                  aria-describedby={describedBy}
                  required
                />
                <InputGroupAddon
                  align="inline-end"
                  className="pointer-coarse:py-0"
                >
                  <InputGroupButton
                    size="icon-xs"
                    aria-label={
                      showPassword ? "Hide password" : "Show password"
                    }
                    onClick={() => setShowPassword((current) => !current)}
                  >
                    {showPassword ? (
                      <EyeOff aria-hidden="true" />
                    ) : (
                      <Eye aria-hidden="true" />
                    )}
                  </InputGroupButton>
                </InputGroupAddon>
              </InputGroup>
            </div>

            <AuthButton ref={submitRef} type="submit" loading={isLoading}>
              Sign in
            </AuthButton>
          </form>

          {showRegisterLink ? (
            <p className="text-center text-sm text-muted-foreground">
              Need an account?{" "}
              <Link
                href={registerHref}
                className="inline-flex items-center font-medium text-foreground underline-offset-4 hover:underline"
              >
                Register
              </Link>
            </p>
          ) : null}

          {accountAddressHref ? (
            <p className="text-center text-sm text-muted-foreground">
              <Link
                href={accountAddressHref}
                className="inline-flex items-center font-medium text-foreground underline-offset-4 hover:underline"
              >
                Email me the address of my account
              </Link>
            </p>
          ) : null}

          {!showRegisterLink && !isEmptyNode(accountNote) ? (
            <p className="text-center text-sm text-muted-foreground">
              {accountNote}
            </p>
          ) : null}
        </AuthCardContent>
      </AuthCard>
      <div className="flex min-h-40 flex-col gap-3 pt-4">
        {error ? (
          <AuthMessage id={errorId} tone="error">
            {error}
          </AuthMessage>
        ) : null}
        {demoEnabled && onDemoLogin ? (
          <AuthButton
            type="button"
            variant="secondary"
            loading={demoLoading}
            onClick={() => {
              runDetached(Promise.resolve(onDemoLogin()));
            }}
          >
            Demo access
          </AuthButton>
        ) : null}
      </div>
    </>
  );
}
