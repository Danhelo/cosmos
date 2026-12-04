# syntax=docker/dockerfile:1.7
# cosmos image: FastAPI API + built React SPA (web) and the parse worker, one image for both.
# Build from the repo root:  docker build -f deploy/Dockerfile -t cosmos .
# Multi-arch:                docker buildx build --platform linux/amd64,linux/arm64 -f deploy/Dockerfile .

ARG PYTHON_IMAGE=python:3.12-slim-trixie
ARG NODE_IMAGE=node:22-bookworm-slim
ARG UV_IMAGE=astral/uv:0.11.32

# --- web: the SPA is plain static files, so build it once on the build platform -------------
FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund
COPY web/ ./
# The app version feedback reports carry (the build has no .git to read it from): a commit or a tag.
ARG VITE_COSMOS_VERSION=""
ENV VITE_COSMOS_VERSION=${VITE_COSMOS_VERSION}
RUN npm run build

# --- build: resolve the locked Python environment into /opt/venv ----------------------------
FROM ${UV_IMAGE} AS uv
FROM ${PYTHON_IMAGE} AS build
COPY --from=uv /uv /usr/local/bin/uv
ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never \
    UV_PYTHON=/usr/local/bin/python3 \
    UV_PROJECT_ENVIRONMENT=/opt/venv
WORKDIR /src
COPY pyproject.toml uv.lock README.md LICENSE THIRD_PARTY_NOTICES.md ./
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --locked --no-dev --extra server --extra s3 --no-install-project
COPY src ./src
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --locked --no-dev --extra server --extra s3 --no-editable

# --- runtime ---------------------------------------------------------------------------------
FROM ${PYTHON_IMAGE} AS runtime
# postgresql-client provides pg_dump for `cosmos backup` (trixie ships PostgreSQL 17).
ARG INSTALL_PG_CLIENT=true
RUN if [ "$INSTALL_PG_CLIENT" = "true" ]; then \
        apt-get update \
        && apt-get install -y --no-install-recommends postgresql-client \
        && rm -rf /var/lib/apt/lists/*; \
    fi \
    && groupadd --system --gid 10001 cosmos \
    && useradd --system --uid 10001 --gid cosmos --home-dir /app --no-create-home \
        --shell /usr/sbin/nologin cosmos \
    && mkdir -p /app /data/blobs \
    && chown cosmos:cosmos /app /data /data/blobs

COPY --from=build /opt/venv /opt/venv
COPY --from=web /web/dist /app/web/dist
# The licence, and those of what the image bundles (the web app's fonts are in web/dist/licenses).
COPY LICENSE THIRD_PARTY_NOTICES.md /usr/share/doc/cosmos/
COPY --chmod=0755 deploy/entrypoint.sh /usr/local/bin/cosmos-entrypoint

ENV PATH=/opt/venv/bin:$PATH \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    HOME=/app \
    COSMOS_WEB_DIST=/app/web/dist \
    COSMOS_BLOB_DIR=/data/blobs

WORKDIR /app
USER cosmos:cosmos
EXPOSE 8000

# Only meaningful for `serve`; docker-compose.yml gives the worker its own (`cosmos worker --check`).
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
    CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/healthz', timeout=4)"]

ENTRYPOINT ["cosmos-entrypoint"]
CMD ["serve"]
