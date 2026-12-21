# Architecture Deep Dive

ScreenPilot separates **latency-sensitive local processing** from **credentialed, metered cloud services**. The desktop app handles capture, settlement, and lightweight semantic routing locally; the cloud handles authentication, billing, AI provider orchestration, and secret storage.

---

## 1. End-to-End Request Lifecycle (`gateway.ts`)

Every paid request flows through a strict, atomic state machine over **HTTP streaming (`application/x-ndjson`)**:

```text
POST (SigV4 + X-Desktop-Authorization: Bearer <jwt>)
  │
  ├─ 1. Strict Envelope Validation (parse)
  │     • Rejects unknown routes, malformed UUIDs, oversized payloads (>5.5 MB),
  │       image attachments on text-only routes, and client-supplied privileged fields.
  │
  ├─ 2. Identity Verification (verify)
  │     • Validates Supabase JWT claims (role, issuer, UUID sub & session_id).
  │     • Cached JWKS enables ~1 ms verification on warm Lambda instances.
  │
  ├─ 3. Atomic Usage Reservation (reserve)
  │     • Single PostgreSQL RPC checks active session, device lease, plan expiry,
  │       feature permissions, and daily limits—deducting once per requestId.
  │     • Duplicate requestIds never replay provider calls or double-charge.
  │
  ├─ 4. Streaming Provider Execution (provide)
  │     • Incremental UTF-8 SSE decoding; reasoning tokens stripped before emission.
  │     • Streams NDJSON token events immediately to the desktop client.
  │     • Capacity-only failover (HTTP 429/503 before streaming begins).
  │
  └─ 5. Idempotent Settlement (settle, in finally)
        • Runs up to 2 attempts on completion.
        • Non-empty completed stream → commits the reservation.
        • Empty output, upstream error, truncation, or client abort → full refund.
```

---

## 2. Screen-Change Detection & Hashing (`highlights/desktop/`)

ScreenPilot avoids sending redundant screenshots to vision models by combining **spatial RGB grid fingerprinting**, **SHA-256 identity hashing**, and **localized motion suppression**:

| Stage | Technique | Purpose |
|---|---|---|
| **Spatial Downsampling** | `32 × 18` grid (`576` cells), `4 × 4` pixel samples/cell (`1,728` bytes total) | Smooths out sub-pixel rendering and minor compression noise |
| **Per-Cell Delta** | Mean absolute `(ΔR + ΔG + ΔB) / 3 ≥ 14` | Detects meaningful content/layout changes reliably |
| **Frame Identity Hash** | `SHA-256` computed over the `1,728`-byte grid fingerprint | Compact cache/deduplication key without hashing raw 4K bitmaps |
| **Motion Suppression** | `MotionRegion` bounding box (`< 6 × 4` cells over `5` samples) | Ignores blinking cursors, clocks, and spinners without missing real changes |

**Why not raw SHA-256 on pixels?** A single pixel change (blinking cursor, clock tick, anti-aliasing) completely flips a raw image SHA-256, causing constant false positives.

**Why not only a perceptual hash (pHash/dHash)?** Global 64-bit hashes are great for whole-image duplicates, but can miss small text updates or fail to distinguish *localized* UI motion (like a timer in the corner) from a genuine full-screen content change.

**Commit safeguard:** When a vision request completes after the user already scrolled elsewhere, `ChangeDetector.commit()` checks whether cells *outside* the localized `MotionRegion` changed before suppressing further captures.

---

## 3. Metered Deepgram Audio Relay

Direct client-to-Deepgram WebSockets remain open even after a short-lived JWT expires, making duration enforcement impossible without server control. ScreenPilot introduces a **standalone WebSocket relay**:

1. Client authenticates with the relay and opens a single persistent WebSocket.
2. Relay validates the user's account/balance and reserves a bounded listening window (e.g., 60 seconds).
3. Opus/WebM audio streams directly through memory to Deepgram Nova-3—**zero buffering, zero disk storage**, and API keys stay strictly on the server.
4. Before the window expires, the relay renews the next allowance automatically in the background (off the audio path).
5. On stop, disconnect, credit exhaustion, or account revocation, the relay closes the stream and reconciles actual elapsed usage.

---

## 4. Speech-Triggered Adaptive Preparation (`listen-preparation.ts`)

Instead of continuously polling Lambda during silence (wasteful) or paying for always-on Provisioned Concurrency (expensive during early growth), ScreenPilot uses a **speech-triggered readiness controller**:

- **Zero silent polling:** Fires a non-billable `listen-ready` probe only after `≥ 30 s` of idle **and** on the first meaningful interim transcript.
- **Same-turn preemption:** Queued via microtask (`Promise.resolve().then(...)`), so if a real question arrives immediately, the probe is cancelled before even touching the network.
- **Session isolation:** Each `start()` allocates fresh closure state so late callbacks, timeouts, or restarts cannot pollute a newer session.
- **Failure rate-limiting:** Records `lastActivity` before awaiting the transport, preventing retry storms when the network is down.

---

## 5. Multi-Provider Search Verification (`search.ts`)

For time-sensitive or documentation-grounded review checks:
- Local policy matches **only allowlisted public topics** (never raw user text or personal profiles).
- Rotates across configured providers (`Tavily`, `Serper`, `Brave`, `TinyFish`) with a per-instance 2-second cooldown, max 2 attempts per lookup, and a 4-second per-request timeout.
- Validates every returned URL (`https:` only, no ports/credentials, no `.local`/`.internal` hostnames), caps results at 4, and treats empty evidence as a refundable failure.
