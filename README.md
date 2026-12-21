# ScreenPilot

**Real-Time Multimodal AI Desktop Assistant & Serverless Cloud Backend**

ScreenPilot is a cross-layer **Electron + TypeScript** desktop assistant and **serverless AWS/Supabase backend** engineered for low-latency live voice transcription, intelligent screen-change analysis, independent answer verification, and privacy-first on-device routing.

> **Engineering Highlights:** `399 ms` P50 warm first-token latency · `68%` faster idle-recovery via speech-triggered warm-up · `~0 ms` live transcription overhead on a metered Deepgram WebSocket relay · On-device quantized `MiniLM-L6-v2` ONNX routing · Coarse `32×18` RGB grid fingerprinting with localized motion suppression · `74` automated backend tests on embedded PostgreSQL (PGlite).

---

## Note on Repository Scope

This is a **curated public engineering showcase** extracted from a private product repository. It includes:
- Complete system design, **Architecture Decision Records ([`docs/DECISIONS.md`](docs/DECISIONS.md))**, **benchmark data ([`docs/BENCHMARKS.md`](docs/BENCHMARKS.md))**, and **security posture ([`docs/SECURITY.md`](docs/SECURITY.md))**.
- Representative production modules for the **streaming gateway**, **provider failover**, **content-free telemetry**, **adaptive warm-up controller**, **public-topic search**, and **screen-change detection**.
- Sanitized **AWS SAM / CloudFormation** infrastructure templates and **executable unit tests**.

Proprietary desktop UI code, system prompts, ONNX routing weights/feedback data, database migrations, and internal admin tooling are kept private.

---

## System Architecture

```mermaid
flowchart LR
  subgraph Desktop["Desktop Client (Electron + React + TypeScript)"]
    UI["Floating Assistant UI"]
    Audio["Audio Capture & Adaptive Debounce"]
    Screen["32x18 RGB Change Detector & Settlement"]
    ONNX["Local MiniLM-L6-v2 (ONNX)"]
    Prep["Speech-Triggered Prep Controller"]
  end

  subgraph Cloud["Cloud Backend (AWS ap-south-1 + Supabase)"]
    Lambda["AWS Lambda Streaming Gateway (Node.js 24, NDJSON)"]
    Relay["Metered Audio Relay (WebSocket)"]
    DB["Supabase Auth + PostgreSQL (RLS & Atomic Ledger)"]
    SM["AWS Secrets Manager"]
  end

  subgraph Providers["AI, Speech & Search Providers"]
    Bedrock["Amazon Bedrock (GPT-OSS-120B, Qwen3-VL-235B)"]
    DG["Deepgram Nova-3"]
    Search["TinyFish / Tavily / Serper / Brave"]
  end

  UI --> Audio & Screen
  Audio --> ONNX & Prep
  Audio --> Relay --> DG
  Screen & ONNX & Prep --> Lambda
  Lambda --> DB
  Relay --> DB
  SM -.-> Lambda & Relay
  Lambda --> Bedrock
  Lambda --> Search
```

See **[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)** for full request flows, settlement guarantees, and screen-change hashing details.

---

## How Screen-Change Detection Works

Rather than running expensive vision models on every frame—or failing on minor compression jitter with raw SHA-256 pixel hashing—ScreenPilot uses a lightweight **two-layer spatial fingerprint** ([`highlights/desktop/screenshot-fingerprint.ts`](highlights/desktop/screenshot-fingerprint.ts) & [`change-detector.ts`](highlights/desktop/change-detector.ts)):

1. **Coarse `32 × 18` RGB Grid Fingerprint (not naive pHash):**
   - Samples `4 × 4` points per cell (`16` RGB samples/cell × `576` cells = **`1,728` bytes** per frame).
   - Stores mean `(R, G, B)` per cell inside a compact `Uint8Array`.
   - Computes per-cell mean absolute RGB delta against the baseline and flags a cell as changed when delta ≥ **`14`**.
2. **SHA-256 Identity Hash of the Fingerprint:**
   - Hashes the `1,728`-byte grid fingerprint (not the raw multi-megabyte screenshot) with `SHA-256` for fast equality and cache lookups.
3. **Localized `MotionRegion` Suppression:**
   - Tracks repeated changes across `5` consecutive samples. If movement stays confined inside a small bounding box (`< 6 × 4` cells—such as a blinking cursor, timer, or spinner), normal settling is preserved and duplicate vision calls are suppressed.
   - Any movement **outside** that bounding box immediately resets suppression and triggers normal frame settlement.

---

## Verified Staging Benchmarks (`ap-south-1` Mumbai)

All results were measured against live AWS Lambda, Supabase, Bedrock, and Deepgram staging services and 100% correlated with CloudWatch Logs. Full tables and methodology: **[`docs/BENCHMARKS.md`](docs/BENCHMARKS.md)**.

### Warm Gateway Latency (`listen`, 20 requests)
| Metric | P50 | P95 |
|---|---:|---:|
| Authentication (`authMs`, cached JWKS) | `1 ms` | `20 ms` |
| Atomic Credit Reservation (`reservationMs`) | `38 ms` | `102 ms` |
| Bedrock `gpt-oss-120b` (`generationMs`) | `287 ms` | `431 ms` |
| Settlement (`settlementMs`, post-stream) | `31 ms` | `53 ms` |
| **Client First Token (End-to-End)** | **`399 ms`** | **`505 ms`** |

### Concurrency Scaling (`listen`, 20 requests per batch)
| Concurrency | Success / Failed / Charged | First Token P50 | First Token P95 | Model Gen P50 |
|---:|---:|---:|---:|---:|
| 1 | `20 / 0 / 20` | `399 ms` | `505 ms` | `287 ms` |
| 2 | `20 / 0 / 20` | `410 ms` | `1,154 ms` | `313 ms` |
| 5 | `20 / 0 / 20` | `419 ms` | `1,562 ms` | `308 ms` |

### Key Optimization Results
- **Idle-gap warm-up (`listen-ready`):** Cut first-token latency after idle from **`1,823 ms` → `577 ms`** (**68% faster**) at **0 credits**.
- **Metered Deepgram WebSocket relay:** Live transcription matched direct streaming (**`1,537–1,554 ms`** hosted vs. **`1,563 ms`** direct) and passed continuous **65-second** streaming with automatic reservation renewal.

---

## Showcase Map

```text
ScreenPilot/
├── README.md
├── package.json
├── docs/
│   ├── ARCHITECTURE.md           # End-to-end architecture, streaming lifecycle & screen-change hashing
│   ├── BENCHMARKS.md             # Full latency, concurrency, idle-gap & relay benchmark tables
│   ├── DECISIONS.md              # Architecture Decision Records (trade-offs backed by measurements)
│   └── SECURITY.md               # IAM, Secrets Manager, IMDSv2, privacy & content-free logging
└── highlights/
    ├── desktop/
    │   ├── screenshot-fingerprint.ts   # 32x18 RGB grid fingerprinting & cell delta measurement
    │   └── change-detector.ts          # SHA-256 fingerprint hashing & MotionRegion suppression
    ├── gateway/
    │   ├── gateway.ts                  # Request parser, auth, NDJSON streaming, reserve/settle
    │   ├── providers.ts                # UTF-8 SSE decoder & capacity-only (429/503) failover
    │   ├── diagnostics.ts              # Fixed-schema, content-free CloudWatch telemetry
    │   ├── listen-preparation.ts       # Speech-triggered adaptive warm-up controller
    │   └── search.ts                   # Public-topic allowlist, cooldown & provider failover
    ├── infrastructure/
    │   ├── template.yaml               # AWS SAM / CloudFormation streaming Lambda gateway
    │   └── relay-staging.json          # Zero-inbound-port, IMDSv2, auto-terminating EC2 host
    └── tests/
        ├── gateway.check.ts
        ├── providers.check.ts
        ├── listen-preparation.check.ts
        ├── diagnostics.check.ts
        └── search.check.ts
```

---

## Running the Showcase Tests

Requires **Node.js ≥ 24** (uses built-in TypeScript stripping and `node:test`).

```bash
npm test
```

> Note: `gateway.ts` imports `@supabase/supabase-js` for live database access; the standalone unit tests in `highlights/tests/` mock network/database layers directly. To run `gateway.check.ts` directly with TypeScript execution, install dependencies (`npm install`) or run individual dependency-free suites with `node --test`.

---

## Tech Stack

- **Desktop:** Electron, React, TypeScript, Vite, Vitest
- **On-Device ML:** `onnxruntime-node`, quantized MiniLM-L6-v2 embeddings
- **Cloud & IaC:** Node.js 24, AWS Lambda (`RESPONSE_STREAM`), AWS SAM / CloudFormation, AWS EC2 + SSM, AWS Secrets Manager
- **Data & Auth:** Supabase Auth, PostgreSQL (RLS, atomic RPCs), PGlite (embedded test DB)
- **AI & Speech:** Amazon Bedrock (`openai.gpt-oss-120b`, `qwen.qwen3-vl-235b-a22b-instruct`, `nvidia.nemotron-nano-12b-v2`), Deepgram Nova-3, Google Gemini (optional fallback)
- **Verification Search:** TinyFish, Tavily, Serper, Brave (sanitized public-topic lookups only)
