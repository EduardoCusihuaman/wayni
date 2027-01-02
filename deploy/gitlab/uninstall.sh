#!/usr/bin/env bash
# Quita GitLab y Argo CD con sus datos. Tazama sigue con el paquete que tenía.
source "$(dirname "$0")/lib.sh"

step "Quitando Argo CD"
k -n argocd delete application tazama-reglas --ignore-not-found >/dev/null 2>&1 || true
helm --kube-context "$KUBE_CONTEXT" -n argocd uninstall argocd --ignore-not-found >/dev/null
k delete namespace argocd --ignore-not-found >/dev/null

step "Quitando GitLab"
helm --kube-context "$KUBE_CONTEXT" -n gitlab uninstall gitlab-runner --ignore-not-found >/dev/null
k delete namespace gitlab --ignore-not-found >/dev/null
k -n kube-system delete configmap coredns-custom --ignore-not-found >/dev/null
k -n tazama delete job/publicar-reglas configmap/reglas-entrega configmap/reglas-publicar --ignore-not-found >/dev/null
# Son de la instalación borrada: la próxima genera otras.
rm -f "$STATE_DIR"/{gitlab.env,tokens.env,users.txt}
