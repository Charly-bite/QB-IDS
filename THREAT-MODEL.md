# Threat model: Panel Control (qb-ids)
<!-- threat-model-format: 1 -->

## System
Next.js 16 (`panel-control-app`) NOC/IT monitoring and network management dashboard connecting to MSSQL/MySQL, LibreNMS, NetBox, Nmap API, WMI, SMB, ARP/ICMP/TCP probes, Wake-on-LAN, and remote Windows shutdown. Test suites (`**/__tests__/**`, `src/test-utils/**`) and build artifacts do not ship. Deployed on internal corporate LAN/Tailscale without an observed reverse-proxy authentication layer (assumed).

## Principals
- P1 Unauthenticated client reaching the Next.js HTTP port (assumed): controls HTTP method, URL, headers, query parameters, and JSON request bodies. Trusted for: nothing.
- P2 Monitored network host or upstream NMS/IPAM service response (LibreNMS, NetBox, Nmap API, WMI, SMB, HTTP, SSL, SNMP, mDNS, SSDP): controls returned strings, banners, hostnames, and JSON payloads. Trusted for: nothing.
- P3 Authorized IT/NOC operator using the web dashboard UI (assumed): controls UI-triggered scans and remediation requests. Trusted for: authorized monitoring and device remediation actions.

## Assets
- A1 OS command execution integrity on the dashboard host.
- A2 Availability and integrity of managed LAN Windows endpoints (remote shutdown, WMI, Wake-on-LAN).
- A3 MSSQL/MySQL credentials, connection configuration, and internal network inventory data.
- A4 Upstream LibreNMS, NetBox, and Nmap API tokens and internal topology metadata.

## Wanted
- W1 OS command injection or arbitrary command/argument execution via route parameters or host strings (assumed). Where: S1, S2. Why: unvalidated user input reaching shell/WMI/WOL execution causes direct host or LAN compromise.
- W2 Unauthenticated access to destructive or privileged operational endpoints (`shutdown`, `wmi`, `wol`, `netbox/sync`, `network/update`, `librenms` delete) (assumed). Where: S1. Why: exposes host management and LAN shutdown controls without authorization.
- W3 SSRF or upstream API URL/query injection into LibreNMS, NetBox, Nmap, or HTTP probes (assumed). Where: S1, S2. Why: lets callers pivot into internal HTTP/SNMP services or leak upstream API credentials.
- W4 SQL injection or hardcoded credential/connection-detail exposure in database code or error responses (assumed). Where: S1, S2. Why: compromises inventory DB integrity and exposes privileged DB access.
- W5 Stored or reflected XSS from untrusted device banners, hostnames, or NMS strings rendered in UI (assumed). Where: S3. Why: executes script in operator browser sessions.

## Not wanted
<!-- Initial draft: owner has not yet recorded accepted risks or non-actionable classes. -->

## Validation
- V1 Every finding must name the HTTP request or probe response input, the principal (`P1` or `P2`), the exact source path from handler/entry point to sink, and the missing or bypassed control.
- V2 Static read-only unit review only (no live execution against production hosts, databases, or endpoints).

## Surfaces
### S1 Next.js API Routes
- paths: `src/app/api/**/*.ts`
- reached by: P1, P3
- input: HTTP method, URL path, query strings, headers, and JSON request bodies (`ip`, `action`, `subnet`, `id`, `gateway`, `community`, sync payloads).
- invariants:
  - I1 `POST /api/network/shutdown` restricts `action` to `['shutdown', 'restart', 'abort']` and checks that `ip` is a non-empty string. Enforced: `src/app/api/network/shutdown/route.ts` `POST`.
  - I2 `GET /api/nmap` checks required query parameters (`id`, `ip`, `subnet`) for their respective actions. Enforced: `src/app/api/nmap/route.ts` `GET`.
  - I3 `POST /api/network/wmi` checks that `ip` is a non-empty string before calling `queryWMI`. Enforced: `src/app/api/network/wmi/route.ts` `POST`.
- sinks: `child_process.exec`, outbound `fetch`, database queries, WMI/shutdown/Wake-on-LAN operations.

### S2 Probes, Database & Upstream Clients
- paths: `src/lib/**/*.ts`, `next.config.ts`
- reached by: P1 (via S1), P2
- input: Host/IP/port arguments forwarded from `S1` and raw network/API responses returned by `P2`.
- invariants:
  - I4 Database access reuses a single pooled MSSQL connection (`max: 5`). Enforced: `src/lib/db.ts` `getPool`.
- sinks: Shell/PowerShell/WMI command execution, SQL statements, outbound HTTP/SNMP/SMB probes, raw socket/banner parsing.

### S3 Web Dashboard Frontend
- paths: `src/app/*.tsx`, `src/components/**/*.tsx`
- reached by: P3 viewing P2/S1 data
- input: API responses from `S1` containing device names, banners, alerts, logs, and topology data.
- invariants:
  - I5 React JSX text interpolation escapes HTML characters by default. Enforced: `src/components/**/*.tsx`.
- sinks: Raw HTML/DOM injection APIs, unsafe URL schemes, client-side fetches.

## Global invariants
- G1 Dynamic API routes disable Next.js response caching via `export const dynamic = 'force-dynamic'`. Enforced: `src/app/api/librenms/route.ts` and `src/app/api/nmap/route.ts`.
