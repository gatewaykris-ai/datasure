export interface BrandRegexValidationResult {
  valid: boolean;
  error: string | null;
}

export interface GscBrandRegexSpec {
  expression: string;
  source: "custom_brand_regex" | "client_name_fallback";
}

/**
 * Validates an optional Brand Regex string using JavaScript's RegExp parser.
 * Strips leading RE2 inline mode flags such as `(?i)` before calling `new RegExp`
 * so both standard JS regex patterns and RE2 case-insensitive prefixes validate cleanly.
 */
export function validateBrandRegex(rawPattern: string): BrandRegexValidationResult {
  const trimmed = rawPattern.trim();
  if (!trimmed) {
    return { valid: true, error: null };
  }

  const jsCompatible = trimmed.replace(/^(?:\(\?[imsU-]+\))+/, "");
  if (!jsCompatible) {
    return {
      valid: false,
      error: "Brand regex cannot contain only flags without a pattern.",
    };
  }

  try {
    new RegExp(jsCompatible);
    return { valid: true, error: null };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Invalid regular expression.";
    return { valid: false, error: message };
  }
}

function escapeRegExpLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function ensureCaseInsensitiveRe2(pattern: string): string {
  if (/^\(\?[imsU-]*i[imsU-]*\)/.test(pattern)) {
    return pattern;
  }
  return `(?i)${pattern}`;
}

/**
 * Builds the RE2 regex expression for Google Search Console `includingRegex` /
 * `excludingRegex` query filtering. Uses the client's custom `brandRegex` when
 * provided, or falls back to a case-insensitive literal match on `clientName`.
 */
export function buildGscBrandRegex(
  brandRegex?: string | null,
  clientName?: string | null
): GscBrandRegexSpec | null {
  const cleanBrandRegex = (brandRegex ?? "").trim();
  if (cleanBrandRegex) {
    return {
      expression: ensureCaseInsensitiveRe2(cleanBrandRegex),
      source: "custom_brand_regex",
    };
  }

  const cleanClientName = (clientName ?? "").trim();
  if (cleanClientName) {
    return {
      expression: ensureCaseInsensitiveRe2(escapeRegExpLiteral(cleanClientName)),
      source: "client_name_fallback",
    };
  }

  return null;
}
