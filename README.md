# QB-IDS — Enterprise Network Intrusion Detection & SOC Telemetry Dashboard

A lightweight, self-hosted **Network Intrusion Detection System (IDS), Active Honeypot Monitor & Executive SOC Console** built with **Next.js (TypeScript)**, SQL telemetry connectors, and containerized deployment (`docker-compose`) for resource-constrained industrial and SME networks.

## Key Capabilities
- **Real-Time Security Telemetry UI:** Unified Next.js App Router dashboard surfacing anomalous connections, credential brute-force attempts, perimeter alerts, and host availability without commercial SIEM license overhead.
- **Hybrid Database & Log Correlation:** Integrates SQL-backed operational logs (`mssql` / `mysql2`) with network sensor telemetry and active honeypot triggers.
- **Local-First, Zero-Cloud Architecture:** Designed to run on-premises over encrypted private meshes (WireGuard / Tailscale) and FortiGate perimeters so sensitive operational logs never leave the organization.
- **Containerized & Testable:** Ships with `docker-compose.phase1.yml` and Vitest (`vitest.config.ts`) test scaffolding.

## Architecture Overview
- **Frontend & API Layer:** Next.js + React + TypeScript (`src/`, `next.config.ts`)
- **Telemetry Storage:** SQL connectors (`mssql`, `mysql2`)
- **Deployment:** Docker Compose (`docker/`, `docker-compose.phase1.yml`)
- **Testing:** Vitest (`vitest.config.ts`)

## Quick Start
```bash
npm install
npm run dev
# Or containerized deployment:
docker compose -f docker-compose.phase1.yml up --build
```

## Security & Privacy Notice
All production credentials, private IP ranges, and corporate database schemas are excluded from this public repository. Configure `.env.local` for local deployment.

## Author
**Carlos Alberto Aceves Cabrera** — B.S. Cybersecurity, Universidad de Guadalajara (CUGDL) | [ORCID 0009-0009-5874-9093](https://orcid.org/0009-0009-5874-9093) | [dory.mx](https://dory.mx)
