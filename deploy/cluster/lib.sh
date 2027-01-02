# shellcheck shell=bash
# Shared by every script that talks to the lab. Use it with "source".
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
# What `make setup` adds to the kubeconfig. Always passed explicitly: a kubectl
# that points to another cluster must not change it.
KUBE_CONTEXT=${KUBE_CONTEXT:-wayni-local}
# The container that Floci runs as the EKS node.
EKS_NODE=floci-aws-wayni-eks-wayni

step() { printf '\033[1;36m==>\033[0m %s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }
k() { kubectl --context "$KUBE_CONTEXT" "$@"; }

# There is no registry in the lab: images go straight into the node. They are
# pinned because Kubernetes deletes unused images when the disk is 85% full, and
# these could not be downloaded again.
load_images() {
  local image
  docker save "$@" | docker exec -i "$EKS_NODE" ctr -n k8s.io images import - >/dev/null
  for image in "$@"; do
    docker exec "$EKS_NODE" ctr -n k8s.io images label \
      "docker.io/library/$image" io.cri-containerd.pinned=pinned >/dev/null
  done
}

# secret_value NAME: reads a secret Terraform created.
secret_value() {
  jq -n --arg id "$1" '{SecretId: $id}' |
    curl -fsS "$AWS_ENDPOINT_URL/" --aws-sigv4 aws:amz:us-east-1:secretsmanager --user test:test \
      -H 'Content-Type: application/x-amz-json-1.1' \
      -H 'X-Amz-Target: secretsmanager.GetSecretValue' -d @- | jq -er .SecretString
}

# Terraform and the calls above can only reach the emulator, never a real account.
unset AWS_PROFILE AWS_SESSION_TOKEN
export AWS_CONFIG_FILE=/dev/null AWS_SHARED_CREDENTIALS_FILE=/dev/null
export AWS_ACCESS_KEY_ID=test AWS_SECRET_ACCESS_KEY=test AWS_REGION=us-east-1
export AWS_ENDPOINT_URL=http://127.0.0.1:${FLOCI_PORT:-14566}
