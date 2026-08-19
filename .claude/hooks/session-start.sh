#!/bin/bash
# SessionStart hook for Claude Code on the web: installs workspace deps,
# brings up MongoDB on localhost:27017 (the API and its tests connect there,
# see TEST_SETUP.md), and installs the Google Cloud CLI for Cloud Run deploys
# (see DEPLOYMENT.md). Idempotent — cached container state makes reruns
# near-instant.
#
# Host choices are dictated by the remote environment's egress policy:
# Docker Hub's layer CDN, repo.mongodb.org, and dl.google.com are blocked,
# while mirror.gcr.io (Google's Docker Hub mirror), storage.googleapis.com,
# and registry.npmjs.org are allowed. MongoDB therefore comes from
# mirror.gcr.io, gcloud from its release bucket on storage.googleapis.com,
# and mongosh from npm.
set -euo pipefail

# Web sessions only — local machines manage their own services.
[ "${CLAUDE_CODE_REMOTE:-}" = "true" ] || exit 0

cd "$CLAUDE_PROJECT_DIR"

echo "[session-start] installing workspace dependencies"
pnpm install

# --- MongoDB on localhost:27017 (shared with the uniteforrights repo's hook) --
mongo_is_up() {
  (exec 3<>/dev/tcp/127.0.0.1/27017) 2>/dev/null && exec 3>&- 3<&-
}

if ! mongo_is_up; then
  if ! docker info >/dev/null 2>&1; then
    echo "[session-start] starting docker daemon"
    dockerd >/var/log/dockerd.log 2>&1 &
    for _ in $(seq 1 30); do docker info >/dev/null 2>&1 && break; sleep 1; done
    docker info >/dev/null 2>&1 || { echo "[session-start] dockerd failed to start (see /var/log/dockerd.log)"; exit 1; }
  fi

  if docker inspect dev-mongo >/dev/null 2>&1; then
    docker start dev-mongo >/dev/null
  else
    if ! docker image inspect mongo:7 >/dev/null 2>&1; then
      echo "[session-start] pulling mongo:7 via mirror.gcr.io"
      docker pull -q mirror.gcr.io/library/mongo:7
      docker tag mirror.gcr.io/library/mongo:7 mongo:7
    fi
    docker run -d --name dev-mongo -p 27017:27017 --restart unless-stopped mongo:7 >/dev/null
  fi

  for _ in $(seq 1 30); do mongo_is_up && break; sleep 1; done
  mongo_is_up || { echo "[session-start] mongodb did not come up"; exit 1; }
fi
echo "[session-start] mongodb up on localhost:27017"

# --- mongosh (client shell, handy for inspecting data) --------------------
if ! command -v mongosh >/dev/null 2>&1; then
  echo "[session-start] installing mongosh"
  npm install -g mongosh >/dev/null 2>&1
  mongosh --quiet --eval 'disableTelemetry()' mongodb://localhost:27017 >/dev/null 2>&1 || true
fi

# --- Google Cloud CLI (Cloud Run deploys, see DEPLOYMENT.md) --------------
# Auth: with a GCP credential attached to the Claude environment, the proxy
# injects it via CLOUDSDK_AUTH_ACCESS_TOKEN; otherwise authenticate with
# `gcloud auth login --no-launch-browser` or a service-account key.
GCLOUD_VERSION=581.0.0   # bump deliberately; releases: gs://cloud-sdk-release
if [ ! -x /opt/google-cloud-sdk/bin/gcloud ]; then
  echo "[session-start] installing google-cloud-cli ${GCLOUD_VERSION}"
  curl -sS -o /tmp/gcloud.tar.gz \
    "https://storage.googleapis.com/cloud-sdk-release/google-cloud-cli-${GCLOUD_VERSION}-linux-x86_64.tar.gz"
  tar -xzf /tmp/gcloud.tar.gz -C /opt && rm /tmp/gcloud.tar.gz
  /opt/google-cloud-sdk/install.sh --quiet --usage-reporting false \
    --command-completion false --path-update false >/dev/null
fi
ln -sf /opt/google-cloud-sdk/bin/gcloud /opt/google-cloud-sdk/bin/gsutil \
  /opt/google-cloud-sdk/bin/bq /usr/local/bin/
# The egress proxy re-terminates TLS; gcloud must trust its CA bundle.
if [ -f /root/.ccr/ca-bundle.crt ]; then
  gcloud config set core/custom_ca_certs_file /root/.ccr/ca-bundle.crt --quiet 2>/dev/null || true
fi

echo "[session-start] done: mongodb + mongosh + gcloud ready"
