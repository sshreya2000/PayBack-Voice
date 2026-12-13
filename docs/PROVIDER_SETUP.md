# PayBack Voice — Google Cloud + Free / Open-Source Provider Setup Guide

PayBack Voice is configured to use **Google Cloud services** (using your Google Cloud credentials / Application Default Credentials) for AI, storage, database, and hosting, and **100% free / open-source providers** for everything else—so you never need a Meta WhatsApp Business account or paid third-party messaging/payment gateways.

---

## 1. Recommended Stack (Google Cloud + ₹0 Third-Party APIs)

| Layer | Provider | Cost | How It Authenticates |
| :--- | :--- | :--- | :--- |
| **AI & Voice Extraction** | **Vertex AI Gemini** (`AI_PROVIDER=gemini`, `VERTEX_AI_ENABLED=true`) | Google Cloud Credits / Vertex AI | Native GCP ADC (`GOOGLE_APPLICATION_CREDENTIALS` locally, `gcloud auth application-default login`, or Cloud Run Workload Identity; optional `GEMINI_API_KEY` fallback when `VERTEX_AI_ENABLED=false`) |
| **Voice Audio Storage** | **Google Cloud Storage** (`STORAGE_PROVIDER=gcs`) | Google Cloud | Native GCP ADC (`GOOGLE_APPLICATION_CREDENTIALS`, `gcloud auth application-default login`, or Cloud Run Workload Identity) |
| **Database** | **Google Cloud Firestore** (Web) / **Cloud SQL PostgreSQL** (Spring Boot) | Google Cloud | Firebase Config / Cloud SQL Auth Proxy |
| **Notifications (No Meta Account!)** | **WhatsApp Click-to-Chat** (`NOTIFICATION_PROVIDER=whatsapp-link`) | **100% Free** | Zero credentials — generates official `https://wa.me/<phone>?text=...` one-tap buttons in the Notification Outbox |
| **Notifications (Automated Bot)** | **Telegram Bot API** (`NOTIFICATION_PROVIDER=telegram`) | **100% Free** | Free bot token from `@BotFather` (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_DEFAULT_CHAT_ID`) |
| **Notifications (Open-Source Email)** | **Nodemailer SMTP** (`NOTIFICATION_PROVIDER=email`) | **100% Free / Open Source** | Free Gmail SMTP (`smtp.gmail.com:587` + Google App Password) OR open-source **Mailpit** (`localhost:1025`, Web UI at `http://localhost:8025` via Docker Compose) |
| **Payments (Zero Gateway Fees)** | **NPCI UPI Direct** (`PAYMENT_PROVIDER=upi-direct`) | **100% Free Open Standard** | Just set `MERCHANT_UPI_ID` (e.g. `yourstore@okaxis`) to generate `upi://pay?...` links for GPay/PhonePe/Paytm |
| **Payments (Sandbox Testing)** | **Mock Sandbox** (`PAYMENT_PROVIDER=mock`) | **100% Free** | Simulates `PAID`, `PENDING`, `FAILED` webhooks (strictly marked `realGatewayVerified=false`) |

---

## 2. Connecting Your Google Cloud Credentials (GCS + Cloud Run)

### Option A: Local Machine with `gcloud` ADC (Recommended)
```bash
gcloud auth application-default login
gcloud storage buckets create gs://your-payback-voice-audio-bucket --location=asia-south1
```
Then set in `.env`:
```env
GOOGLE_CLOUD_PROJECT="your-gcp-project-id"
STORAGE_PROVIDER="gcs"
GCS_BUCKET_NAME="your-payback-voice-audio-bucket"
PAYMENT_PROVIDER="upi-direct"
MERCHANT_UPI_ID="yourstore@okaxis"
NOTIFICATION_PROVIDER="whatsapp-link"
```

### Option B: Service Account JSON Key
Grant your service account `roles/storage.objectAdmin` on your GCS bucket, download the JSON key (never commit it to git!), and set:
```env
GOOGLE_APPLICATION_CREDENTIALS="/secure/path/to/gcp-service-account.json"
```

### Option C: Google Cloud Run (Zero Key Files Needed!)
Cloud Run automatically supplies Workload Identity credentials to both `@google-cloud/storage` (Node) and `com.google.cloud:google-cloud-storage` (Spring Boot) — just attach a service account with Storage Object Admin to your Cloud Run service and set `STORAGE_PROVIDER=gcs` and `GCS_BUCKET_NAME`.

---

## 3. Running & Testing

```bash
# 1. Run automated provider tests (GCS, UPI Direct, WhatsApp wa.me, Telegram, SMTP, Mock)
npx tsx --test tests/providers.test.ts

# 2. Start PostgreSQL + Open-Source Mailpit SMTP + Spring Boot + Python ADK
docker compose up -d

# 3. Run Java Spring Boot JUnit 5 provider tests
cd backend && mvn test
```
