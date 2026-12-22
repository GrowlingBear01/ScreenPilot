# ScreenPilot

**Real-Time Multimodal AI Desktop Assistant & Serverless Cloud Backend**

![Node.js](https://img.shields.io/badge/Node.js-24+-339933?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript&logoColor=white)
![Electron](https://img.shields.io/badge/Electron-Desktop-47848F?logo=electron&logoColor=white)
![AWS Lambda](https://img.shields.io/badge/AWS-Lambda_RESPONSE__STREAM-FF9900?logo=awslambda&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/Supabase-PostgreSQL_%2B_RLS-3FCF8E?logo=supabase&logoColor=white)
![ONNX](https://img.shields.io/badge/ONNX_Runtime-MiniLM--L6--v2-005CED)

ScreenPilot is a production-oriented **Electron + TypeScript** desktop assistant backed by a **serverless AWS Lambda, WebSocket Relay, and Supabase PostgreSQL** platform. It is engineered for **sub-400 ms** warm streaming responses, **on-device semantic routing**, **intelligent screen-change detection**, **atomic credit accounting**, and **privacy-first cloud architecture**.

---

## Impact at a Glance

| Metric | Measured Result | Context |
|---|---:|---|
| **Warm First-Token Latency** | **`399 ms` P50** / `505 ms` P95 | End-to-end PC → Mumbai Lambda → Supabase → Bedrock → PC |
| **Gateway Overhead** | **`~39 ms` median** | `1 ms` cached JWKS auth + `38 ms` atomic DB reservation |
| **Idle-Recovery Improvement** | **`−68%` (`1,823 → 577 ms`)** | Speech-triggered `listen-ready` warm-up at **`0` credits** |
| **Hosted Audio Relay Overhead** | **`~0 ms` live STT** | `1,537–1,554 ms` hosted vs. `1,563 ms` direct Deepgram |
| **Continuous Renewal Verified** | **`65 seconds` (`217` chunks)** | Crossed the 60 s reservation boundary without audio loss |
| **Concurrency Accuracy** | **`60 / 60` passed** | `0` failed, `0` duplicate charges across concurrency 1, 2, 5 |
| **Automated Backend Tests** | **`74` passing** | Embedded PostgreSQL (PGlite), mocked providers & telemetry |

> **Repository Scope:** This is a **curated public engineering showcase** extracted from a private product repository. It publishes the system architecture, benchmark data, Architecture Decision Records ([`docs/DECISIONS.md`](docs/DECISIONS.md)), security design ([`docs/SECURITY.md`](docs/SECURITY.md)), representative production modules, sanitized AWS IaC templates, and runnable unit tests. Proprietary UI views, system prompts, ONNX routing weights/feedback data, database migrations, and internal admin tooling remain private.

---

## The Engineering Problems Solved

Building a real-time multimodal AI assistant hits four hard engineering constraints that naive wrappers fail on:

1. **Unnecessary Vision API Costs & Screen Noise:**
   Sending every captured frame to a vision LLM burns tokens on static screens, blinking cursors, and timers. Raw SHA-256 pixel hashing triggers false positives on a single changed pixel.
   → *Solved with a deterministic **`32×18` RGB grid fingerprint**, fingerprint `SHA-256` caching, and localized **`MotionRegion` suppression**.*

2. **Idle Cold Starts & Connection Decay in Real-Time Voice:**
   Always-on Provisioned Concurrency is expensive for early scale, while continuous polling wastes requests during silence. Live benchmarks showed **Supabase HTTP connections cooling after just `30 s`** and **Lambda recycling between `5–10 min`**.
   → *Solved with a **speech-triggered `listen-ready` controller** that warms Lambda and Supabase *while* the speaker is still finishing their sentence, with zero silent polling.*

3. **Enforcing Audio Billing When Provider Tokens Stay Open:**
   Deepgram temporary tokens (`/v1/auth/grant`) only gate *initial handshake*—an established WebSocket stays open indefinitely past JWT expiry.
   → *Solved with a **pass-through WebSocket relay** that holds provider keys server-side, reserves bounded windows, renews seamlessly, and enforces immediate revocation cutoff at **`~0 ms` live overhead**.*

4. **Safe Metering, Failover & Privacy Under Concurrency:**
   Retries risk double-charging; partial streams risk billing users for failed answers; logging raw prompts creates privacy risk.
   → *Solved with **UUID-keyed idempotent reservations**, automatic refunds on empty/aborted/errored streams, **capacity-only (`429`/`503`) failover**, and **fixed-schema content-free telemetry**.*

---

## System Architecture

![ScreenPilot System Architecture](assets/blueprint-architecture.jpg)

```mermaid
flowchart LR
  subgraph Desktop["Desktop Client (Electron + React + TypeScript)"]
    UI["Assistant UI"]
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

### Real-Time Voice Pipeline (Sequence)

![Real-Time Voice Pipeline Sequence](assets/blueprint-sequence.jpg)

```mermaid
sequenceDiagram
  participant User as Desktop Client
  participant Relay as Metered WebSocket Relay
  participant DG as Deepgram Nova-3
  participant GW as AWS Lambda Gateway
  participant DB as Supabase PostgreSQL
  participant LLM as Amazon Bedrock

  User->>Relay: Open authenticated WebSocket
  Relay->>DB: Reserve initial listening window (e.g. 60s)
  Relay->>DG: Connect with server-side API key
  User->>Relay: Stream Opus/WebM chunks
  Relay-->>DG: Zero-buffer pass-through
  DG-->>User: Interim transcripts
  Note over User,GW: If idle >= 30s, fire non-billable listen-ready in background
  User-->>GW: listen-ready (0 credits, preemptable)
  GW->>DB: Warm connection & JWKS cache
  User->>GW: POST listen (UUID requestId + JWT)
  GW->>DB: Atomic reserve_service RPC
  GW->>LLM: Stream chat completion (SSE)
  LLM-->>User: Incremental NDJSON tokens (~399 ms P50)
  GW->>DB: Idempotent settle_service (commit or refund)
```

Deep dive: **[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)**

---

## Core Subsystems

### 1. Screen-Change Detection & Hashing (`highlights/desktop/`)
Implemented in [`screenshot-fingerprint.ts`](highlights/desktop/screenshot-fingerprint.ts) and [`change-detector.ts`](highlights/desktop/change-detector.ts):

- **Coarse `32 × 18` RGB Grid Fingerprint:** Divides the frame into `576` cells, averages `4 × 4` evenly spaced pixel samples per cell (`16` samples/cell), and stores mean `(R, G, B)` values in a compact **`1,728`-byte `Uint8Array`**.
- **Per-Cell Delta Threshold:** Measures mean absolute RGB delta `(ΔR + ΔG + ΔB) / 3` against the committed baseline; a cell counts as changed when delta ≥ **`14`**.
- **SHA-256 Fingerprint Identity Hash:** Computes `SHA-256` over the **`1,728`-byte fingerprint** (not the raw multi-megabyte bitmap) for fast equality checks and caching.
- **Localized `MotionRegion` Suppression:** Tracks repeated activity across `5` consecutive samples. If movement stays confined inside a small bounding box (`< 6 × 4` cells—cursors, clocks, spinners), settling stays calm and redundant vision calls are suppressed. Any movement **outside** that region immediately resets suppression.

| Approach | Blinking Cursor / Timer | Small Text Change | Memory / CPU | Used? |
|---|---|---|---|---|
| Raw Pixel `SHA-256` | False positive every frame | Detects | High (full bitmap) | No |
| Global 64-bit `pHash` / `dHash` | Usually ignores | Can miss small updates | Low | No |
| **`32×18` RGB Grid + `SHA-256` + `MotionRegion`** | **Suppressed when localized** | **Detects cell deltas ≥ 14** | **1,728 B / `< 1 ms`** | **Yes** |

![Auto Screenshot and Change Detection Pipeline](assets/blueprint-auto-screenshot.jpg)

```mermaid
flowchart LR
  subgraph Capture["Local Capture & Gating (Electron)"]
    F["Screen Frame Capture (1s sample)"]
    G["32x18 RGB Grid Fingerprint (1,728 B)"]
    H["SHA-256 Hash + MotionRegion (< 6x4)"]
    D{"Changed & Settled?"}
  end

  subgraph Vision["Vision Analysis (AWS Lambda + Bedrock)"]
    Q["Latest Frame -> Qwen3-VL-235B"]
    C["Classify Task Type"]
    SKIP["Skip & Keep Current Answer"]
    ORD["Stream Concise Answer"]
    BATCH["Chronological Batch (up to 6 frames)"]
    CODE["GPT-OSS-120B Code Generation"]
  end

  subgraph Out["Output & State"]
    UI["Stream Answer to UI"]
    BASE["Commit Baseline Fingerprint"]
  end

  F --> G --> H --> D
  H -. "localized motion" .-> F
  D -- "yes (1.5s settle)" --> Q --> C
  C -- "same / none" --> SKIP
  C -- "ordinary / MCQ" --> ORD --> UI
  C -- "long-coding" --> BATCH --> CODE --> UI
  UI --> BASE
```

### 2. Streaming Serverless Gateway (`highlights/gateway/`)
- **Strict Envelope Parsing ([`gateway.ts`](highlights/gateway/gateway.ts)):** Validates HTTP method, payload size (`≤ 5.5 MB`), UUIDs, route allowlists, image MIME/base64 rules, and strips any client-supplied privileged fields.
- **Atomic Reserve / Settle Ledger:** Every request checks active session, device lease, plan expiry, feature flags, and usage limits in a single PostgreSQL RPC before reaching any AI provider. Duplicate `requestId` values never re-invoke models or double-charge.
- **Automatic Refund Semantics:** Empty outputs, upstream errors, truncated completions, or client disconnects automatically trigger an idempotent refund (with up to 2 settlement attempts).
- **Provider Failover ([`providers.ts`](highlights/gateway/providers.ts)):** Streams UTF-8 SSE safely across arbitrary chunk boundaries, strips reasoning fields before emitting text, and fails over to a standby Bedrock key or optional Gemini fallback **only on HTTP `429` and `503` before streaming begins**. Never silently retries `401`/`403` or partial streams.

### Atomic Billing, Refund & Failover Lifecycle

![Atomic Billing, Refund and Failover Lifecycle](assets/blueprint-billing-failover.jpg)

```mermaid
flowchart LR
  subgraph Admit["Admission & Atomic Reserve (Supabase PG)"]
    REQ["POST Request (UUID requestId)"]
    JWT["Verify JWT + Active Lease"]
    RES["reserve_service RPC (Atomic)"]
    ALLOW{"Allowed?"}
    DENY["Return Denied (0 Charged)"]
  end

  subgraph Exec["Execution & Failover (AWS Lambda)"]
    P1["Primary: Bedrock Key 1 (SSE)"]
    CAP{"429 / 503 Pre-Stream?"}
    P2["Standby Key 2 / Optional Gemini"]
    ABORT["401 / 403 / Mid-Stream Error -> Abort"]
  end

  subgraph Settle["Idempotent Settlement (up to 2x)"]
    OK{"Complete Non-Empty Stream?"}
    COMMIT["settle_service (success = true) -> Commit Debit"]
    REFUND["settle_service (success = false) -> Full Refund"]
  end

  REQ --> JWT --> RES --> ALLOW
  ALLOW -- "no / duplicate" --> DENY
  ALLOW -- "yes" --> P1
  P1 -- "200 OK" --> OK
  P1 -- "pre-stream error" --> CAP
  CAP -- "yes (429/503)" --> P2 --> OK
  CAP -- "no" --> ABORT --> REFUND
  OK -- "yes" --> COMMIT
  OK -- "empty / abort" --> REFUND
```

### 3. On-Device Semantic Routing (Desktop)
- Runs a quantized **`MiniLM-L6-v2` ONNX model** (`~21.9 MiB`, 384-dim embeddings, 1 CPU thread, no GPU required) locally in the Electron main process.
- Distinguishes new questions, follow-ups, and ambient speech offline with adaptive debounce, keeping raw speech off cloud classifiers.

### 4. Speech-Triggered Adaptive Preparation (`highlights/gateway/listen-preparation.ts`)
- Triggers a non-billable `listen-ready` probe **only** after `≥ 30 s` idle and on the first meaningful interim transcript—zero silent polling.
- Defers execution by one microtask (`Promise.resolve().then(...)`) so a real request arriving in the same turn cancels the probe before touching the network.
- Isolates each session inside its own closure so stop/restart/late callbacks can never interfere with a new session, and rate-limits failures to prevent retry storms.

### 5. Privacy-Preserving Web Verification (`highlights/gateway/search.ts`)
- Optional second-pass review fetches up to 4 documentation references using **only allowlisted public-topic terms** (never raw user text or profile data).
- Supports ordered failover across **Tavily**, **Serper**, **Brave**, and **TinyFish** with a per-instance 2-second cooldown, max 2 attempts per lookup, 4-second timeout, and strict HTTPS URL validation (blocking ports, credentials, `.local`, and `.internal` hosts).

![Double-Check Review and Adaptive Web Search Pipeline](assets/blueprint-review-search.jpg)

```mermaid
flowchart LR
  subgraph Verify["Answer Verification (AWS Lambda)"]
    ANS["Generated Answer (Manual / Auto)"]
    REV["Independent Reviewer (GPT-OSS-120B / Vision)"]
    NEED{"Needs External Fact Check?"}
  end

  subgraph Search["Privacy-Filtered Web Search"]
    GATE["Public-Topic Allowlist Gate"]
    ROT["Tavily -> TinyFish -> Serper -> Brave"]
    VAL["HTTPS URL Validator (max 4 sources)"]
  end

  subgraph Verdict["Verdict & Coding Correction"]
    REV2["Second Review with Evidence"]
    VER["Verdict + Cited Sources"]
    MARK["MINIMAL_FIX / FULL_REWRITE_REQUIRED"]
    FIX["On-Demand Corrected Solution"]
  end

  ANS --> REV --> NEED
  NEED -- "no (self-contained)" --> VER
  NEED -- "yes" --> GATE --> ROT --> VAL --> REV2 --> VER
  VER --> MARK -- "user click" --> FIX
```

---

## Verified Staging Benchmarks (`ap-south-1` Mumbai)

Full methodology, sample counts, and raw comparisons: **[`docs/BENCHMARKS.md`](docs/BENCHMARKS.md)**.

### Warm Gateway Latency (`listen`, 20 requests, Concurrency 1)
| Metric | Cold Request #1 | Subsequent P50 (`n=19`) | Subsequent P95 (`n=19`) |
|---|---:|---:|---:|
| Authentication (`authMs`) | `535 ms` | **`1 ms`** | `20 ms` |
| Credit Reservation (`reservationMs`) | `386 ms` | **`38 ms`** | `102 ms` |
| Bedrock `gpt-oss-120b` (`generationMs`) | `305 ms` | **`287 ms`** | `431 ms` |
| Settlement (`settlementMs`, post-stream) | `66 ms` | **`31 ms`** | `53 ms` |
| **Client First Token (End-to-End)** | **`1,823 ms`** | **`399 ms`** | **`505 ms`** |
| **Client Total Duration** | **`1,890 ms`** | **`421 ms`** | **`534 ms`** |

### Concurrency Scaling (`listen`, 20 requests per batch)
| Concurrency | Passed / Failed / Charged | First Token P50 | First Token P95 | Bedrock P50 |
|---:|---:|---:|---:|---:|
| 1 | `20 / 0 / 20` | `399 ms` | `505 ms` | `287 ms` |
| 2 | `20 / 0 / 20` | `410 ms` | `1,154 ms` | `313 ms` |
| 5 | `20 / 0 / 20` | `419 ms` | `1,562 ms` | `308 ms` |

*Note: At concurrency 5, P95 reflects one-time cold starts across newly spawned Lambda execution environments (`252–319 ms` init). All 14 subsequent warm requests completed first token in **`225–477 ms`**.*

### Idle-Gap Decay (`30 s` → `10 min`, `0` credits)
| Idle Gap | Lambda Worker | Cold Start | `authMs` | Supabase `healthMs` | Immediate 2nd `healthMs` |
|---|---|---:|---:|---:|---:|
| `30 s` | Warm (`1`) | — | `21 ms` | **`634 ms`** | `79 ms` |
| `2 min` | Warm (`1`) | — | `1 ms` | **`340 ms`** | `74 ms` |
| `5 min` | Warm (`1`) | — | `1 ms` | **`577 ms`** | `57 ms` |
| `10 min` | Recycled (`2`) | **`301 ms`** | **`601 ms`** | `335 ms` | `67 ms` |

### Hosted Metered Deepgram Relay vs. Direct
| Test | Route | Startup (`readyMs`) | Live STT (`afterReadyMs`) | Total |
|---|---|---:|---:|---:|
| 4 s WebM (`14` chunks, `36 KB`) | Direct Deepgram | `1,065 ms` | `1,563 ms` | `5,440 ms` |
| 4 s WebM (`14` chunks, `36 KB`) | **Hosted Relay** | `1,404 ms` | **`1,554 ms`** (`−9 ms`) | `5,814 ms` |
| 65 s WebM (`217` chunks, `263 KB`) | **Hosted Relay** | **`899 ms`** | **`1,537 ms`** | `66,248 ms` |

---

## Security & Content-Free Observability

Full security posture: **[`docs/SECURITY.md`](docs/SECURITY.md)**.

- **Zero credentials in client builds:** All provider keys live in **AWS Secrets Manager** and resolve dynamically at deploy time via CloudFormation (`SecretRefreshRevision`).
- **Hardened staging relay (`relay-staging.json`):** `t3.micro`, **zero inbound ports**, **IMDSv2 enforced**, encrypted `gp3` EBS, **SSM Session Manager only** (no SSH keys), and **2-hour auto-termination**.
- **Fixed-schema telemetry (`diagnostics.ts`):** CloudWatch logs capture only operational timings, HTTP statuses, and allowlisted outcomes—never prompts, transcripts, audio, screenshots, API keys, JWTs, or user IDs:

```json
{
  "version": 1,
  "service": "listen",
  "status": "COMPLETE",
  "durationMs": 513,
  "firstTokenMs": 457,
  "authMs": 1,
  "reservationMs": 69,
  "settlementMs": 55,
  "settlementAttempts": 1,
  "chunks": 1,
  "generation": [
    { "provider": "bedrock", "httpStatus": 200, "outcome": "COMPLETE", "durationMs": 387 }
  ]
}
```

---

## Architecture Decision Records

Read **[`docs/DECISIONS.md`](docs/DECISIONS.md)** for the full rationale behind:
- **ADR-001:** Separate metered WebSocket relay over JWT-only Deepgram gating
- **ADR-002:** Speech-triggered `listen-ready` warm-up over continuous polling
- **ADR-003:** Coarse `32×18` RGB grid fingerprint + `SHA-256` + `MotionRegion` suppression
- **ADR-004:** On-device quantized `MiniLM-L6-v2` over cloud intent classification
- **ADR-005:** Integer micro-units for exact shared-credit & per-second audio billing
- **ADR-006:** Portable gateway core (AWS Lambda primary, Cloud Run backup-ready)

---

## Repository Map

```text
ScreenPilot/
├── README.md
├── package.json
├── docs/
│   ├── ARCHITECTURE.md                 # End-to-end flows, streaming lifecycle & screen-change hashing
│   ├── BENCHMARKS.md                   # Complete live staging benchmark tables
│   ├── DECISIONS.md                    # 6 Architecture Decision Records
│   └── SECURITY.md                     # IAM, Secrets Manager, IMDSv2 & privacy posture
└── highlights/
    ├── desktop/
    │   ├── screenshot-fingerprint.ts   # 32x18 RGB grid fingerprinting & cell delta math
    │   └── change-detector.ts          # SHA-256 fingerprint hashing & MotionRegion suppression
    ├── gateway/
    │   ├── gateway.ts                  # Request validation, auth, NDJSON streaming, reserve/settle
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

Requires **Node.js ≥ 24** (built-in TypeScript execution & `node:test`).

```bash
# Run standalone suites immediately (no install required)
node --test highlights/tests/providers.check.ts highlights/tests/listen-preparation.check.ts highlights/tests/search.check.ts

# Run all 5 suites (installs @supabase/supabase-js for gateway.ts import)
npm install
npm test
```

---

## Tech Stack

| Layer | Technologies |
|---|---|
| **Desktop** | Electron, React, TypeScript, Vite, Vitest |
| **On-Device ML** | `onnxruntime-node`, quantized MiniLM-L6-v2 embeddings |
| **Backend & IaC** | Node.js 24, AWS Lambda (`RESPONSE_STREAM`), AWS SAM / CloudFormation, EC2 + SSM |
| **Database & Auth** | Supabase Auth, PostgreSQL (RLS, atomic RPCs), PGlite (embedded test DB) |
| **AI & Speech** | Amazon Bedrock (`gpt-oss-120b`, `qwen3-vl-235b`, `nemotron-nano-12b`), Deepgram Nova-3, Gemini (optional fallback) |
| **Search** | TinyFish, Tavily, Serper, Brave (sanitized public-topic verification) |
| **Observability & Security** | AWS Secrets Manager, CloudWatch Logs Insights, least-privilege IAM, SigV4, IMDSv2 |

---

## Roadmap

- [ ] Complete desktop integration with the deployed AWS Lambda gateway and metered Deepgram relay
- [ ] Extend shared-credit integer-unit accounting (`1 credit = 120 units`, per-second audio billing) and separate account status (`active` / `suspended` / `banned`) from balances
- [ ] Add local OCR text-change pre-filtering between screenshot settlement and vision analysis
- [ ] Add optional Cloud Run HTTP adapter (`asia-south1`) alongside AWS Lambda for multi-cloud portability
- [ ] Enforce MFA on the owner administration console prior to public hosting
