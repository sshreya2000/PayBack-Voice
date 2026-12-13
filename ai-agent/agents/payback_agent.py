"""
PayBack Voice — Google ADK Merchant Assistant Orchestrator.

Security Boundaries:
- NEVER connects directly to PostgreSQL.
- All business operations execute through authenticated Spring Boot REST APIs (/api/v1/*).
- Financial actions (payment links, reminders, promise updates) strictly create
  pending approval proposals requiring explicit merchant confirmation.
"""

from typing import Any
import os
import httpx

BACKEND_BASE_URL = os.getenv("SPRING_BACKEND_URL", "http://backend:8080/api/v1")


def _headers(merchant_jwt: str) -> dict[str, str]:
    return {
        "Authorization": f"Bearer {merchant_jwt}",
        "Content-Type": "application/json",
    }


def get_customer_history(customer_name: str, merchant_jwt: str) -> dict[str, Any]:
    """Retrieve relevant customer purchase, promise, and balance history via Spring Boot API."""
    with httpx.Client(timeout=8.0) as client:
        resp = client.get(
            f"{BACKEND_BASE_URL}/customers",
            params={"search": customer_name, "size": 5},
            headers=_headers(merchant_jwt),
        )
        resp.raise_for_status()
        return resp.json()


def get_outstanding_balance(merchant_jwt: str, customer_id: str | None = None) -> dict[str, Any]:
    """Fetch authoritative outstanding INR balance from Spring Boot ledger."""
    params = {"customerId": customer_id} if customer_id else {}
    with httpx.Client(timeout=8.0) as client:
        resp = client.get(
            f"{BACKEND_BASE_URL}/dashboard/summary",
            params=params,
            headers=_headers(merchant_jwt),
        )
        resp.raise_for_status()
        return resp.json()


def prepare_payment_link(deal_id: str, amount_inr: str) -> dict[str, Any]:
    """Create a merchant-approval draft for a UPI payment link. Never dispatches autonomously."""
    return {
        "status": "PENDING_MERCHANT_APPROVAL",
        "action": "PREPARE_PAYMENT_LINK",
        "dealId": deal_id,
        "requestedAmountInr": amount_inr,
    }


def prepare_reminder(deal_id: str, scheduled_for: str, message_preview: str) -> dict[str, Any]:
    """Draft a contextual reminder proposal awaiting explicit merchant approval."""
    return {
        "status": "PENDING_MERCHANT_APPROVAL",
        "action": "PREPARE_REMINDER",
        "dealId": deal_id,
        "scheduledFor": scheduled_for,
        "messagePreview": message_preview,
    }
