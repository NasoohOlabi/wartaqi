FROM node:24-bookworm
WORKDIR /app
COPY --from=oven/bun:1.3.0 /usr/local/bin/bun /usr/local/bin/bun
COPY package.json bun.lock ./
COPY patches ./patches
RUN bun install --frozen-lockfile --ignore-scripts
RUN npm exec -- playwright install --with-deps chromium
WORKDIR /workspace
