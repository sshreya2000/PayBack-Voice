# PayBack Voice AIBridge - targeted update

This is an update of the original PayVoice-main ZIP, not a replacement UI. All original `src/` and `public/` frontend files are retained unchanged.

## Implemented in this update
- Python FastAPI `POST /api/v1/ai/extract` for structured transcript extraction using Google Gemini, with JSON response, bounded inputs, money/date normalization and explicit review flag.
- Spring Boot `GeminiAIProvider` now delegates extraction to Python over a token-protected internal endpoint instead of returning placeholder data.
- `.env.example` keeps the original dummy keys and free-provider choices, adding `AI_SERVICE_TOKEN`, `AI_SERVICE_URL`, and `GEMINI_MODEL` placeholders.
- Original React/TypeScript UI, PostgreSQL schema, payment providers, WhatsApp click-to-chat and agent guardrails remain in place.

## Local setup
1. Copy `.env.example` to `.env` and replace placeholders when ready. Keep secrets out of source control.
2. Set the same non-placeholder `AI_SERVICE_TOKEN` in the Java and Python processes.
3. From `ai-agent/`, install `python -m pip install -r requirements.txt` and run `python -m uvicorn app.main:app --host 127.0.0.1 --port 8001`.
4. Start PostgreSQL, Spring Boot (Java 21), and the existing TypeScript app using the existing project instructions.
5. Configure `AI_SERVICE_URL` for the Python service from the Java runtime. For Docker, use a service hostname rather than localhost.
6. To use live Gemini, set a real `GEMINI_API_KEY`. The retained dummy value is intentionally nonfunctional.

## Known limitations / not claimed as complete
- The original TypeScript/Express server still owns its existing frontend-facing APIs. Migrating all routes to Java is a separate integration effort; this update does not falsely claim that migration.
- Python ADK chat endpoint remains an existing scaffold, not a production-ready autonomous agent.
- Direct UPI links do not prove settlement; a verified bank reference or trusted gateway webhook is required.
- WhatsApp click-to-chat opens a user-approved draft; it does not silently deliver automated messages.
- No live Gemini, database, Java Maven or frontend dependency integration test was possible in this offline build environment.
- The original project contains additional incomplete backend scaffolding. Do not deploy to production without completing the security and integration tests.

## Verified
- Python modules compile.
- Python amount/date normalization smoke test passes.
- Frontend `src/` and `public/` are preserved byte-for-byte from the original archive.
