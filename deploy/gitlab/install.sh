#!/usr/bin/env bash
# Instala GitLab y espera a que responda. Se puede volver a correr.
source "$(dirname "$0")/lib.sh"

mkdir -p "$STATE_DIR"
# La contraseña de root queda en el volumen: se genera una sola vez.
if [[ ! -f $STATE_DIR/gitlab.env ]]; then
  (umask 077; echo "GITLAB_ROOT_PASSWORD=$(openssl rand -hex 16)" >"$STATE_DIR/gitlab.env")
fi

step "gitlab.wayni.127.0.0.1.nip.io también dentro del cluster"
# K3s vuelve a escribir la configuración de CoreDNS en cada arranque; lo que está
# en coredns-custom lo respeta.
k -n kube-system create configmap coredns-custom --dry-run=client -o yaml \
  --from-literal=gitlab.override='rewrite name gitlab.wayni.127.0.0.1.nip.io gitlab.gitlab.svc.cluster.local' |
  k apply -f - >/dev/null

step "GitLab (el primer arranque tarda varios minutos)"
k create namespace gitlab --dry-run=client -o yaml | k apply -f - >/dev/null
k -n gitlab create secret generic gitlab-root --from-env-file="$STATE_DIR/gitlab.env" \
  --dry-run=client -o yaml | k apply -f - >/dev/null
k apply -k "$ROOT/deploy/gitlab" >/dev/null
k -n gitlab rollout status statefulset/gitlab --timeout=30m

# El pod queda listo un momento antes de que Istio le mande tráfico.
for _ in $(seq 1 60); do
  curl -fsS -o /dev/null --resolve "$RESOLVE" "$GITLAB_URL/users/sign_in" 2>/dev/null && exit 0
  sleep 2
done
die "GitLab no responde en $GITLAB_URL"
