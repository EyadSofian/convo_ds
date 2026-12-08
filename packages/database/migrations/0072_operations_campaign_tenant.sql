-- 0072_operations_campaign_tenant
-- Operations runs campaigns for the whole company.
--
-- 0064 granted Operations its campaign acts at `scoped`, so drafting, approving,
-- launching, pausing, resuming and cancelling were refused for any campaign
-- whose sending inbox was not on the membership's own scope — and refused
-- outright for a member with no inbox scope at all. In practice every
-- Operations user is expected to create, send, launch, pause and analyse any
-- campaign, so the four campaign acts move to `tenant`, like the campaign and
-- report reads already are. Conversation and contact acts stay `scoped`.
--
-- Mirrored in `packages/domain/src/iam/roles.ts` and `business-rules.md` §7;
-- `roles.test.ts` parses this file and fails if the two disagree.

DELETE FROM builtin_role_grants
 WHERE role_key = 'operations'
   AND permission_key IN ('campaign.approve', 'campaign.control', 'campaign.draft', 'campaign.launch');

INSERT INTO builtin_role_grants (role_key, permission_key, scope_level) VALUES
  ('operations', 'campaign.approve', 'tenant'),
  ('operations', 'campaign.control', 'tenant'),
  ('operations', 'campaign.draft', 'tenant'),
  ('operations', 'campaign.launch', 'tenant');

-- Every tenant's existing Operations role is brought to the new matrix. The
-- built-in grant trigger refuses any change to a built-in role's grants, so it
-- is paused for exactly this statement; the rows it writes equal the reference
-- table above, which is what the trigger exists to guarantee.
ALTER TABLE role_permissions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE role_permissions DISABLE TRIGGER role_permissions_builtin_immutable;

UPDATE role_permissions rp
   SET scope_level = g.scope_level
  FROM roles r
  JOIN builtin_role_grants g ON g.role_key = r.key
 WHERE rp.role_id = r.id
   AND rp.permission_key = g.permission_key
   AND r.is_builtin
   AND r.key = 'operations'
   AND rp.scope_level IS DISTINCT FROM g.scope_level;

ALTER TABLE role_permissions ENABLE TRIGGER role_permissions_builtin_immutable;
ALTER TABLE role_permissions FORCE ROW LEVEL SECURITY;
