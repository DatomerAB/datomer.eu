-- One license per Stripe Checkout Session; the subscription link drives renewals.
CREATE TABLE IF NOT EXISTS stripe_checkout_licenses (
    checkout_session_id TEXT PRIMARY KEY,
    event_id TEXT NOT NULL,
    license_id TEXT NOT NULL UNIQUE REFERENCES license_records(license_id),
    stripe_subscription_id TEXT UNIQUE,
    created_at TEXT NOT NULL
);

-- Email outbox. delivery_key is 'checkout:<session>' or 'invoice:<invoice>' so retries
-- never send twice. recipient_email is cleared once the email is sent.
CREATE TABLE IF NOT EXISTS license_deliveries (
    delivery_id TEXT PRIMARY KEY,
    delivery_key TEXT NOT NULL UNIQUE,
    license_id TEXT NOT NULL REFERENCES license_records(license_id),
    reason TEXT NOT NULL CHECK (reason IN ('purchase', 'renewal')),
    recipient_email TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    next_attempt_at TEXT NOT NULL,
    last_error TEXT,
    created_at TEXT NOT NULL,
    sent_at TEXT,
    CHECK (status != 'sent' OR (recipient_email IS NULL AND sent_at IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS license_deliveries_pending_idx
    ON license_deliveries (status, next_attempt_at);
