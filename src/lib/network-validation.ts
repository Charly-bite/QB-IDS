const IPV4_REGEX = /^(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const SUBNET_PREFIX_REGEX = /^(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){2}$/;
const IDENTIFIER_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;
const SAFE_DEVICE_KEY_REGEX = /^[a-zA-Z0-9._-]{1,128}$/;
const POSITIVE_INT_REGEX = /^[1-9]\d{0,11}$/;
const SNMP_COMMUNITY_REGEX = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,63}$/;
const INTERNAL_HOSTNAME_REGEX = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.(?:local|lan|internal|home))?$/;
const FORBIDDEN_MESSAGE_CHARS = /[\x00-\x1f\x7f"\\&|;><`$]/;

/** Validate strict dotted-quad IPv4 address (4 octets, 0-255 each). */
export function isValidIPv4(value: unknown): value is string {
  return typeof value === 'string' && IPV4_REGEX.test(value);
}

/** Validate strict RFC1918 private or loopback IPv4 address (disallows cloud metadata 169.254.0.0/16 and public IPs). */
export function isValidPrivateIPv4(value: unknown): value is string {
  if (!isValidIPv4(value)) return false;
  const [a, b] = value.split('.').map(Number);
  return (
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a === 127
  );
}

/** Validate strict 3-octet /24 IPv4 subnet prefix (e.g. "192.168.2"). */
export function isValidSubnetPrefix(value: unknown): value is string {
  return typeof value === 'string' && SUBNET_PREFIX_REGEX.test(value);
}

/** Validate strict RFC1918 3-octet /24 IPv4 subnet prefix (e.g. "192.168.2"). */
export function isValidPrivateSubnetPrefix(value: unknown): value is string {
  if (!isValidSubnetPrefix(value)) return false;
  const [a, b] = value.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/** Validate RFC1918 private CIDR range capped at /24../32 (max 256 hosts). */
export function isValidPrivateCidr(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const parts = value.split('/');
  if (parts.length !== 2) return false;
  const [ipPart, maskPart] = parts;
  if (!/^(2[4-9]|3[0-2])$/.test(maskPart)) return false;
  return isValidPrivateIPv4(ipPart) && !ipPart.startsWith('127.');
}

/** Validate Nmap scan target: private/loopback IPv4 or private /24../32 CIDR. */
export function isValidPrivateNmapTarget(value: unknown): value is string {
  return isValidPrivateIPv4(value) || isValidPrivateCidr(value);
}

/** Validate alphanumeric identifier token without path separators or query chars. */
export function isValidIdentifier(value: unknown): value is string {
  return typeof value === 'string' && IDENTIFIER_REGEX.test(value);
}

/** Validate hostname/device identifier safe for single URL path segment (rejects '..'). */
export function isValidSafeDeviceKey(value: unknown): value is string {
  return typeof value === 'string' && SAFE_DEVICE_KEY_REGEX.test(value) && !value.includes('..');
}

/** Validate strict positive integer ID string or finite positive safe integer. */
export function isValidPositiveIntId(value: unknown): value is string | number {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0;
  }
  return typeof value === 'string' && POSITIVE_INT_REGEX.test(value);
}

/** Validate SNMP community string without leading dash or whitespace/shell chars. */
export function isValidSnmpCommunity(value: unknown): value is string {
  return typeof value === 'string' && SNMP_COMMUNITY_REGEX.test(value);
}

/**
 * Validate and normalize /api/health probe target to an internal origin URL.
 * Rejects loopback, link-local metadata, credentials, queries, fragments, paths, and public domains.
 */
export function sanitizeHealthTargetUrl(value: unknown): URL | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || /[\s@?#\\]/.test(trimmed)) return null;

  const hasHttpScheme = /^https?:\/\//i.test(trimmed);
  if (!hasHttpScheme && trimmed.includes('://')) return null;

  let parsed: URL;
  try {
    parsed = new URL(hasHttpScheme ? trimmed : `http://${trimmed}`);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  if (parsed.pathname !== '/' && parsed.pathname !== '') return null;

  const host = parsed.hostname.toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host === '0.0.0.0' || host === 'metadata' || host.startsWith('metadata.')) {
    return null;
  }
  if (host.startsWith('[') || host.includes(':')) {
    return null;
  }

  if (isValidIPv4(host)) {
    const [a, b] = host.split('.').map(Number);
    const isRfc1918 = a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
    if (!isRfc1918) return null;
    return parsed;
  }

  if (!INTERNAL_HOSTNAME_REGEX.test(host)) return null;
  return parsed;
}

/** Escape a CSV cell value and neutralize spreadsheet formula prefixes (=, +, -, @, tab, CR). */
export function escapeCsvCell(value: string | null | undefined | number | boolean): string {
  if (value === null || value === undefined) return '';
  let str = String(value);
  if (/^(?:[\t\r]|[ ]*[=+\-@])/.test(str)) {
    str = `'${str}`;
  }
  if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/** Validate remote shutdown banner text without control or shell metacharacters. */
export function isValidShutdownMessage(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 200 && !FORBIDDEN_MESSAGE_CHARS.test(value);
}
