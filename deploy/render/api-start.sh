#!/usr/bin/env bash
# Writes the Firebase service account from a secret env var to a private file, then starts Spring Boot.
set -euo pipefail
umask 077
if [ -n "${FIREBASE_SERVICE_ACCOUNT_JSON:-}" ]; then
  mkdir -p /tmp/codelock-secrets
  printf '%s' "$FIREBASE_SERVICE_ACCOUNT_JSON" > /tmp/codelock-secrets/firebase-service-account.json
  export FIREBASE_SERVICE_ACCOUNT_PATH=/tmp/codelock-secrets/firebase-service-account.json
  unset FIREBASE_SERVICE_ACCOUNT_JSON
fi
mkdir -p "${AUDIO_STORAGE_DIR:-/tmp/codelock-recordings}"
exec java -jar /app/app.jar
