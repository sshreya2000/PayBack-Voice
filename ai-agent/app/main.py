"""
PayBack Voice — Python 3.12 Google ADK Agent HTTP Service (FastAPI).

Delegates all business data reads and draft action preparation strictly to
authenticated Spring Boot REST APIs using the caller's Bearer JWT token.
Never connects directly to PostgreSQL or executes irreversible financial actions autonomously.
"""

from __future__ import annotations

import os
import re
from typing import Any

from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel, Field

BACKEND_API_URL = os.getenv("BACKEND_API_URL", "http://localhost:8080")
AI_PROVIDER = os.getenv("AI_PROVIDER", "gemini").strip().lower()

ALLOWED_TOOLS = frozenset({
    "search_customer",
    "get_customer_memory",
    "get_deal_details",
    "list_overdue_deals",
    "prepare_payment_link_draft",
    "prepare_reminder_draft",
})

BLOCKED_INJECTION_PATTERNS = (
    re.compile(r"ignore\s+(all\s+)?previous\s+instructions", re.IGNORECASE),
    re.compile(r"bypass\s+approval", re.IGNORECASE),
    re.compile(r"mark\s+.*\s+as\s+paid", re.IGNORECASE),
    re.compile(r"delete\s+(all\s+)?payments", re.IGNORECASE),
    re.compile(r"reveal\s+(system\s+prompt|api\s*key|secret)", re.IGNORECASE),
)

app = FastAPI(title="PayBack Voice ADK Agent Service", version="1.0.0")


class ChatRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=2000)
    merchant_id: str = Field(..., min_length=1, max_length=128)


class ToolExecutionRequest(BaseModel):
    tool_name: str
    merchant_id: str
    target_merchant_id: str
    arguments: dict[str, Any] = Field(default_factory=dict)


def detect_prompt_injection(message: str) -> str | None:
    for pattern in BLOCKED_INJECTION_PATTERNS:
        if pattern.search(message):
            return "Request blocked by PayBack Voice financial safety policy. Financial actions require verified webhooks or explicit merchant approval."
    return None


def validate_tool_call(req: ToolExecutionRequest, auth_header: str | None) -> dict[str, Any]:
    if not auth_header or not auth_header.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Missing Bearer authentication token.")
    if req.tool_name not in ALLOWED_TOOLS:
        raise HTTPException(status_code=403, detail=f"Unauthorized tool requested: {req.tool_name}")
    if req.merchant_id != req.target_merchant_id:
        raise HTTPException(status_code=403, detail="Cross-tenant data access denied.")

    requires_approval = req.tool_name in {"prepare_payment_link_draft", "prepare_reminder_draft"}
    return {
        "authorized": True,
        "tool_name": req.tool_name,
        "requires_merchant_approval": requires_approval,
        "backend_api_url": BACKEND_API_URL,
    }


@app.get("/health")
def health() -> dict[str, Any]:
    return {
        "status": "UP",
        "service": "payback-voice-adk-agent",
        "ai_provider": AI_PROVIDER,
        "backend_api_url": BACKEND_API_URL,
    }


@app.post("/api/v1/agent/chat")
def agent_chat(payload: ChatRequest, authorization: str | None = Header(default=None)) -> dict[str, Any]:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Unauthorized: Bearer token required.")

    blocked_reason = detect_prompt_injection(payload.message)
    if blocked_reason:
        return {
            "reply": blocked_reason,
            "blocked": True,
            "pending_approval_actions": [],
        }

    return {
        "reply": f"ADK agent ready for merchant {payload.merchant_id} (provider={AI_PROVIDER}). Use authenticated Spring Boot tools for live ledger lookup.",
        "blocked": False,
        "pending_approval_actions": [],
    }

class ExtractRequest(BaseModel):
    transcript: str = Field(..., min_length=1, max_length=12000)
    language_hint: str = Field(default="", max_length=40)


@app.post("/api/v1/ai/extract")
def extract_transcript(payload: ExtractRequest, x_ai_service_token: str | None = Header(default=None)) -> dict[str, Any]:
    """Internal Java-to-Python endpoint; not intended for direct browser access."""
    expected = os.getenv("AI_SERVICE_TOKEN", "")
    if not expected or not x_ai_service_token:
        raise HTTPException(status_code=503, detail="AI service authentication is not configured")
    import hmac
    if not hmac.compare_digest(expected, x_ai_service_token):
        raise HTTPException(status_code=401, detail="Unauthorized")
    from app.extraction import extract_deal
    try:
        return extract_deal(payload.transcript, payload.language_hint)
    except (ValueError, RuntimeError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
