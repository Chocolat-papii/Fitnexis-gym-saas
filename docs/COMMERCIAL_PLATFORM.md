# Commercial platform implementation

## Fitnexis commercial pricing v1.0

The launch catalog is published in ZAR on `/pricing` and managed in **Platform Admin → Billing** at `/platform/billing`. The catalog migration makes the following plans available to new customers.

| Plan | Monthly subscription | Active members | Staff accounts | Active branches | Online transaction commission |
| --- | ---: | ---: | ---: | ---: | --- |
| Starter | R399 | 100 | 2 | 1 | Online payments unavailable |
| Growth | R699 | 300 | 5 | 1 | 1% |
| Advanced | R1,499 | 1,000 | 15 | 3 | 0.5% |
| Enterprise | Custom quote | Negotiated | Negotiated | Negotiated | Negotiated |

Starter includes core operations, staff management and basic reporting. Growth adds online payments, classes, bookings and paid sessions. Advanced adds multi-branch capacity and advanced capabilities in the catalog. Enterprise enquiries use the pricing contact form. Agreed Enterprise terms can be represented with a custom subscription plan.

| Optional add-on | Price |
| --- | ---: |
| Additional 100 active members | R99/month |
| Additional 5 staff accounts | R99/month |
| Additional branch for Advanced | R199/month |
| Custom-branded member portal | R149/month |
| Advanced analytics for Growth | R99/month |
| Assisted onboarding | Once-off quotation |

The add-on catalog is available for enquiries and operator quotes. Self-service add-on purchasing and automatic capacity adjustments are outside this release. Rates apply to successful online member transactions, with ledger adjustments for verified refunds. Cash and EFT carry zero platform commission. Paystack fees are separate. An authorised gym override takes priority over the plan rate. The platform fallback applies where a plan rate has not been configured.

The illustration of 40 Starter, 40 Growth and 20 Advanced subscriptions comes to **R73,900 monthly**, **R886,800 annualised**, and **R739 per gym per month** before commissions, add-ons, VAT, expenses and churn.

## Where to use it

The gym's `/admin/all-members` directory shows gym-wide total, suspended, paused and new-this-month member counts, with status filters and links to `/admin/member-details/:id`. Profiles use the same member profile, contact, emergency, health, dietary and lifestyle records as the member portal. Member managers can edit basic/contact details; medical records and communication preferences remain read-only. Staff with read-only member access do not receive health or nutrition details.

Membership changes require `billing.write`, take effect today, and preserve prior invoices and payments. They replace the previous active/paused membership and schedule recurring invoicing on the new plan; no card is charged by the profile action. Pause stops recurring invoicing until resumed; existing invoices remain due. Suspension blocks check-ins, while deactivation also disables sign-in. Neither account action silently cancels billing. Password resets require recent password/email confirmation in gym settings and invalidate the member's previous sessions. Member edits and account/membership actions are audited.

Member profile/account/password/membership changes now also queue an email to the affected member in the same database transaction as their audit event. Billing-page membership assignments, status changes and plan-request decisions use the same notification path. The gym superuser's **Member activity** page (`/admin/activity`) shows actor/member names, timestamps, summaries and per-email send status, with owner-only retry for exhausted failures. Email delivery uses the configured Resend sender, after commit, with a leased queue and automatic retry. Notification content excludes passwords, verification codes and private profile values; email-address changes notify both addresses. Apply the new `member_change_emails` migration before restarting the app.

| Area | Location |
| --- | --- |
| Publish SaaS plans, prices, features and limits | `/platform/billing` |
| Commission policy, gym overrides, account activation/suspension | `/platform/billing` |
| Platform administrator roles | `/platform/administrators` |
| Audit and payment integration events | `/platform/audit` |
| Public gym registration | `/join` |
| Owner: staff, business, branches, bank verification, subscription, ownership and support | `/admin/settings` |
| Gym collection, fee and settlement reports | `/admin/financials` |
| Assigned member/trainer workspace | `/admin/training` |
| Member purchase, invoices and payment updates | `/member/billing` |

Member profiles, core membership administration, attendance, and the gym workspace remain base capabilities. Published plans control financial reports, online payments, staff, branches and classes. Staff capacity is counted across the organisation and includes the owner account. Limits allow existing records to be retained and apply when creating or reactivating records. Public pricing reads published plans from the database. Create a new plan to revise a price and use publication controls to retire an offering from the public catalog. Existing subscriptions and invoice amounts retain their original terms.

## Deployment prerequisites

1. Back up the application database and encryption secrets. Apply migrations in staging first with `npm.cmd run migrate`. The launch catalog is added by `202611210001_commercial_pricing_v1.js`. Production migrations are **not** run automatically.
2. Set `SECURITY_ENCRYPTION_KEY` to a privately generated, base64-encoded **32-byte** random key. Keep it in a secret manager separately from `JWT_SECRET`. Losing it prevents recovery of historical authenticator and saved debit authorization secrets. Do not replace it during routine redeployments.
3. Use `PAYSTACK_MODE=test` and `PAYSTACK_TEST_SECRET_KEY=sk_test_...` in staging. Existing `PAYSTACK_SECRET_KEY` is a compatibility fallback only when its test/live prefix matches the selected mode. Secret keys never enter rendered templates or browser code.
4. Configure `https://APP-HOST/api/billing/paystack/webhook` in Paystack. Keep `PAYSTACK_CALLBACK_URL` on the member's gym host; optionally configure `PAYSTACK_SAAS_CALLBACK_URL` on the owner's gym host. Without a SaaS callback URL, the owner's **Check payment status** control and signed webhooks complete reconciliation. Public callback/webhook delivery must be tested on the actual deployment.
5. Live payments require `PAYSTACK_MODE=live`, `PAYSTACK_LIVE_SECRET_KEY`, and `PAYSTACK_LIVE_ENABLED=true`. Live subaccount onboarding additionally requires `PAYSTACK_ZA_SPLITS_APPROVED=true` after Paystack confirms the business's South African split/settlement eligibility. Test accounts cannot silently become live accounts.
6. Automatic SaaS debits remain off unless `PAYSTACK_RECURRING_ENABLED=true`. Enable only after confirming provider eligibility, obtaining the displayed owner consent, validating the recurring-payment terms, and completing real provider tests. A reusable authorization is encrypted, never a card PAN or CVV. Automatic renewal cannot exceed the amount the owner authorized. Split recurring **member** debits are not enabled; recurring membership invoices and hosted checkout remain available.
7. Run `ENABLE_BILLING_JOBS=true` on one dedicated worker. SaaS renewals, upcoming-renewal notices, member invoices and due-invoice notices run every 30 minutes. Database locks and uniqueness constraints protect monetary operations against duplicate workers, but one worker is recommended.
8. Production requires HTTPS. The app trusts **one reverse proxy**; deploy behind that trusted proxy and prevent direct access that could spoof forwarding headers. Set the proxy appropriately if the topology differs.

Run `node scripts/create-platform-admin.js` with the existing `PLATFORM_ADMIN_*` environment variables to bootstrap an administrator. On a fresh installation the first account is a super administrator; later CLI-created accounts are delegated administrators. All sign-ins use email verification codes; see [email sign-in setup](AUTHENTICATION.md).

## Identity migration and permissions

- Platform identities remain in `platform_admins`; gym identities remain in tenant-scoped `users`. Each request reloads permissions and checks a revocable database session. Editing JWT role claims cannot grant access.
- Existing sessions must sign in again. Old platform sessions lack MFA verification; old gym JWTs lack the scoped, revocable session identity.
- Where a gym has exactly one existing `admin`, migration designates that administrator as owner. Ambiguous gyms are **not** assigned an inferred owner. A recently reauthenticated platform super administrator can designate the verified original owner through `POST /platform/gyms/:gymId/owner` with `user_id`, `reason` and the platform CSRF token. This endpoint refuses to replace an existing owner; use verified ownership transfer instead.
- Password sign-ins require a six-digit email code. Codes expire after five minutes, allow five attempts, and can only be used once. Resends have an account-wide one-minute cooldown.
- Role, staff, banking, commission, ownership, and other high-risk changes require password confirmation plus a fresh email code. Confirmation lasts five minutes.
- Fixed role permissions live in `src/security/roles.js`. Gym admins cannot change platform commission, staff roles, ownership, or payout accounts. Receptionists have front-desk/check-in access; trainers see only their assigned training members and sessions. Training goals require member consent.
- Branch-specific session writes check authorized branch assignments. Branch/user foreign keys include `gym_id`; unassigned core workspace sessions remain gym-wide.
- Owner-authorized support grants name a platform administrator, expire within 60 minutes and can be revoked immediately. Support views are read-only and audited. No impersonated owner JWT is issued.
- Ownership transfer requires the current owner to initiate, an email-verified staff recipient to accept, and both to reauthenticate. Acceptance invalidates both parties' earlier gym sessions.

## Payment and subscription rules

Bank verification uses Paystack's South African account validation API. Full bank account and identification numbers are sent transiently to Paystack, never stored in Fitnexis. Only the bank code and masked account ending are retained. The linked subaccount must also be active, verified, ZAR-denominated and in the correct environment before checkout is enabled.

Onboarding is reserved before the remote request. An uncertain provider timeout blocks another creation attempt. Platform billing offers a recovery action: the fetched provider account must match both the original gym ID and the unique onboarding operation metadata. Pasting an arbitrary subaccount into the old billing form is disabled.

Each member checkout snapshots its commission rate, integer-cent commission, fee bearer, subaccount and environment. Paystack receives an explicit transaction charge. Subsequent policy changes apply to new checkouts. A R500 Growth payment snapshots R5 commission and allocates R495 to the gym before gateway fees. Reported gateway fees, verified refunds and expected settlements are separate values. An unknown fee is not represented as a confirmed zero.

New member purchases create an `awaiting_payment` membership and a single invoice. Full confirmed cash/EFT or server-verified online settlement activates it. Existing admin-assigned memberships retain their administration workflow. Repeated purchase requests reuse the invoice. Existing renewal invoices remain payable through the member portal. Custom membership intervals support 1–3660 days, alongside monthly, quarterly, yearly, weekly and once-off plans.

SaaS payments go to the main platform account without a gym split. Upgrades between the launch tiers take effect when payment is confirmed and start a new billing cycle at the full plan price. Downgrades take effect at the next billing boundary. Other plan changes retain the existing renewal workflow. A cancellation ends access at period end and disables future automatic debits. Unpaid renewals become overdue, then expire after the configurable grace period. Base workspace data remains accessible. Month-end renewals retain the original billing-day anchor.

Automatic SaaS debit attempts have one reference per invoice. An uncertain result is verified, not automatically charged again. A failed automatic debit requires the owner to review and initiate a fresh hosted checkout. Customer authorizations are saved only when the owner opted in and Paystack marks them reusable. Member split automatic debits remain unavailable pending provider confirmation.

Refund requests use stable references, reserve the refundable balance under a payment lock and support partial/full refunds. Refund status is re-fetched from Paystack; signatures alone do not mark refunds processed. Commission reversals use cumulative refunded amounts to avoid rounding drift. Original invoice/receipt history is retained. Existing refunds and external/manual Paystack refunds require reconciliation; the app does not invent local refund records for unknown transactions.

Settlement reconciliation checks a completed settlement's association with the gym's provider subaccount and verifies included transactions. It covers settlements in the latest 100 records and up to 10,000 transactions per selected settlement. Larger/historical batches need an operational reconciliation process. Dispute webhooks re-fetch the provider record and flag payments for review; dispute evidence submission and chargeback financial adjudication remain operator work.

## Notifications, audit and operations

Notifications are **in-app**, visible to owners in settings and members in billing. No email/SMS provider is configured, and no external messages are sent by this implementation. Add an authorized delivery integration and delivery/retry tracking before promising email/SMS reminders.

Sensitive commercial changes append timestamped audit events in the same transaction. An immutable-table trigger rejects update/delete. Use a production runtime database role that cannot alter/drop triggers, truncate the audit table, or perform migrations. Retain logs under the organization's agreed retention policy. Member deactivation preserves invoices and payment history rather than cascading their deletion.

The in-process login/reauthentication limiter protects one process. A production cluster needs shared gateway/Redis rate limiting. Deploy password/email recovery only with verified owner/admin identity checks and an audited operator process; there is intentionally no unauthenticated MFA reset or impersonation bypass. Authenticator apps are no longer required; historical encrypted authenticator secrets are retained but are not used for sign-in.

Back up PostgreSQL and encryption secrets with restricted access; test restore into an isolated environment. On an incident, disable the affected administrator or gym, revoke sessions, pause the billing worker, preserve audit/provider references, and reconcile every pending charge before resuming. Operational retention periods, POPIA notices/consent, tax/VAT documents, incident response ownership, and Paystack merchant approval require business review; code alone does not establish compliance or production readiness.

## Verification

`npm.cmd test` runs unit, UI and router tests. Database suites are opt-in and refuse remote hosts/application database names:

```powershell
$env:BILLING_TEST_DATABASE_URL='postgres://postgres@127.0.0.1:55439/fitnexis_billing_test'
$env:COMMERCIAL_TEST_DATABASE_URL='postgres://postgres@127.0.0.1:55439/fitnexis_billing_test_commercial'
npm.cmd test
```

Tests use isolated PostgreSQL databases and mocked Paystack HTTP responses. They do not move money or verify the merchant's real-world eligibility. Confirm actual test-mode bank validation, subaccount creation, checkout, refunds, recurring mandates, webhook retries and settlement reconciliation before activating live payments.

Provider references: [split payments](https://paystack.com/docs/payments/split-payments/), [South African account validation](https://paystack.com/docs/api/verification/), [subaccounts](https://paystack.com/docs/api/subaccount/), [refunds](https://paystack.com/docs/payments/refunds/), [settlements](https://paystack.com/docs/api/settlement/).

Payment proofs and notifications: run `npm run migrate` and `npm run supabase:proofs:setup` before deploying this release. The private `fitnexis-payment-proofs` bucket accepts PDF/JPG/PNG documents up to 5 MB. No browser Storage policies are added; authenticated app routes enforce gym and member ownership. Submitted proofs never change invoice balances or access. Billing staff review the current version against received funds; only approval records a payment. Staff may record cash they personally received, with date, notes and a unique receipt reference; direct EFT recording is replaced by proof review. Partial payments leave the remaining balance due. Corrections require a gym owner with recent identity confirmation and an audited reversal; they do not transfer or refund money, and access decisions remain separate.

The bell shows persisted account and billing notifications, with read receipts per user. It refreshes every 30 seconds while visible and on focus/open. Read status never resolves the billing queue. Documents are downloaded as attachments, not embedded, and old versions/review explanations remain available. No antivirus scanning, bank-feed reconciliation or automatic payment verification is claimed. Payment-proof notifications are in-app; email sign-in and existing member-change notices retain their existing delivery behavior.
