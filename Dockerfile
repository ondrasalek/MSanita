FROM node:24-slim AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web .
RUN npm run build

FROM rust:1.94-slim-trixie AS server
RUN apt-get update && apt-get install -y --no-install-recommends pkg-config libssl-dev
WORKDIR /server
COPY server .
RUN --mount=type=cache,target=/usr/local/cargo/registry --mount=type=cache,target=/server/target \
    cargo build --release --locked && cp target/release/msanita-server /msanita-server

FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libssl3t64 && rm -rf /var/lib/apt/lists/*
COPY --from=server /msanita-server /usr/local/bin/
COPY --from=web /web/dist /web
ENV BIND=0.0.0.0:8787 WEB_DIR=/web MAP_DIR=/map
USER nobody
CMD ["msanita-server"]
