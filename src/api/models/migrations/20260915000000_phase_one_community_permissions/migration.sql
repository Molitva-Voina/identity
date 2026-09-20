-- Phase-one church community provisioning and destructive content moderation.
INSERT INTO "identity"."permissions" ("code", "name") VALUES
  ('community.groups.create', 'Создание и привязка сообществ храмов'),
  ('community.content.delete_any', 'Удаление любых публикаций и комментариев Community')
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "identity"."role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id"
FROM "identity"."roles" r
CROSS JOIN "identity"."permissions" p
WHERE r."code" = 'admin'
  AND p."code" IN ('community.groups.create', 'community.content.delete_any')
ON CONFLICT DO NOTHING;
