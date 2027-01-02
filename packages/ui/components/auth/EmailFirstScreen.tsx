"use client";

import {
  runSessionChangeCleanups,
  signOutClientSession,
} from "@asym/auth/client-session";
import {
  getDefaultPostLoginPathForApp,
  safeNextParam,
} from "@asym/auth/demo-login";
import { useTenantRouter } from "@asym/auth/tenant-navigation";
import { signInPathAfter } from "@asym/database/session-end";
import type { SessionEndReason } from "@asym/database/session-end";
import { Eye, EyeOff, Mail } from "lucide-react";
import * as React from "react";

import { AccountClosureNotice } from "./account-closure-notice";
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
  AuthShell,
} from "./auth-primitives";
import {
  askForSignInMail,
  signInWithCode,
  signInWithPassword,
} from "./email-first-requests";
import { SESSION_END_NOTICE } from "./session-end-notice";
import { runDetached } from "../../lib/detached";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "../shadcn/input-group";

import type { SignInAnswer } from "./email-first-requests";

export interface EmailFirstScreenProps {
  organization: string;
  title: string;
  subtitle: string;
  nextPath: string | null;
  codeAsked: boolean;
  endReason?: SessionEndReason | null;
}

type Step = "address" | "code";

type Field = "email" | "password" | "code";

type Task = "mail" | "code" | "password" | "sign-out";

interface Problem {
  message: string;
  fields: readonly Field[];
  offerSignOut?: boolean;
}

const HELP =
  "Nothing in your inbox after a few minutes? Look in your spam folder, send a new email, or use a password. We only send a few emails in 15 minutes.";

const MAIL_UNAVAILABLE: Problem = {
  message:
    "We can’t send an email right now. Try again in a few minutes, or use a password.",
  fields: [],
};

const SIGN_IN_UNAVAILABLE: Problem = {
  message: "Sign-in isn’t available right now. Try again in a few minutes.",
  fields: [],
};

const EMAIL_INVALID: Problem = {
  message: "Enter a valid email address.",
  fields: ["email"],
};

const UNFINISHED: Problem = {
  message: "We couldn’t finish signing you in. Ask for a new email.",
  fields: [],
};

const CODE_PROBLEMS = new Map<string | null, Problem>([
  [
    "SIGN_IN_CODE_INVALID",
    { message: "Enter the 8 digits from the email.", fields: ["code"] },
  ],
  [
    "SIGN_IN_CODE_REFUSED",
    {
      message: "That code didn’t work. Check it, or send a new email.",
      fields: ["code"],
    },
  ],
  [
    "SIGN_IN_OTHER_ACCOUNT",
    {
      message:
        "You’re signed in with a different account in this browser. Sign out, then enter the code again.",
      fields: [],
      offerSignOut: true,
    },
  ],
  [
    "SIGN_IN_BUSY",
    {
      message:
        "Many people are signing in from here right now. Wait a minute, then enter the code again.",
      fields: [],
    },
  ],
]);

const PASSWORD_PROBLEMS = new Map<string | null, Problem>([
  [
    "SIGN_IN_INVALID",
    {
      message: "Enter your email and password.",
      fields: ["email", "password"],
    },
  ],
  [
    "SIGN_IN_REFUSED",
    {
      message:
        "We couldn’t sign you in with that email and password. Check them, or ask for an email with a sign-in link.",
      fields: ["email", "password"],
    },
  ],
]);

const onTheirWay = (address: string) =>
  `If we can send to ${address || "your address"}, a link and a code are on their way.`;

function signedOutPath(nextPath: string | null) {
  const path = signInPathAfter("signed_out");

  return nextPath === null
    ? path
    : `${path}&next=${encodeURIComponent(nextPath)}`;
}

function PasswordField({
  id,
  inputRef,
  value,
  readOnly,
  invalid,
  describedBy,
  onChange,
}: {
  id: string;
  inputRef: React.Ref<HTMLInputElement>;
  value: string;
  readOnly: boolean;
  invalid: true | undefined;
  describedBy: string | undefined;
  onChange: (value: string) => void;
}) {
  const [shown, setShown] = React.useState(false);

  return (
    <div className="flex flex-col gap-2">
      <AuthLabel htmlFor={id}>Password</AuthLabel>
      <InputGroup>
        <InputGroupInput
          ref={inputRef}
          id={id}
          type={shown ? "text" : "password"}
          autoComplete="current-password"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          readOnly={readOnly}
          aria-invalid={invalid}
          aria-describedby={describedBy}
          required
        />
        <InputGroupAddon align="inline-end" className="pointer-coarse:py-0">
          <InputGroupButton
            size="icon-xs"
            aria-label={shown ? "Hide password" : "Show password"}
            onClick={() => setShown((current) => !current)}
          >
            {shown ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
    </div>
  );
}

export function EmailFirstScreen({
  organization,
  title,
  subtitle,
  nextPath,
  codeAsked,
  endReason,
}: EmailFirstScreenProps) {
  const router = useTenantRouter();
  const returnPath = safeNextParam(nextPath);
  const portalPath = getDefaultPostLoginPathForApp("donor");
  const [step, setStep] = React.useState<Step>(codeAsked ? "code" : "address");
  const [email, setEmail] = React.useState("");
  const [askedFor, setAskedFor] = React.useState("");
  const [asksForPassword, setAsksForPassword] = React.useState(false);
  const [password, setPassword] = React.useState("");
  const [code, setCode] = React.useState("");
  const [sentAgain, setSentAgain] = React.useState(false);
  const [problem, setProblem] = React.useState<Problem | null>(null);
  const [task, setTask] = React.useState<Task | null>(null);

  const [focus, setFocus] = React.useState<{ on: Field | "heading" } | null>(
    null,
  );

  const taskInFlight = React.useRef(false);
  const headingRef = React.useRef<HTMLHeadingElement>(null);
  const emailRef = React.useRef<HTMLInputElement>(null);
  const passwordRef = React.useRef<HTMLInputElement>(null);
  const codeRef = React.useRef<HTMLInputElement>(null);
  const emailId = React.useId();
  const passwordId = React.useId();
  const codeId = React.useId();
  const problemId = React.useId();

  React.useLayoutEffect(() => {
    if (focus === null) {
      return;
    }

    const target = {
      heading: headingRef,
      email: emailRef,
      password: passwordRef,
      code: codeRef,
    }[focus.on];

    target.current?.focus();
  }, [focus]);

  const isBusy = task !== null;
  const describedBy = problem === null ? undefined : problemId;

  const invalid = (field: Field) =>
    problem?.fields.includes(field) ? true : undefined;

  const run = async (next: Task, work: () => Promise<void>) => {
    if (taskInFlight.current) {
      return;
    }

    taskInFlight.current = true;
    setTask(next);
    setProblem(null);

    try {
      await work();
    } finally {
      taskInFlight.current = false;
      setTask(null);
    }
  };

  const showAddress = (options: {
    email: string;
    withPassword: boolean;
    problem?: Problem;
  }) => {
    setStep("address");
    setEmail(options.email);
    setAsksForPassword(options.withPassword);
    setPassword("");
    setCode("");
    setSentAgain(false);
    setProblem(options.problem ?? null);
    setFocus({
      on: options.withPassword && options.email ? "password" : "email",
    });
  };

  const enter = (to: string) => {
    setPassword("");
    setCode("");
    runSessionChangeCleanups();
    router.replace(to);
    router.refresh();
  };

  const refuse = (refusal: Problem, field: Field) => {
    setProblem(refusal);
    setFocus({ on: field });
  };

  const askForMail = async (address: string, again: boolean) => {
    const answer = await askForSignInMail(address, returnPath);

    if (answer.ok) {
      setAskedFor(address);
      setCode("");
      setSentAgain(again);
      setStep("code");
      setFocus({ on: "heading" });

      return;
    }

    if (answer.code === "SIGN_IN_LINK_INVALID") {
      showAddress({
        email: address,
        withPassword: false,
        problem: EMAIL_INVALID,
      });

      return;
    }

    refuse(MAIL_UNAVAILABLE, again ? "code" : "email");
  };

  const takeCodeAnswer = (answer: SignInAnswer) => {
    if (answer.ok) {
      enter(safeNextParam(answer.to) ?? portalPath);
    } else if (answer.code === "SIGN_IN_UNFINISHED") {
      showAddress({
        email: askedFor,
        withPassword: false,
        problem: UNFINISHED,
      });
    } else {
      refuse(CODE_PROBLEMS.get(answer.code) ?? SIGN_IN_UNAVAILABLE, "code");
    }
  };

  const takePasswordAnswer = (answer: SignInAnswer) => {
    if (answer.ok) {
      enter(returnPath ?? portalPath);
    } else {
      refuse(
        PASSWORD_PROBLEMS.get(answer.code) ?? SIGN_IN_UNAVAILABLE,
        "password",
      );
    }
  };

  const submitAddress = (event: React.SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const address = email.trim();

    if (asksForPassword) {
      runDetached(
        run("password", async () => {
          takePasswordAnswer(await signInWithPassword(address, password));
        }),
      );
    } else {
      runDetached(run("mail", () => askForMail(address, false)));
    }
  };

  const mailInsteadOfPassword = () => {
    if (emailRef.current?.reportValidity()) {
      runDetached(run("mail", () => askForMail(email.trim(), false)));
    }
  };

  const submitCode = (event: React.SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    runDetached(
      run("code", async () => {
        takeCodeAnswer(await signInWithCode(code));
      }),
    );
  };

  const sendAgain = () => {
    if (askedFor === "") {
      showAddress({ email: "", withPassword: false });
    } else {
      runDetached(run("mail", () => askForMail(askedFor, true)));
    }
  };

  const signOut = () => {
    runDetached(
      run("sign-out", async () => {
        await signOutClientSession({
          redirectTo: signedOutPath(returnPath),
          notify: (message) =>
            setProblem({ message, fields: [], offerSignOut: true }),
        });
      }),
    );
  };

  const notice = endReason ? (
    <AuthMessage tone="info">{SESSION_END_NOTICE[endReason]}</AuthMessage>
  ) : null;

  const problemMessage =
    problem === null ? null : (
      <AuthMessage id={problemId} tone="error">
        {problem.message}
      </AuthMessage>
    );

  if (step === "address") {
    return (
      <AuthShell>
        <AccountClosureNotice />
        <AuthCard>
          <AuthCardHeader>
            <AuthMark />
            <AuthCardTitle>{title}</AuthCardTitle>
            <AuthCardDescription>{subtitle}</AuthCardDescription>
          </AuthCardHeader>
          <AuthCardContent>
            {notice}
            <form className="flex flex-col gap-4" onSubmit={submitAddress}>
              <div className="flex flex-col gap-2">
                <AuthLabel htmlFor={emailId}>Email</AuthLabel>
                <AuthInput
                  ref={emailRef}
                  id={emailId}
                  type="email"
                  autoComplete="email"
                  maxLength={320}
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="you@example.com"
                  readOnly={isBusy}
                  aria-invalid={invalid("email")}
                  aria-describedby={describedBy}
                  required
                />
              </div>
              {asksForPassword ? (
                <PasswordField
                  id={passwordId}
                  inputRef={passwordRef}
                  value={password}
                  readOnly={isBusy}
                  invalid={invalid("password")}
                  describedBy={describedBy}
                  onChange={setPassword}
                />
              ) : null}
              {problemMessage}
              <AuthButton
                type="submit"
                loading={task === (asksForPassword ? "password" : "mail")}
                disabled={isBusy}
              >
                {asksForPassword ? "Sign in" : "Email me a link"}
              </AuthButton>
              {asksForPassword ? (
                <AuthButton
                  variant="secondary"
                  loading={task === "mail"}
                  disabled={isBusy}
                  onClick={mailInsteadOfPassword}
                >
                  Email me a link
                </AuthButton>
              ) : (
                <AuthButton
                  variant="ghost"
                  disabled={isBusy}
                  onClick={() => showAddress({ email, withPassword: true })}
                >
                  Use a password instead
                </AuthButton>
              )}
            </form>
            <p className="text-center text-sm text-muted-foreground">
              No account yet? Ask for the email. Using it creates one.
            </p>
          </AuthCardContent>
        </AuthCard>
      </AuthShell>
    );
  }

  return (
    <AuthShell>
      <AccountClosureNotice />
      <AuthCard>
        <AuthCardHeader>
          <AuthMark icon={<Mail />} />
          <AuthCardTitle
            ref={headingRef}
            tabIndex={-1}
            className="max-w-full self-center outline-none focus-visible:ring-0 focus-visible:ring-offset-0"
          >
            Check your email
          </AuthCardTitle>
          <AuthCardDescription>{`Sign in to ${organization}`}</AuthCardDescription>
        </AuthCardHeader>
        <AuthCardContent>
          {notice}
          <AuthMessage tone="info">
            <p>{onTheirWay(askedFor)}</p>
            {sentAgain ? <p>Only the newest email works.</p> : null}
          </AuthMessage>
          <form className="flex flex-col gap-4" onSubmit={submitCode}>
            <div className="flex flex-col gap-2">
              <AuthLabel htmlFor={codeId}>Code from the email</AuthLabel>
              <AuthInput
                ref={codeRef}
                id={codeId}
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={64}
                value={code}
                onChange={(event) => setCode(event.target.value)}
                placeholder="1234 5678"
                readOnly={isBusy}
                aria-invalid={invalid("code")}
                aria-describedby={describedBy}
                required
              />
            </div>
            {problemMessage}
            {problem?.offerSignOut ? (
              <AuthButton
                variant="secondary"
                disabled={isBusy}
                onClick={signOut}
              >
                Sign out
              </AuthButton>
            ) : null}
            <AuthButton
              type="submit"
              loading={task === "code"}
              disabled={isBusy}
            >
              Sign in
            </AuthButton>
          </form>
          <div className="flex flex-col gap-2">
            <AuthButton
              variant="secondary"
              loading={task === "mail"}
              disabled={isBusy}
              onClick={sendAgain}
            >
              Send a new email
            </AuthButton>
            <AuthButton
              variant="ghost"
              disabled={isBusy}
              onClick={() => showAddress({ email: "", withPassword: false })}
            >
              Use another address
            </AuthButton>
            <AuthButton
              variant="ghost"
              disabled={isBusy}
              onClick={() =>
                showAddress({ email: askedFor, withPassword: true })
              }
            >
              Use a password instead
            </AuthButton>
          </div>
          <p className="text-sm text-muted-foreground">{HELP}</p>
        </AuthCardContent>
      </AuthCard>
    </AuthShell>
  );
}
