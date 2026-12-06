FROM node:24-bookworm AS build
WORKDIR /app
COPY --from=oven/bun:1.3.0 /usr/local/bin/bun /usr/local/bin/bun
COPY package.json bun.lock ./
COPY patches ./patches
RUN --mount=type=cache,id=wartaq-web-bun-packages,target=/root/.bun/install/cache,sharing=locked \
    bun install --frozen-lockfile --ignore-scripts
COPY index.html vite.config.ts tsconfig*.json ./
COPY src ./src
COPY shared ./shared
COPY public ./public
COPY scripts/precompress-assets.mjs ./scripts/precompress-assets.mjs
RUN npm exec -- vite build && node scripts/precompress-assets.mjs

FROM rust:1.93-bookworm AS rust-build
WORKDIR /app/rust-sync
COPY rust-common /app/rust-common
COPY rust-sync/Cargo.toml rust-sync/Cargo.lock ./
COPY rust-sync/src ./src
# BuildKit can reuse dependencies across checkouts. Rebuild our own crates from this checkout.
RUN --mount=type=cache,id=wartaq-web-cargo-registry,target=/usr/local/cargo/registry,sharing=locked \
    --mount=type=cache,id=wartaq-web-cargo-target,target=/app/rust-sync/target,sharing=locked \
    cargo clean --release --locked --package wartaq-workspace-relay --package wartaq-common && \
    cargo build --release --locked && \
    cp target/release/wartaq-workspace-relay /tmp/wartaq-web
COPY scripts/package-web-runtime.sh /tmp/package-web-runtime.sh
RUN sh /tmp/package-web-runtime.sh /tmp/wartaq-web /runtime

FROM gcr.io/distroless/static-debian12:nonroot
WORKDIR /app
ENV NODE_ENV=production ASSET_DIR=/app/dist PORT=3000
COPY --from=build /app/dist ./dist
COPY --from=rust-build /runtime/ /
USER 65532:65532
CMD ["wartaq-web"]
