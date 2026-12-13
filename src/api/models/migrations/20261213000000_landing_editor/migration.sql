BEGIN;

INSERT INTO identity.permissions (code, name)
VALUES ('content.landing.manage', 'Редактирование и публикация лендинга');

INSERT INTO identity.roles (code, name, description, is_system)
VALUES ('landing_editor', 'Редактор лендинга', 'Редактирование и публикация главной страницы', TRUE);

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM identity.roles r CROSS JOIN identity.permissions p
WHERE r.code = 'landing_editor' AND p.code = 'content.landing.manage';

COMMIT;
