#!/usr/bin/env bash
# Instala GitLab en kind y espera a que responda. Se puede volver a correr.
set -euo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
STATE_DIR=${GITOPS_STATE_DIR:-$ROOT/.gitops}
KUBE_CONTEXT=${KUBE_CONTEXT:-kind-wayni-local}
k() { kubectl --context "$KUBE_CONTEXT" "$@"; }
step() { printf '\033[1;36m==>\033[0m %s\n' "$*"; }

mkdir -p "$STATE_DIR"
# La contraseña de root queda en el volumen: se genera una sola vez.
if [[ ! -f $STATE_DIR/gitlab.env ]]; then
  (umask 077; echo "GITLAB_ROOT_PASSWORD=$(openssl rand -hex 16)" >"$STATE_DIR/gitlab.env")
fi

step "gitlab.wayni.test también dentro del cluster"
corefile=$(k -n kube-system get configmap coredns -o jsonpath='{.data.Corefile}')
rewrite='rewrite name gitlab.wayni.test gitlab.gitlab.svc.cluster.local'
if ! grep -qF "$rewrite" <<<"$corefile"; then
  # CoreDNS relee su configuración solo; no hace falta reiniciarlo.
  corefile=${corefile/$'ready\n'/$'ready\n    '"$rewrite"$'\n'}
  grep -qF "$rewrite" <<<"$corefile" || { echo "no se reconoce el Corefile" >&2; exit 1; }
  jq -n --arg c "$corefile" '{data: {Corefile: $c}}' |
    k -n kube-system patch configmap coredns --type merge --patch-file /dev/stdin >/dev/null
fi

step "GitLab (el primer arranque tarda varios minutos)"
k create namespace gitlab --dry-run=client -o yaml | k apply -f - >/dev/null
k -n gitlab create secret generic gitlab-root --from-env-file="$STATE_DIR/gitlab.env" \
  --dry-run=client -o yaml | k apply -f - >/dev/null
k apply -k "$ROOT/deploy/gitlab" >/dev/null
k -n gitlab rollout status statefulset/gitlab --timeout=30m
