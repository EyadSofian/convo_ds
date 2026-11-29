-- The inbound queue can empty before the receipt fold runs or finishes.
-- Keep a separate contentless marker until the delivery receipts are reconciled.
CREATE TABLE delivery_receipt_work (
  tenant_id uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  scheduled_at timestamptz NOT NULL DEFAULT now(),
  revision uuid NOT NULL DEFAULT gen_random_uuid()
);
CREATE INDEX delivery_receipt_work_schedule_idx ON delivery_receipt_work (scheduled_at, tenant_id);
GRANT SELECT,INSERT,UPDATE,DELETE ON delivery_receipt_work TO convo_app;

-- Sweep each existing workspace once to pick up receipts left by older workers.
ALTER TABLE tenants NO FORCE ROW LEVEL SECURITY;
INSERT INTO delivery_receipt_work (tenant_id)
SELECT id FROM tenants WHERE status = 'active';
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
