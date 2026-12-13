FROM rust:1.93-bookworm
WORKDIR /workspace
COPY rust-common ./rust-common
COPY rust-agent ./rust-agent
COPY rust-sync ./rust-sync
COPY rust-telegram ./rust-telegram
RUN cargo fetch --locked --manifest-path rust-sync/Cargo.toml && cargo fetch --locked --manifest-path rust-telegram/Cargo.toml
COPY --from=node:24-bookworm /usr/local/bin/node /usr/local/bin/node
