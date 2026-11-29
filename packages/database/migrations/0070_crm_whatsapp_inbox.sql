ALTER TABLE crm_whatsapp_keys
  ADD COLUMN inbox_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN webhook_url text,
  ADD CHECK (webhook_url IS NULL OR inbox_enabled);

-- A reply uses an existing thread and the customer's open service window.
ALTER TABLE crm_whatsapp_sends
  ALTER COLUMN contact_id DROP NOT NULL,
  ALTER COLUMN opt_in_reference DROP NOT NULL;

-- The worker discovers pending work across tenants. Message content and the
-- webhook URL are loaded under the owning tenant's RLS context at delivery.
CREATE TABLE crm_whatsapp_webhook_queue (
  tenant_id uuid NOT NULL,
  key_id uuid NOT NULL,
  event_id uuid NOT NULL,
  due_at timestamptz NOT NULL DEFAULT now(),
  lease_id uuid,
  attempts integer NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id,key_id,event_id),
  FOREIGN KEY (tenant_id,key_id) REFERENCES crm_whatsapp_keys(tenant_id,id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id,event_id) REFERENCES inbound_events(tenant_id,id) ON DELETE CASCADE
);
CREATE INDEX crm_whatsapp_webhook_due_idx ON crm_whatsapp_webhook_queue(due_at,key_id,event_id);
GRANT SELECT,INSERT,UPDATE,DELETE ON crm_whatsapp_webhook_queue TO convo_app;
