const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;

/**
 * Restricts post-login redirect targets to safe app-relative paths on the same origin.
 */
export function sanitizeNextPath(raw: string | null | undefined): string {
  if (typeof raw !== 'string') {
    return '/';
  }
  const trimmed = raw.trim();
  if (
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.includes('\\') ||
    CONTROL_CHARS_RE.test(trimmed)
  ) {
    return '/';
  }
  try {
    const resolved = new URL(trimmed, 'http://localhost');
    if (
      resolved.origin !== 'http://localhost' ||
      !resolved.pathname.startsWith('/') ||
      resolved.pathname.startsWith('//') ||
      resolved.pathname.startsWith('/\\')
    ) {
      return '/';
    }
    const candidate = `${resolved.pathname}${resolved.search}${resolved.hash}`;
    if (new URL(candidate, 'http://localhost').origin !== 'http://localhost') {
      return '/';
    }
    return candidate;
  } catch {
    return '/';
  }
}
