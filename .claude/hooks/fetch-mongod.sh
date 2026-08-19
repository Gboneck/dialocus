#!/bin/bash
# Installs the mongod server binary natively (no docker) by downloading the
# official mongo:7 image layers from mirror.gcr.io over plain HTTPS and
# lifting /usr/bin/mongod out of them. The binary is the same one MongoDB
# ships in its Ubuntu packages.
#
# Why this route: the remote environment's egress policy blocks every direct
# MongoDB channel — fastdl.mongodb.org (tarballs, also what the Homebrew
# formula downloads), repo.mongodb.org (apt), and Docker Hub's layer CDN —
# while mirror.gcr.io and its storage.googleapis.com blob backend are allowed.
set -euo pipefail

DEST=/opt/mongodb/bin/mongod
if [ -x "$DEST" ]; then
  exit 0
fi

REGISTRY=https://mirror.gcr.io/v2/library/mongo
TAG=7
WORKDIR=$(mktemp -d)
trap 'rm -rf "$WORKDIR"' EXIT

TOKEN=$(curl -sS "https://mirror.gcr.io/v2/token?service=mirror.gcr.io&scope=repository:library/mongo:pull" | jq -r .token)
auth=(-H "Authorization: Bearer $TOKEN")
accept=(-H "Accept: application/vnd.oci.image.index.v1+json,application/vnd.docker.distribution.manifest.list.v2+json,application/vnd.oci.image.manifest.v1+json,application/vnd.docker.distribution.manifest.v2+json")

# Tag may resolve to a multi-platform index; select the linux/amd64 manifest.
manifest=$(curl -sS "${auth[@]}" "${accept[@]}" "$REGISTRY/manifests/$TAG")
digest=$(echo "$manifest" | jq -r '.manifests[]? | select(.platform.os == "linux" and .platform.architecture == "amd64") | .digest' | head -1)
if [ -n "$digest" ]; then
  manifest=$(curl -sS "${auth[@]}" "${accept[@]}" "$REGISTRY/manifests/$digest")
fi

# mongod lives in the layer that installed the mongodb-org packages — by far
# the largest — so scan layers biggest-first and stop at the first hit.
for layer in $(echo "$manifest" | jq -r '.layers | sort_by(-.size) | .[].digest'); do
  curl -sSL "${auth[@]}" "$REGISTRY/blobs/$layer" \
    | tar -xzf - -C "$WORKDIR" --wildcards '*bin/mongod' 2>/dev/null || true
  if [ -f "$WORKDIR/usr/bin/mongod" ]; then
    break
  fi
done

if [ ! -f "$WORKDIR/usr/bin/mongod" ]; then
  echo "fetch-mongod: mongod not found in any mongo:$TAG layer" >&2
  exit 1
fi

mkdir -p /opt/mongodb/bin
install -m 0755 "$WORKDIR/usr/bin/mongod" "$DEST"
ln -sf "$DEST" /usr/local/bin/mongod
