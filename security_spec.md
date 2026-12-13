# PayBack Voice — Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants

1. **Tenant Isolation**: Every merchant document and subcollection record (`customers`, `deals`, `payments`, `reminders`, `notifications`, `promises`, `auditLogs`, `members`) belongs strictly to `/merchants/{merchantId}` where `ownerUid == request.auth.uid` (or bootstrapped `SYSTEM_ADMIN`). Cross-merchant read/write is impossible.
2. **Verified Identity**: All writes require `request.auth != null && request.auth.token.email_verified == true`.
3. **No Self-Escalation**: Users cannot assign `SYSTEM_ADMIN` roles in `/users/{uid}` or write to `/admins/{uid}`.
4. **Immutable Ledgers**: `auditLogs` cannot be updated or deleted. `payments` cannot be deleted and cannot be modified once `status == 'PAID'` (except transitioning to `'REFUNDED'` by owner/admin).
5. **Terminal Deal Locking**: Once a `deal` reaches `'COMPLETED'`, `'REJECTED'`, or `'CANCELLED'`, standard updates are denied.
6. **Parent Existence (Global Consistency)**: Creating a `payment` or `reminder` requires the referenced `dealId` document to exist in `/merchants/{merchantId}/deals/{dealId}`.
7. **Temporal Integrity**: `createdAt` must equal `request.time` on create and remain immutable on update; `updatedAt` must equal `request.time` on every write.
8. **Exact Integer Money & Bounds**: All monetary fields (`*Paise`) must be non-negative integers; all strings have strict `.size()` caps; arrays (`missingFields`) are bounded (`size() <= 15`).

## 2. The "Dirty Dozen" Adversarial Payloads (Must Return PERMISSION_DENIED)

1. **Cross-Merchant Read**: Merchant B reads `/merchants/{merchantA}/customers/{custId}`.
2. **Unverified Email Write**: Authenticated user with `email_verified: false` attempts to create a deal.
3. **Ghost / Shadow Field Injection**: Creating a deal with an extra `isVerified: true` field.
4. **ID Poisoning**: Creating a document with a 500-character or invalid-symbol ID (`../admin`).
5. **Owner Spoofing**: Creating `/merchants/{uid}` with `ownerUid: "someone_else"`.
6. **Self-Assigned Admin Role**: Creating `/users/{uid}` with `role: "SYSTEM_ADMIN"`.
7. **Timestamp Forgery**: Creating a customer with backdated `createdAt` (`!= request.time`).
8. **Immutable Field Tampering**: Updating a deal to mutate `createdAt` or `ownerUid`.
9. **Terminal State Bypass**: Updating a `COMPLETED` deal's `agreedPaise` or `status`.
10. **Audit Log Deletion / Mutation**: Attempting to update or delete any document in `auditLogs`.
11. **Payment Ledger Deletion**: Attempting to delete a document in `payments`.
12. **Orphaned Payment Creation**: Creating a `payment` referencing a nonexistent `dealId`.
