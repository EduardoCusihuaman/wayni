#!/usr/bin/env bash
# Construye tazama-ci y la carga en kind.
source "$(dirname "$0")/../scripts/lib.sh"

step "Imagen tazama-ci:$TAZAMA_VERSION"
[[ -d $HELM_CHECKOUT ]] || die "falta $HELM_CHECKOUT: corré make aml-up"
docker build -q -t "tazama-ci:$TAZAMA_VERSION" -f "$TAZAMA_DIR/ci/Dockerfile" \
  --build-arg "TAZAMA_VERSION=$TAZAMA_VERSION" \
  --build-arg "EVENT_DIRECTOR_VERSION=$EVENT_DIRECTOR_VERSION" \
  --build-context "sql=$HELM_CHECKOUT/charts/tazama-files/sql" \
  "$TAZAMA_DIR" >/dev/null
kind load docker-image --name "$KIND_CLUSTER" "tazama-ci:$TAZAMA_VERSION" >/dev/null 2>&1
