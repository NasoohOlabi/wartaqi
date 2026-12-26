FROM rust:1.95-bookworm AS build
WORKDIR /build
COPY rust-whatsapp/ ./
RUN cargo build --locked --release -j 2
FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && mkdir /data && chown 10001:10001 /data
COPY --from=build /build/target/release/wartaq-whatsapp /usr/local/bin/
USER 10001:10001
CMD ["wartaq-whatsapp"]
