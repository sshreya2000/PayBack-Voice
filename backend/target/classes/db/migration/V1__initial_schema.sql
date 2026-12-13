-- PayBack Voice — Authoritative PostgreSQL Financial & Deal Schema (Flyway V1)
-- All monetary columns strictly use NUMERIC(14,2) — never FLOAT/DOUBLE.
-- All timestamps stored in UTC (TIMESTAMPTZ); merchant timezone stored separately.

CREATE TABLE merchants (
    id UUID PRIMARY KEY,
    store_name VARCHAR(120) NOT NULL,
    business_category VARCHAR(40) NOT NULL,
    phone VARCHAR(32),
    city VARCHAR(80),
    currency CHAR(3) NOT NULL DEFAULT 'INR',
    timezone VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata',
    quiet_hours_start VARCHAR(10) DEFAULT '21:00',
    quiet_hours_end VARCHAR(10) DEFAULT '09:00',
    version BIGINT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE users (
    id UUID PRIMARY KEY,
    merchant_id UUID NOT NULL REFERENCES merchants(id),
    email VARCHAR(160) NOT NULL UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    full_name VARCHAR(120) NOT NULL,
    role VARCHAR(32) NOT NULL CHECK (role IN ('MERCHANT_OWNER', 'MERCHANT_EMPLOYEE', 'SYSTEM_ADMIN')),
    can_approve_deals BOOLEAN NOT NULL DEFAULT FALSE,
    active BOOLEAN NOT NULL DEFAULT TRUE,
    version BIGINT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE customers (
    id UUID PRIMARY KEY,
    merchant_id UUID NOT NULL REFERENCES merchants(id),
    name VARCHAR(120) NOT NULL,
    phone VARCHAR(32),
    email VARCHAR(160),
    address VARCHAR(300),
    opted_out_reminders BOOLEAN NOT NULL DEFAULT FALSE,
    version BIGINT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_customers_merchant_name ON customers(merchant_id, name);

CREATE TABLE products (
    id UUID PRIMARY KEY,
    merchant_id UUID NOT NULL REFERENCES merchants(id),
    name VARCHAR(200) NOT NULL,
    default_price NUMERIC(14,2) NOT NULL DEFAULT 0.00 CHECK (default_price >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE voice_records (
    id UUID PRIMARY KEY,
    merchant_id UUID NOT NULL REFERENCES merchants(id),
    uploaded_by UUID NOT NULL REFERENCES users(id),
    storage_uri VARCHAR(400) NOT NULL,
    content_sha256 CHAR(64) NOT NULL,
    language_detected VARCHAR(40),
    transcript TEXT,
    status VARCHAR(32) NOT NULL CHECK (status IN ('UPLOADING', 'PROCESSING', 'NEEDS_REVIEW', 'APPROVED', 'FAILED')),
    confidence NUMERIC(4,3),
    error_message TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (merchant_id, content_sha256)
);

CREATE TABLE deals (
    id UUID PRIMARY KEY,
    merchant_id UUID NOT NULL REFERENCES merchants(id),
    customer_id UUID REFERENCES customers(id),
    voice_record_id UUID REFERENCES voice_records(id),
    status VARCHAR(32) NOT NULL CHECK (
        status IN ('DRAFT', 'PROCESSING', 'NEEDS_REVIEW', 'APPROVED', 'ACTIVE', 'PARTIALLY_PAID', 'OVERDUE', 'COMPLETED', 'REJECTED', 'CANCELLED')
    ),
    quoted_amount NUMERIC(14,2) NOT NULL DEFAULT 0.00 CHECK (quoted_amount >= 0),
    agreed_amount NUMERIC(14,2) NOT NULL DEFAULT 0.00 CHECK (agreed_amount >= 0),
    discount_amount NUMERIC(14,2) NOT NULL DEFAULT 0.00 CHECK (discount_amount >= 0),
    advance_mentioned NUMERIC(14,2) NOT NULL DEFAULT 0.00 CHECK (advance_mentioned >= 0),
    verified_paid_amount NUMERIC(14,2) NOT NULL DEFAULT 0.00 CHECK (verified_paid_amount >= 0),
    outstanding_amount NUMERIC(14,2) NOT NULL DEFAULT 0.00 CHECK (outstanding_amount >= 0),
    currency CHAR(3) NOT NULL DEFAULT 'INR',
    offer_expiry_date DATE,
    payment_due_date DATE,
    payment_terms TEXT,
    approved_by UUID REFERENCES users(id),
    version BIGINT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_deals_merchant_status ON deals(merchant_id, status);
CREATE INDEX idx_deals_due_date ON deals(merchant_id, payment_due_date);

CREATE TABLE deal_items (
    id UUID PRIMARY KEY,
    deal_id UUID NOT NULL REFERENCES deals(id),
    product_id UUID REFERENCES products(id),
    product_name VARCHAR(200) NOT NULL,
    quantity INT NOT NULL DEFAULT 1 CHECK (quantity > 0),
    unit_price NUMERIC(14,2) NOT NULL DEFAULT 0.00 CHECK (unit_price >= 0)
);

CREATE TABLE deal_versions (
    id UUID PRIMARY KEY,
    deal_id UUID NOT NULL REFERENCES deals(id),
    version_number BIGINT NOT NULL,
    changed_by UUID NOT NULL REFERENCES users(id),
    snapshot_json JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE payment_links (
    id UUID PRIMARY KEY,
    merchant_id UUID NOT NULL REFERENCES merchants(id),
    deal_id UUID NOT NULL REFERENCES deals(id),
    provider VARCHAR(32) NOT NULL,
    provider_link_id VARCHAR(128) NOT NULL UNIQUE,
    short_url VARCHAR(400) NOT NULL,
    amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
    currency CHAR(3) NOT NULL DEFAULT 'INR',
    status VARCHAR(32) NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE payments (
    id UUID PRIMARY KEY,
    merchant_id UUID NOT NULL REFERENCES merchants(id),
    deal_id UUID NOT NULL REFERENCES deals(id),
    payment_link_id UUID REFERENCES payment_links(id),
    provider VARCHAR(32) NOT NULL,
    provider_event_id VARCHAR(128) NOT NULL UNIQUE,
    amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
    currency CHAR(3) NOT NULL DEFAULT 'INR',
    status VARCHAR(32) NOT NULL CHECK (status IN ('PENDING', 'PAID', 'PARTIAL', 'FAILED', 'EXPIRED', 'REFUNDED')),
    payment_method VARCHAR(64),
    webhook_verified BOOLEAN NOT NULL DEFAULT FALSE,
    settled_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_payments_merchant_deal ON payments(merchant_id, deal_id);

CREATE TABLE webhook_events (
    id UUID PRIMARY KEY,
    provider VARCHAR(32) NOT NULL,
    provider_event_id VARCHAR(128) NOT NULL UNIQUE,
    signature_valid BOOLEAN NOT NULL,
    processing_status VARCHAR(32) NOT NULL,
    payload_json JSONB NOT NULL,
    received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE reminders (
    id UUID PRIMARY KEY,
    merchant_id UUID NOT NULL REFERENCES merchants(id),
    deal_id UUID NOT NULL REFERENCES deals(id),
    customer_id UUID NOT NULL REFERENCES customers(id),
    template_name VARCHAR(80) NOT NULL,
    message_preview TEXT NOT NULL,
    scheduled_for TIMESTAMPTZ NOT NULL,
    status VARCHAR(32) NOT NULL,
    retry_count INT NOT NULL DEFAULT 0,
    version BIGINT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE promises (
    id UUID PRIMARY KEY,
    merchant_id UUID NOT NULL REFERENCES merchants(id),
    customer_id UUID NOT NULL REFERENCES customers(id),
    deal_id UUID REFERENCES deals(id),
    promise_text TEXT NOT NULL,
    promised_date DATE,
    promised_amount NUMERIC(14,2) DEFAULT 0.00,
    status VARCHAR(32) NOT NULL DEFAULT 'OPEN',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE agent_sessions (
    id UUID PRIMARY KEY,
    merchant_id UUID NOT NULL REFERENCES merchants(id),
    user_id UUID NOT NULL REFERENCES users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE agent_tool_logs (
    id UUID PRIMARY KEY,
    session_id UUID NOT NULL REFERENCES agent_sessions(id),
    merchant_id UUID NOT NULL REFERENCES merchants(id),
    tool_name VARCHAR(80) NOT NULL,
    authorized BOOLEAN NOT NULL,
    args_json JSONB NOT NULL,
    result_summary TEXT,
    executed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE outbox_events (
    id UUID PRIMARY KEY,
    merchant_id UUID NOT NULL REFERENCES merchants(id),
    aggregate_type VARCHAR(64) NOT NULL,
    aggregate_id UUID NOT NULL,
    event_type VARCHAR(80) NOT NULL,
    payload_json JSONB NOT NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'PENDING',
    retry_count INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    processed_at TIMESTAMPTZ
);

CREATE TABLE notification_logs (
    id UUID PRIMARY KEY,
    merchant_id UUID NOT NULL REFERENCES merchants(id),
    deal_id UUID REFERENCES deals(id),
    channel VARCHAR(32) NOT NULL,
    event_type VARCHAR(64) NOT NULL,
    recipient_phone VARCHAR(32),
    delivery_state VARCHAR(32) NOT NULL,
    provider_message_id VARCHAR(128),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE audit_logs (
    id UUID PRIMARY KEY,
    merchant_id UUID NOT NULL REFERENCES merchants(id),
    actor_user_id UUID REFERENCES users(id),
    category VARCHAR(32) NOT NULL,
    action VARCHAR(120) NOT NULL,
    entity_type VARCHAR(64) NOT NULL,
    entity_id VARCHAR(128),
    summary TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE idempotency_records (
    idempotency_key VARCHAR(128) PRIMARY KEY,
    merchant_id UUID NOT NULL REFERENCES merchants(id),
    endpoint VARCHAR(120) NOT NULL,
    response_status INT NOT NULL,
    response_body JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
