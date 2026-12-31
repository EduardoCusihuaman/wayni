#!/usr/bin/env bash
# Quita Tazama y conserva sus datos: los volúmenes de PostgreSQL, el namespace y
# las contraseñas de .tazama/, que la próxima instalación necesita.
source "$(dirname "$0")/lib.sh"

[[ -f $STATE_DIR/state-values.yaml ]] || exit 0

step "Quitando Tazama"
helm --kube-context "$KUBE_CONTEXT" -n tazama uninstall rule-w01 --ignore-not-found >/dev/null
hf destroy >/dev/null
