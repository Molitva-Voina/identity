# Обновление Identity PostgreSQL 15 → 17.5

Процедура рассчитана на отдельную копию production data. Нельзя подключать volume PostgreSQL 15 напрямую к
контейнеру PostgreSQL 17.5: формат data directory между major versions несовместим.

## Подготовка и backup

1. Зафиксировать текущий image, migration status и контрольные количества строк в критичных таблицах схемы
   `identity`.
2. Остановить запись в Identity либо включить maintenance window.
3. Выполнить логический backup с PostgreSQL 15 в custom format:

   ```bash
   pg_dump --format=custom --no-owner --no-acl --file=identity-pg15.dump "$DATABASE_URL"
   ```

4. Проверить, что dump читается командой `pg_restore --list identity-pg15.dump`, и сохранить его вне рабочего
   volume вместе с checksum.

## Restore и проверка

1. Создать новый отдельный volume и запустить exact image `postgres:17.5-alpine`.
2. Создать пустую БД и роль Identity, затем восстановить dump:

   ```bash
   pg_restore --exit-on-error --no-owner --no-acl --dbname="$TARGET_DATABASE_URL" identity-pg15.dump
   ```

3. Направить disposable экземпляр приложения на `TARGET_DATABASE_URL` и выполнить только:

   ```bash
   DATABASE_URL="$TARGET_DATABASE_URL" pnpm db:migrate:deploy
   DATABASE_URL="$TARGET_DATABASE_URL" pnpm prisma:validate
   TEST_DATABASE_URL="$TARGET_DATABASE_URL" pnpm test:integration
   ```

4. Сверить migration status, контрольные количества строк, уникальные ограничения, `/ready`, вход, refresh,
   service JWKS и доставку outbox в оба sink.
5. Переключить production `DATABASE_URL` только после успешной проверки копии и нового backup перед cutover.

## Rollback

До окончания окна наблюдения volume PostgreSQL 15 и исходный dump остаются неизменными. При ошибке остановить
запись в PostgreSQL 17, вернуть предыдущий application image и исходный `DATABASE_URL`, затем проверить `/ready`.
Данные, записанные после cutover, нельзя копировать обратно физически: для них нужен отдельный согласованный
логический export/replay. Удалять старый volume и backup разрешается только после принятия обновления и завершения
срока rollback retention.
