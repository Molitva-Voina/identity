FROM node:22.14.0-bookworm-slim AS base

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates openssl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

RUN corepack enable \
    && corepack prepare pnpm@10.15.1 --activate

FROM base AS dependencies

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml prisma.config.js ./
COPY src/api/models ./src/api/models
COPY src/config/load-env.js ./src/config/load-env.js
RUN pnpm install --frozen-lockfile

FROM base AS runtime

ENV NODE_ENV=production

COPY --from=dependencies /app/node_modules ./node_modules
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml prisma.config.js ./
COPY index.js openapi.yaml ./
COPY src ./src
COPY scripts ./scripts

USER node

EXPOSE 3000

CMD ["node", "index.js"]
