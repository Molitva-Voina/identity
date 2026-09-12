# Identity database models

The project uses Prisma ORM 6.12 with CommonJS and plain JavaScript.

## Structure

- `schema.prisma` contains the generator and PostgreSQL datasource.
- `enums.prisma` contains shared database enums.
- `tables/` contains exactly one database table per `.prisma` file.
- `migrations/` contains the versioned database changes.
- `index.js` exports a shared `PrismaClient` instance for Express services.

## Usage from JavaScript

```js
const prisma = require('./api/models');

const user = await prisma.user.findUnique({
  where: { id: 1n },
  include: {
    profile: true,
    roleAssignments: {
      include: { role: true },
    },
  },
});
```

## Commands

```text
npm run prisma:validate
npm run prisma:generate
npm run db:migrate:dev -- --name migration_name
npm run db:migrate:deploy
npm run db:migrate:status
npm run db:studio
```

`DATABASE_URL` должен содержать URL подключения к PostgreSQL. Для локальной разработки скопируйте
`.env.example` в `.env` и замените пароль.

Always normalize email addresses with `trim().toLowerCase()` before writes. The initial migration enforces this invariant.

Some PostgreSQL checks and partial indexes cannot be represented by the Prisma 6 schema language. They are intentionally stored in the initial `migration.sql`; do not replace that migration with a freshly generated one.
