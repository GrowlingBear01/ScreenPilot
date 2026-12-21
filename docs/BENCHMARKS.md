# Benchmarks & Measured Results

All benchmarks below were collected against live staging infrastructure in **AWS `ap-south-1` (Mumbai)** with 100% correlation against CloudWatch Logs (`FilterLogEvents` matched strictly by Lambda `RequestId`).

---

## 1. Warm Gateway Latency (`listen`, 20 requests, Concurrency 1)

| Metric | First Request (Cold) | Subsequent P50 (`n=19`) | Subsequent P95 (`n=19`) |
|---|---:|---:|---:|
| Authentication (`authMs`) | `535 ms` | **`1 ms`** | `20 ms` |
| Credit Reservation (`reservationMs`) | `386 ms` | **`38 ms`** | `102 ms` |
| Bedrock `gpt-oss-120b` (`generationMs`) | `305 ms` | **`287 ms`** | `431 ms` |
| Settlement (`settlementMs`, post-stream) | `66 ms` | **`31 ms`** | `53 ms` |
| Server First Token | `1,225 ms` | **`345 ms`** | `421 ms` |
| **Client First Token (End-to-End)** | **`1,823 ms`** | **`399 ms`** | **`505 ms`** |
| **Client Total Duration** | **`1,890 ms`** | **`421 ms`** | **`534 ms`** |

- **Result:** `20/20` passed, `0` failed, `20/20` credits charged accurately.
- **Takeaway:** The entire authenticated, metered gateway adds only **`~39 ms` median** (`1 ms` auth + `38 ms` DB) above raw model generation; **`83%`** of warm server time is Bedrock inference.

---

## 2. Concurrency Scaling (`listen`, 20 requests per run)

| Metric (subsequent `n=19`) | Concurrency 1 | Concurrency 2 | Concurrency 5 |
|---|---:|---:|---:|
| **Passed / Failed / Charged** | `20 / 0 / 20` | `20 / 0 / 20` | `20 / 0 / 20` |
| `clientFirstTokenMs` **P50** | `399 ms` | `410 ms` | `419 ms` |
| `clientFirstTokenMs` **P95** | `505 ms` | `1,154 ms` | `1,562 ms` |
| `authMs` P95 | `20 ms` | `275 ms` | `521 ms` |
| `reservationMs` P95 | `102 ms` | `101 ms` | `609 ms` |
| `generationMs` (Bedrock) **P50** | `287 ms` | `313 ms` | `308 ms` |
| `generationMs` (Bedrock) **P95** | `431 ms` | `403 ms` | `375 ms` |

**Root cause of P95 rise:** AWS Lambda allocates one execution environment per simultaneous request. At concurrency 5, containers #2–#5 each paid a one-time cold start (`252–319 ms` init + fresh JWKS + fresh Supabase connection). Once warmed, **all 14 remaining requests** in the concurrency-5 run delivered their first token in **`225–477 ms`**.

---

## 3. Idle-Gap Decay Benchmark (`30 s` to `10 min`, `0` credits)

Tested using non-billable `listen-ready` probes with direct Supabase lease renewal during idle gaps (no gateway traffic between probes):

| Idle Gap | Same Lambda Worker? | Init (`initMs`) | `authMs` | `healthMs` (Supabase) | Total Client | Immediate 2nd `healthMs` |
|---|---|---:|---:|---:|---:|---:|
| Baseline | Worker `1` | `305.6 ms` | `720 ms` | `523 ms` | `1,874 ms` | — |
| `30 s` | Worker `1` (warm) | — | `21 ms` | **`634 ms`** | `824 ms` | `79 ms` |
| `2 min` | Worker `1` (warm) | — | `1 ms` | **`340 ms`** | `469 ms` | `74 ms` |
| `5 min` | Worker `1` (warm) | — | `1 ms` | **`577 ms`** | `721 ms` | `57 ms` |
| `10 min` | Worker `2` (recycled) | **`301.0 ms`** | **`601 ms`** | `335 ms` | `1,547 ms` | `67 ms` |

**Key findings:**
1. Lambda stayed warm past **5 minutes** and recycled between **5–10 minutes** (`+902 ms` init + JWKS).
2. Supabase HTTP connections cooled after just **30 seconds** of silence (`634 ms` vs `57–79 ms` on the immediate follow-up).

### Impact of `listen-ready` Preparation Before First Question
| Metric (Question #1) | Cold Baseline | After `listen-ready` | Improvement |
|---|---:|---:|---:|
| `authMs` | `535 ms` | **`2 ms`** | `−99.6%` |
| `reservationMs` | `386 ms` | **`107 ms`** | `−72.3%` |
| **Client First Token** | **`1,823 ms`** | **`577 ms`** | **`−68.3%`** |
| **Client Total** | **`1,890 ms`** | **`644 ms`** | **`−65.9%`** |

---

## 4. Direct Deepgram vs. Hosted Metered Relay

Recorded WebM/Opus audio streamed live to Deepgram Nova-3 (`ap-south-1` EC2 `t3.micro` relay via private SSM tunnel):

| Test | Route | `readyMs` (startup) | `afterReadyMs` (live STT) | Total |
|---|---|---:|---:|---:|
| 4 s WebM (`14` chunks, `36 KB`) | Direct Deepgram | `1,065 ms` | `1,563 ms` | `5,440 ms` |
| 4 s WebM (`14` chunks, `36 KB`) | **Hosted Relay** | `1,404 ms` | **`1,554 ms`** (`−9 ms`) | `5,814 ms` |
| **65 s WebM (`217` chunks, `263 KB`, renewal)** | **Hosted Relay** | **`899 ms`** | **`1,537 ms`** | `66,248 ms` |

- Live transcription showed **no meaningful latency penalty** through the relay.
- The 65-second test crossed the 60-second reservation boundary, automatically renewed its allowance, and passed transcript verification without dropping audio.

---

## 5. Additional Live-Verified Services

| Service | Latency | Billing Verified |
|---|---:|---|
| Manual vision (`qwen3-vl-235b`) | `1.84 s` (cold) | `3` credits |
| Auto vision (`qwen3-vl-235b`) | `0.50 s` (warm) | `3` credits |
| Double-check review (`gpt-oss-120b`) | `1.77 s` (cold; Bedrock `287 ms`) | `1` credit |
| Web verification search | `0.92 s` | `1` search, `0` AI credits |
