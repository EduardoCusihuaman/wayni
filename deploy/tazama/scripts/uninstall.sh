#!/usr/bin/env bash
# Quita Tazama y conserva sus datos: los volúmenes de PostgreSQL, el namespace y
# las contraseñas de .tazama/, que la próxima instalación necesita.
source "$(dirname "$0")/lib.sh"

[[ -f $STATE_DIR/state-values.yaml ]] || exit 0

k -n argocd get application tazama >/dev/null 2>&1 &&
  die "Argo CD maneja Tazama y lo volvería a instalar: corré antes make gitops-down"

step "Quitando Tazama"
hf destroy >/dev/null
# Lo que haya instalado Argo CD no figura en Helm.
"$TAZAMA_DIR/scripts/render.sh" | k delete --ignore-not-found -f - >/dev/null
