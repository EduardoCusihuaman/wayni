#!/usr/bin/env bash
# Compara el paquete que pide Git con el que Tazama usa. Argo CD no puede verlo:
# solo sabe si el Job corrió.
source "$(dirname "$0")/lib.sh"
load_tokens
# Después de leer los tokens: las dos usan STATE_DIR.
source "$ROOT/deploy/tazama/scripts/lib.sh"

wanted=$(api "$ROOT_TOKEN" GET "projects/$PROJECT/repository/files/activo.json/raw?ref=entregas" | jq -r .package)
wanted=${wanted#wallet-}
active=$(active_package)
printf 'Git pide:    %s\nTazama usa:  %s\n' "$wanted" "$active"
k -n argocd get application tazama-reglas -o jsonpath='Argo CD:     {.status.sync.status}, {.status.health.status}{"\n"}'
[[ $wanted == "$active" ]] || die "Tazama no usa lo que pide Git"
