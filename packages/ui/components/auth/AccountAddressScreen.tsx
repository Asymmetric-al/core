"use client";

import { MailRequestScreen } from "./ForgotPasswordScreen";

export function AccountAddressScreen() {
  return (
    <MailRequestScreen
      title="Find your donor account"
      subtitle="Each organization you give to has its own address for donor accounts. Enter your email address, usually the one your gift receipts go to, and we’ll email you the address of your account."
      loginHref="/login"
      endpoint="/api/auth/account-address"
      unavailableCode="ACCOUNT_ADDRESS_UNAVAILABLE"
      failedMessage="The email couldn’t be sent. Try again in a moment."
      sentNote={(address) => `Any email goes to ${address}.`}
      submitLabel="Email me the address of my account"
      againLabel="Try another email address"
    />
  );
}
