-- Content moderators may remove Community posts and comments, but cannot delete groups.
INSERT INTO "identity"."role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id"
FROM "identity"."roles" r
CROSS JOIN "identity"."permissions" p
WHERE r."code" = 'content_moderator'
  AND p."code" = 'community.content.delete_any'
ON CONFLICT DO NOTHING;
