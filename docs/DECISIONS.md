# Architecture Decision Records (ADRs)

Key engineering trade-offs made while building ScreenPilot, grounded in real measurements rather than guesswork.

---

## ADR-001: Separate Metered WebSocket Relay for Deepgram
- **Context:** Deepgram's temporary tokens (`/v1/auth/grant`) only gate *connection establishment*—an already-open WebSocket stays active past token expiry.
- **Decision:** Introduce a lightweight, pass-through Node.js WebSocket relay that holds the Deepgram API key server-side, reserves bounded listening windows, renews before expiry, and closes streams immediately on exhaustion or revocation.
- **Evidence:** Live benchmarks measured `1,537–1,554 ms` hosted vs `1,563 ms` direct (`~0 ms` live penalty) and verified seamless renewal across a continuous 65-second WebM stream.
- **Consequence:** Accurate partial-minute billing and immediate revocation without buffering or disk storage.

## ADR-002: Speech-Triggered Preparation Over Continuous Polling
- **Context:** Idle-gap benchmarks showed Supabase HTTP connections cooling after `30 s` (`634 ms` vs `57–79 ms` warm) and Lambda recycling between `5–10 min` (`+902 ms`).
- **Decision:** Fire a non-billable `listen-ready` probe only after `≥ 30 s` idle **and** on the first meaningful interim transcript, with microtask same-turn preemption and zero silent polling.
- **Evidence:** Reduced first-token wait after idle from `1,823 ms` → `577 ms` (**68% shorter**) at `0` credits and avoided paying for Provisioned Concurrency during early growth.
- **Consequence:** Warm-up overlaps the speaker's sentence instead of blocking the user's answer.

## ADR-003: Coarse `32×18` RGB Grid Fingerprint + Localized `MotionRegion`
- **Context:** Raw image SHA-256 fires false positives on blinking cursors and clock ticks; global 64-bit perceptual hashes can miss small text updates or conflate localized animations with full-screen changes.
- **Decision:** Downsample frames into a `32×18` RGB grid (`1,728` bytes), compute mean absolute per-cell RGB deltas (threshold `≥ 14`), hash the fingerprint with `SHA-256`, and suppress repeated changes confined within a `< 6×4` cell bounding box.
- **Consequence:** Deterministic, zero-dependency, `< 1 ms` CPU change detection that eliminates redundant vision API calls.

## ADR-004: On-Device Quantized `MiniLM-L6-v2` Over Cloud Intent Classification
- **Context:** Calling a cloud LLM for every spoken phrase adds hundreds of milliseconds, consumes tokens, and introduces unnecessary privacy exposure.
- **Decision:** Run a quantized `MiniLM-L6-v2` ONNX model (`~21.9 MiB`, 384-dim embeddings, 1 CPU thread) locally in the Electron main process for semantic question/follow-up routing.
- **Consequence:** Sub-second offline routing with zero GPU requirement and minimal RAM footprint.

## ADR-005: Integer Micro-Units for Shared Credits
- **Context:** Combining variable-cost AI requests with per-second audio billing risks floating-point drift if stored as decimals.
- **Decision:** Model balances internally as integer units (e.g., `1 credit = 120 units`, `1 listening second = 1 unit`) with atomic PostgreSQL reservations and refunds against original debits.
- **Consequence:** Exact, auditable accounting across all modes with no rounding errors.

## ADR-006: Portable Gateway Core (AWS Lambda Primary, Cloud Run Ready)
- **Context:** New AWS accounts often start with a low Lambda concurrency cap (`10` simultaneous executions in `ap-south-1`).
- **Decision:** Keep all business logic (`gateway.ts`, `providers.ts`, `config.ts`, `diagnostics.ts`, `search.ts`) runtime-agnostic behind a tiny 21-line Lambda adapter.
- **Consequence:** Native AWS deployment today with a straightforward migration path to a containerized HTTP server (e.g. Cloud Run `asia-south1`) if concurrency requirements outgrow Lambda defaults.
