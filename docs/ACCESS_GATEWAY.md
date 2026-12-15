# Signed gateway v1

This is a generic server-to-server REST contract. It requires a compatible controller or locally managed middleware that can securely sign HTTPS requests. No specific manufacturer or physical device has been verified.

## Provisioning

An authorised administrator selects a branch in **Access & Attendance → Devices**, registers one identity per access point, then securely transfers the device UUID and one-time secret to the gateway. Never use an administrator session as a gateway credential. Do not put secrets, card values or QR tokens in URLs or logs. Use independent credentials for each device. The device namespace must match a credential issued for the branch. The default namespace for imported cards is local. Identifiers are case sensitive. Ensure device clocks are synchronised.

| Mode | Allowed messages | Interpretation |
| --- | --- | --- |
| authorize | authorize | Eligibility only. No recorded passage |
| combined | authorize, entry, exit | Fitnexis evaluates entry again when passage is reported |
| events | entry, exit | The external system made the entry decision. A recognised reported crossing with a policy discrepancy is recorded and flagged for review |

Direction is entry, exit or both. Authorisation is for entry only. Each mode supports heartbeat. Configure events mode only for a trusted independent source of confirmed crossings. A credential read, relay command or access approval alone is insufficient evidence of a crossing. Never configure physical exit to require a successful application response.

## Wire contract

POST `/api/access/v1/events` over HTTPS. Send JSON without compression, maximum 8 KiB. Sign the exact UTF-8 bytes sent. Do not reserialize a signed payload.

| Header | Value |
| --- | --- |
| Content-Type | application/json |
| X-FX-Device | Provisioned device UUID |
| X-FX-Time | Ten-digit Unix seconds within 90 seconds of server time |
| X-FX-Nonce | Fresh random UUID for every HTTP attempt |
| X-FX-Signature | Lowercase hexadecimal HMAC-SHA256 |

Use the displayed secret as the UTF-8 HMAC key. The signed message concatenates `v1.`, device UUID, a period, X-FX-Time, a period, X-FX-Nonce, a period and the unmodified body. See [the executable simulator](../scripts/access-simulator.js) for an implementation.

A connection test sends the following signed body.

```json
{"action":"heartbeat"}
```

An example decision request follows. Replace the example timestamp with the current UTC observation time. The credential is a synthetic identifier.

```json
{
  "event_id": "99196c39-8f96-48f6-8194-b9fe5823a185",
  "action": "authorize",
  "credential": "TEST-CARD-042",
  "occurred_at": "2026-12-14T08:15:00.000Z"
}
```

Use a new event ID and the corresponding action for each distinct confirmed entry and exit. Event IDs must be opaque and unique within a device, 8–100 letters, digits or characters from period, underscore, colon and hyphen. Card identifiers accept 3–128 letters, digits, periods, underscores, colons, pluses and hyphens. The FX1. prefix is reserved for browser QR credentials. Omit unrelated fields. Gym and branch come from the authenticated device. Never transmit biometric or payment data.

## Responses and recovery

A successful decision can return the following shape.

```json
{"event":"3407b509-9856-45e2-a5d2-d730e59b6762","code":"ACCESS_GRANTED","granted":true,"recorded":false}
```

Only a fresh successful authorize response with ACCESS_GRANTED and granted true constitutes a Fitnexis entry authorisation. Never reuse a prior decision. The device must distinguish API acknowledgements from an authorisation. ENTRY_CONFIRMED and EXIT_CONFIRMED indicate that the visit change committed. EXTERNAL_ENTRY_FLAGGED has recorded true and granted false. It records a discrepancy without presenting external authorisation as a Fitnexis grant.

- HTTP 200 includes business denials, duplicate events and review outcomes. Inspect code, granted and recorded. A heartbeat returns CONNECTED. A newly registered device has unknown health until a successful authenticated observation. Recent activity means contact within five minutes.
- HTTP 400 indicates invalid input. HTTP 401 indicates failed device authentication or request freshness. HTTP 403 indicates unavailable scope, direction or entitlement. HTTP 409 rejects a replayed nonce. HTTP 429 indicates rate limiting. The existing limiter is per server process and IP. Use backoff and observe Retry-After.
- On transport failure or 5xx, treat the outcome as unknown. For a genuine passage retry with the original event ID and occurrence time, a fresh request timestamp and nonce, and a new signature. Preserve queued crossings durably in the local gateway. A duplicate event receives DUPLICATE_EVENT and the original code without another visit or a reusable grant. Do not use a repeated ID for a changed action or credential.
- Out-of-order, older than 90 seconds or more than five seconds ahead of server time can produce REVIEW_REQUIRED. They do not change live membership counts. Unmatched departures produce NO_OPEN_VISIT. Review these in event history. Do not replace historical observation times with the retry time.
- Invalid, expired and revoked credentials cannot grant access. Suspend a device to temporarily stop authentication. Rotation invalidates the previous secret immediately. Revocation is terminal. Verify new credentials with a heartbeat and confirm the previous secret is rejected. Do not rely on a heartbeat as evidence of physical function.

## Local simulator

Use only a disposable local Fitnexis test database with a synthetic member and branch. Register a combined bidirectional test device. Issue a synthetic local card to the member. Supply ACCESS_SIMULATOR=local-test, ACCESS_DEVICE_ID, ACCESS_DEVICE_SECRET and ACCESS_TEST_CARD in the local shell environment. PORT defaults to 3000. Never commit these values.

```sh
node scripts/access-simulator.js heartbeat
node scripts/access-simulator.js authorize
node scripts/access-simulator.js entry
node scripts/access-simulator.js exit
```

Each invocation sends one message. Entry and exit can create real records in the configured local database. ACCESS_TEST_EVENT and ACCESS_TEST_TIME optionally preserve an event ID and UTC occurrence for retry testing. The script connects only to loopback and refuses production mode. The integration test exercises the same signer against a temporary local HTTP listener.

For future adapters, keep device-specific verification, input normalisation, capability checks and connection testing separate from processAccess. Explicitly document hardware delivery semantics before enabling credential provisioning, offline behaviour or additional event sources. The current server does not call configurable external URLs.
