# PayBack Voice — Architecture & Google Cloud Deployment Guide

## 1. Local & Preview Runtime

- **Live Preview Full-Stack App (Port 3000)**:
  - React 19 + TypeScript + Vite + Tailwind CSS v4 + Recharts
  - Express API (`/server.ts`) enforcing Firebase ID token verification (`firebase-admin/auth`), async Vertex AI Gemini voice transcription & structured JSON extraction (`gemini-3.5-flash` in `asia-south1`, or `gemini-3.8-flash` in `global`), HMAC-SHA256 webhook verification with idempotency, and guarded Gemini tool-calling assistant.
  - Hardened Firestore database with multi-tenant `/merchants/{merchantId}` isolation, optimistic locking (`version + 1`), terminal deal state locks, and immutable `auditLogs` & `payments` ledgers.

- **Monorepo Reference Services**:
  - `/backend`: Java 21 + Spring Boot 3.x + Flyway PostgreSQL schema (`V1__initial_schema.sql`, 19 normalized tables, `NUMERIC(14,2)` money precision) + `PaymentProvider` interface.
  - `/ai-agent`: Python 3.12 Google ADK tool orchestrator delegating exclusively to authenticated Spring Boot REST APIs.
  - `/docker-compose.yml`: Local PostgreSQL 16 + Spring Boot + Python ADK orchestration.

## 2. Google Cloud Run Cost-Controlled Deployment

1. **Secrets in Google Secret Manager**:
   - Store `GEMINI_API_KEY`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, and `WHATSAPP_ACCESS_TOKEN` exclusively in Secret Manager.
2. **Cloud Run Services (Scale-to-Zero & Max Instance Caps)**:
   - Set `--min-instances=0 --max-instances=5 --memory=512Mi --cpu=1` on initial production rollout to enforce cost caps.
3. **Cloud Storage**:
   - Store merchant voice recordings in a private GCS bucket with a 30-day lifecycle deletion policy.
4. **Cloud Scheduler**:
   - Trigger the reminder outbox worker endpoint every 5 minutes via OIDC-authenticated Cloud Scheduler jobs.
5. **Cloud Logging & Monitoring**:
   - Alert on webhook signature failures, 5xx spikes, and Gemini extraction timeouts.
