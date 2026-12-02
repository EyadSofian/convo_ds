ALTER TABLE outbound_messages
  ADD COLUMN reply_to_inbound_event_id uuid,
  ADD COLUMN reply_to_provider_message_id text,
  ADD CONSTRAINT outbound_reply_inbound_event_fk
    FOREIGN KEY (tenant_id, reply_to_inbound_event_id)
      REFERENCES inbound_events (tenant_id, id) ON DELETE SET NULL (reply_to_inbound_event_id),
  ADD CONSTRAINT outbound_reply_context_ck
    CHECK (reply_to_provider_message_id IS NULL OR (conversation_id IS NOT NULL AND message_type = 'text'));

CREATE INDEX outbound_reply_inbound_event_idx
  ON outbound_messages (tenant_id, reply_to_inbound_event_id)
  WHERE reply_to_inbound_event_id IS NOT NULL;
