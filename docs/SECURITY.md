# Security & Privacy Design

ScreenPilot is built around **least privilege**, **zero client-side secrets**, and **content-free operational observability**.

---

## 1. Zero Credentials in Client Builds
- All provider secrets (**Amazon Bedrock**, **Deepgram**, **Supabase service key**, **search APIs**) live exclusively in **AWS Secrets Manager**.
- CloudFormation templates resolve credentials dynamically (`{{resolve:secretsmanager:...}}`) with a `SecretRefreshRevision` parameter so rotations update Lambda cleanly without storing secrets in template parameters, source control, or client bundles.
- Desktop clients authenticate strictly with short-lived **Supabase Auth JWTs** and never receive raw provider keys.

## 2. Content-Free Telemetry (`diagnostics.ts`)
Each Lambda invocation emits a single fixed-schema JSON report to CloudWatch Logs:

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

- **Never logged:** audio, transcripts, screenshots, prompts, model answers, API keys, JWTs, request IDs, user IDs, or raw provider error messages.
- Diagnostic callback failures are caught and isolated so telemetry can never interrupt a live stream or billing settlement.

## 3. Hardened Infrastructure (`relay-staging.json` & `template.yaml`)
- **Zero inbound ports** on the staging EC2 relay host (outbound TCP `80`/`443` only).
- **IMDSv2 enforced** (`HttpTokens: "required"`, `HttpPutResponseHopLimit: 1`).
- **Encrypted EBS storage** (`gp3`, `DeleteOnTermination: true`).
- **Auto-termination** scheduled after 2 hours (`shutdown -P +120` + `InstanceInitiatedShutdownBehavior: "terminate"`).
- **Scoped IAM policies:** separate roles for runtime, logs, and deployment; no SSH keys needed (SSM Session Manager only).
- **IAM-protected Function URL** (`AuthType: AWS_IAM`, `InvokeMode: RESPONSE_STREAM`) with `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`.

## 4. Safe Provider Failover & Idempotent Billing
- **Capacity-only failover:** `providers.ts` retries on a standby Bedrock key or optional Gemini fallback *only* for HTTP `429` and `503` before streaming begins. Auth errors (`401`/`403`), mid-stream interruptions, and truncated outputs never retry silently.
- **Idempotency:** Every request requires a client UUID; duplicate IDs never re-invoke providers or double-charge. Empty, aborted, or errored streams automatically trigger an idempotent refund.
- **Strict search privacy (`search.ts`):** Only allowlisted public-topic strings are sent to external search providers; returned URLs are validated (`https:` only, no ports/credentials, no `.local`/`.internal` hostnames) and truncated cleanly.
