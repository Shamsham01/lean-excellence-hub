export const GRANT_ACCESS_CUSTOMER_MESSAGE =
  "Unable to grant application access. Check the role and scope are within your authority.";

export type GrantAccessErrorCode =
  | "grant_not_authorised"
  | "grant_scope_outside_site"
  | "grant_scope_unit_required"
  | "grant_role_scope_not_permitted"
  | "grant_role_not_delegable"
  | "grant_grantee_inactive"
  | "grant_authority_exceeded"
  | "grant_already_active"
  | "grant_failed";

type GrantAccessErrorFields = {
  message?: string | null;
  details?: string | null;
  hint?: string | null;
  code?: string | null;
};

function grantAccessErrorText(error: unknown): {
  text: string;
  sqlstate: string | null;
} {
  if (!error || typeof error !== "object") {
    return { text: "", sqlstate: null };
  }

  const fields = error as GrantAccessErrorFields;
  const text = [fields.message, fields.details, fields.hint]
    .filter(
      (part): part is string => typeof part === "string" && part.length > 0,
    )
    .join(" ")
    .toLowerCase();

  return {
    text,
    sqlstate: typeof fields.code === "string" ? fields.code : null,
  };
}

export function grantAccessErrorCode(error: unknown): GrantAccessErrorCode {
  const { text, sqlstate } = grantAccessErrorText(error);

  if (text.includes("role delegation is not authorised")) {
    return "grant_not_authorised";
  }
  if (text.includes("grant scope is outside authorised site boundary")) {
    return "grant_scope_outside_site";
  }
  if (
    text.includes("unit subtree grant requires scope unit") ||
    text.includes("unit subtree grants require a scope unit")
  ) {
    return "grant_scope_unit_required";
  }
  if (text.includes("role scope is not permitted")) {
    return "grant_role_scope_not_permitted";
  }
  if (text.includes("role version cannot be delegated")) {
    return "grant_role_not_delegable";
  }
  if (text.includes("grantee membership is not active")) {
    return "grant_grantee_inactive";
  }
  if (text.includes("delegated authority exceeds caller authority")) {
    return "grant_authority_exceeded";
  }
  if (sqlstate === "23505" || text.includes("access_grants_active_identity")) {
    return "grant_already_active";
  }

  return "grant_failed";
}

export function logGrantAccessError(error: unknown): GrantAccessErrorCode {
  const code = grantAccessErrorCode(error);
  const { sqlstate } = grantAccessErrorText(error);
  console.error("[grant-access]", { code, sqlstate });
  return code;
}
