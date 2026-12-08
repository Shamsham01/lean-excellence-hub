/** A verified TOTP factor at AAL1 must be challenged before a password change. */

export function verifiedTotpFactorId(
  factors:
    | ReadonlyArray<{ id?: string | null; status?: string | null }>
    | null
    | undefined,
): string | null {
  const factor = factors?.find(
    (item) =>
      item.status === "verified" &&
      typeof item.id === "string" &&
      item.id.length > 0,
  );
  return factor?.id ?? null;
}

/**
 * AAL2 is the only level that may change the password when a verified TOTP
 * factor exists. AAL1, and a missing level, still have to pass the challenge.
 */
export function passwordUpdateNeedsAuthenticator(input: {
  currentLevel: string | null | undefined;
  verifiedTotpFactorId: string | null;
}): boolean {
  return (
    input.verifiedTotpFactorId !== null && input.currentLevel !== "aal2"
  );
}
