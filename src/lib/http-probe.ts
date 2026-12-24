/**
 * HTTP Banner Probe — fetches page title and server headers from web-enabled devices.
 * Identifies device type from web interface (FortiGate, Synology, IIS, printers, etc.)
 */

export interface HTTPProbeResult {
  ip: string;
  httpTitle: string | null;
  httpServer: string | null;
  statusCode: number | null;
  redirectUrl: string | null;
  protocol: 'http' | 'https' | null;
}

const MAX_HTTP_BODY_BYTES = 64 * 1024;

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  const bodyStream = (response as { body?: ReadableStream<Uint8Array> | null }).body;
  if (bodyStream && typeof bodyStream.getReader === 'function') {
    const reader = bodyStream.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (total < maxBytes) {
        const { done, value } = await reader.read();
        if (done || !value) break;
        const remaining = maxBytes - total;
        const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
        chunks.push(slice);
        total += slice.byteLength;
        if (value.byteLength >= remaining) {
          await reader.cancel().catch(() => {});
          break;
        }
      }
    } finally {
      reader.releaseLock();
    }
    return Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength))).toString('utf-8');
  }
  const text = await response.text();
  return text.slice(0, maxBytes);
}

/**
 * Probe a single host for HTTP/HTTPS info.
 * Tries HTTPS first (port 443), falls back to HTTP (port 80).
 */
export async function probeHTTP(
  ip: string,
  openPorts: number[]
): Promise<HTTPProbeResult> {
  const result: HTTPProbeResult = {
    ip,
    httpTitle: null,
    httpServer: null,
    statusCode: null,
    redirectUrl: null,
    protocol: null,
  };

  const hasHTTPS = openPorts.includes(443) || openPorts.includes(8443);
  const hasHTTP = openPorts.includes(80) || openPorts.includes(8080);

  // Try HTTPS first, then HTTP
  const urls: string[] = [];
  if (hasHTTPS) urls.push(`https://${ip}${openPorts.includes(8443) ? ':8443' : ''}`);
  if (hasHTTP) urls.push(`http://${ip}${openPorts.includes(8080) ? ':8080' : ''}`);

  for (const url of urls) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 4000);
    try {
      const response = await fetch(url, {
        signal: controller.signal,
        redirect: 'manual',
        headers: {
          'User-Agent': 'PanelControl/1.0 NetworkScanner',
          'Accept': 'text/html',
        },
        ...(url.startsWith('https') ? { dispatcher: undefined } : {}),
      });

      result.statusCode = response.status;
      result.protocol = url.startsWith('https') ? 'https' : 'http';

      // Get server header
      result.httpServer = response.headers.get('server') || null;

      // Get redirect URL
      if (response.status >= 300 && response.status < 400) {
        result.redirectUrl = response.headers.get('location') || null;
      }

      // Extract bounded page title under active abort timeout
      try {
        const body = await readBoundedText(response, MAX_HTTP_BODY_BYTES);
        const titleMatch = body.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
        if (titleMatch && titleMatch[1]) {
          result.httpTitle = titleMatch[1]
            .replace(/[\r\n\t]+/g, ' ')
            .replace(/&amp;/g, '&')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(parseInt(n)))
            .trim()
            .substring(0, 150);
        }
      } catch { /* body read failed */ }

      // If we got useful data, stop trying other protocols
      if (result.httpTitle || result.httpServer) break;
    } catch {
      // Connection refused, timeout, SSL error — try next
      continue;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  return result;
}

/**
 * Batch-probe multiple hosts for HTTP info.
 */
export async function probeHTTPBatch(
  hosts: { ip: string; openPorts: number[] }[],
  batchSize: number = 15,
  onProgress?: (done: number, total: number) => void
): Promise<HTTPProbeResult[]> {
  const results: HTTPProbeResult[] = [];

  for (let i = 0; i < hosts.length; i += batchSize) {
    const batch = hosts.slice(i, i + batchSize);
    const batchResults = await Promise.all(
      batch.map(h => probeHTTP(h.ip, h.openPorts))
    );
    results.push(...batchResults);
    onProgress?.(Math.min(i + batchSize, hosts.length), hosts.length);
  }

  return results;
}
