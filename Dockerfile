FROM node:24-bookworm AS build
WORKDIR /app
COPY --from=oven/bun:1.3.0 /usr/local/bin/bun /usr/local/bin/bun
COPY package.json bun.lock ./
COPY patches ./patches
RUN bun install --frozen-lockfile --ignore-scripts
COPY index.html vite.config.ts tsconfig*.json ./
COPY src ./src
COPY shared ./shared
COPY public ./public
COPY scripts/precompress-assets.mjs ./scripts/precompress-assets.mjs
RUN npm exec -- vite build && node scripts/precompress-assets.mjs

FROM rust:1.93-bookworm AS rust-build
WORKDIR /app/rust-sync
COPY rust-common/Cargo.toml ../rust-common/Cargo.toml
COPY rust-agent/Cargo.toml ../rust-agent/Cargo.toml
COPY rust-sync/Cargo.toml rust-sync/Cargo.lock ./
# Keep the dependency layer reusable when only application source changes.
RUN mkdir -p src ../rust-common/src ../rust-agent/src && \
    printf 'fn main() {}\n' > src/main.rs && \
    touch ../rust-common/src/lib.rs ../rust-agent/src/lib.rs && \
    cargo build --release --locked && \
    cargo clean --release --locked --package wartaq-workspace-relay --package wartaq-common --package wartaq-agent
COPY rust-common/src ../rust-common/src
COPY rust-agent/src ../rust-agent/src
COPY rust-sync/src ./src
RUN cargo build --release --locked && \
    cp target/release/wartaq-workspace-relay /tmp/wartaq-web
COPY scripts/package-web-runtime.sh /tmp/package-web-runtime.sh
RUN sh /tmp/package-web-runtime.sh /tmp/wartaq-web /runtime

FROM gcr.io/distroless/static-debian12:nonroot
WORKDIR /app
ENV NODE_ENV=production ASSET_DIR=/app/dist PORT=3000
ENV MALLOC_MMAP_THRESHOLD_=131072 MALLOC_ARENA_MAX=4
COPY --from=build /app/dist ./dist
COPY --from=rust-build /runtime/ /
USER 65532:65532
CMD ["wartaq-web"]
