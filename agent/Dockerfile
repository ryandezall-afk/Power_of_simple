# =============================================================================
# Stage 1: Builder — compile wheels/dependencies in an isolated venv
# =============================================================================
FROM python:3.12-slim AS builder

WORKDIR /build

RUN apt-get update \
    && apt-get install -y --no-install-recommends build-essential \
    && rm -rf /var/lib/apt/lists/*

RUN python -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"

COPY requirements.txt .
RUN pip install --no-cache-dir --upgrade pip \
    && pip install --no-cache-dir -r requirements.txt

# =============================================================================
# Stage 2: Runtime — minimal production image
# =============================================================================
FROM python:3.12-slim AS runtime

ARG AGENT_VERSION=0.1.22

LABEL org.opencontainers.image.title="pos-agent" \
      org.opencontainers.image.description="Power of Simple — Universal Zero-Config Server Agent" \
      org.opencontainers.image.version="${AGENT_VERSION}" \
      org.opencontainers.image.source="https://github.com/ryandezall-afk/Power_of_simple"

WORKDIR /srv/agent

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONIOENCODING=utf-8 \
    LANG=C.UTF-8 \
    PATH="/opt/venv/bin:$PATH" \
    POS_PORT=8420 \
    POS_AGENT_VERSION=${AGENT_VERSION}

COPY --from=builder /opt/venv /opt/venv

RUN mkdir -p /config /media /downloads

COPY app ./app
COPY web ./web

EXPOSE 8420

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD python -c "import os, urllib.request; urllib.request.urlopen(f'http://127.0.0.1:{os.getenv(\"POS_PORT\", \"8420\")}/version', timeout=3)"

CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port \"${POS_PORT:-8420}\""]
