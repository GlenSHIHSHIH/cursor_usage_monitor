import type { JwtClaims } from "./types";

export function decodeJwtClaims(token: string): JwtClaims | null {
  const parts = token.split(".");
  if (parts.length < 2 || !parts[1]) return null;
  try {
    const parsed: unknown = JSON.parse(decodeBase64Url(parts[1]));
    if (!isRecord(parsed)) return null;
    const claims: {
      sub?: string;
      exp?: number;
      iat?: number;
      email?: string;
    } = {};
    if (typeof parsed.sub === "string") claims.sub = parsed.sub;
    if (typeof parsed.exp === "number" && Number.isFinite(parsed.exp)) claims.exp = parsed.exp;
    if (typeof parsed.iat === "number" && Number.isFinite(parsed.iat)) claims.iat = parsed.iat;
    if (typeof parsed.email === "string") claims.email = parsed.email;
    return claims;
  } catch {
    return null;
  }
}

export function userIdFromSub(sub: string): string {
  const separator = sub.lastIndexOf("|");
  return separator >= 0 ? sub.slice(separator + 1) : sub;
}

export function maskSecret(value: string): string {
  if (value.length <= 8) return "****";
  return `${value.slice(0, 4)}...${value.slice(-4)}`;
}

export function maskEmail(email: string): string {
  const at = email.indexOf("@");
  if (at <= 0) return maskSecret(email);
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  if (!domain) return maskSecret(email);
  const visible = local.length <= 1 ? "*" : `${local[0]}***${local[local.length - 1]}`;
  return `${visible}@${domain}`;
}

function decodeBase64Url(segment: string): string {
  const normalized = segment.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized.padEnd(normalized.length + ((4 - (normalized.length % 4)) % 4), "=");
  return Buffer.from(padded, "base64").toString("utf8");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
