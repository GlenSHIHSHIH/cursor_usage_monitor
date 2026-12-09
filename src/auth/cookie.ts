const ENCODED_SEPARATOR = "%3A%3A";

export function synthesizeSessionCookie(userId: string, accessToken: string): string {
  return `WorkosCursorSessionToken=${userId}${ENCODED_SEPARATOR}${accessToken}`;
}

export function bearerFromSessionCookie(cookie: string): string | null {
  const trimmed = cookie.trim();
  if (!trimmed) return null;
  const encodedAt = trimmed.indexOf(ENCODED_SEPARATOR);
  if (encodedAt >= 0) return tokenAfter(trimmed, encodedAt + ENCODED_SEPARATOR.length);
  const rawAt = trimmed.indexOf("::");
  if (rawAt >= 0) return tokenAfter(trimmed, rawAt + 2);
  const bare = trimmed.split(";")[0]?.trim() ?? "";
  return bare.split(".").length === 3 && !bare.includes("=") ? bare : null;
}

function tokenAfter(value: string, start: number): string | null {
  const token = value.slice(start).split(";")[0]?.trim() ?? "";
  return token || null;
}
