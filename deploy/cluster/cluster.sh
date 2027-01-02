#!/usr/bin/env bash
# up: starts the AWS emulator, lets Terraform create the cluster in it and
#     connects kubectl. Run it again after changing the Terraform code.
# plan: shows what the next "up" would change.
# stop: frees the memory and keeps everything; "up" brings it back.
# down: deletes all of it, data included.
source "$(dirname "$0")/lib.sh"

# What Floci creates starts with this, and nothing else does.
FLOCI_PREFIX=floci-aws-wayni-

compose() { docker compose --progress quiet -f "$ROOT/deploy/cluster/compose.yaml" "$@"; }
tf() { terraform -chdir="$ROOT/terraform" "$@"; }

# After a restart the cluster takes a while, and Terraform cannot change or
# delete it until it is ready. Before the first apply there is none to wait for.
start_emulator() {
  compose up -d --wait
  for _ in $(seq 1 60); do
    [[ $(curl -sS "$AWS_ENDPOINT_URL/clusters/wayni" --user test:test \
      --aws-sigv4 aws:amz:us-east-1:eks | jq -r '.cluster.status // empty') == CREATING ]] || return 0
    sleep 5
  done
  die "the cluster did not start: check docker logs wayni-aws-floci-1"
}

# These describe what is in the cluster and are useless without it: the Terraform
# state and the GitLab tokens, which a new GitLab would reject.
forget_state() {
  rm -f "$ROOT"/terraform/terraform.tfstate{,.backup} "$ROOT"/.gitops/{gitlab.env,tokens.env,users.txt}
}

# Uses the administrator's certificate, taken from the node. With real AWS this
# would be `aws eks update-kubeconfig`.
connect_kubectl() {
  local dir field port
  dir=$(mktemp -d)
  docker exec "$EKS_NODE" cat /etc/rancher/k3s/k3s.yaml >"$dir/k3s.yaml"
  for field in certificate-authority client-certificate client-key; do
    sed -n "s/^ *$field-data: //p" "$dir/k3s.yaml" | base64 -d >"$dir/$field"
  done
  port=$(docker port "$EKS_NODE" 6443/tcp | head -1)
  kubectl config set-cluster "$KUBE_CONTEXT" --server="https://127.0.0.1:${port##*:}" \
    --certificate-authority="$dir/certificate-authority" --embed-certs=true >/dev/null
  kubectl config set-credentials "$KUBE_CONTEXT" --client-certificate="$dir/client-certificate" \
    --client-key="$dir/client-key" --embed-certs=true >/dev/null
  kubectl config set-context "$KUBE_CONTEXT" --cluster="$KUBE_CONTEXT" --user="$KUBE_CONTEXT" >/dev/null
  rm -rf "$dir"
  kubectl config use-context "$KUBE_CONTEXT" >/dev/null
}

case ${1:-} in
up)
  docker volume inspect wayni-aws_state >/dev/null 2>&1 || forget_state
  step "Starting the AWS emulator"
  start_emulator
  step "Creating the infrastructure with Terraform (the first time takes several minutes)"
  tf init -input=false >/dev/null
  tf apply -auto-approve -input=false -compact-warnings -var-file=lab.tfvars
  step "Connecting kubectl to the cluster"
  connect_kubectl
  k wait --for=create node --all --timeout=2m >/dev/null
  k wait --for=condition=Ready node --all --timeout=5m >/dev/null
  k -n kube-system wait --for=create deployment/coredns --timeout=2m >/dev/null
  k -n kube-system rollout status deployment/coredns --timeout=5m >/dev/null
  ;;
plan)
  tf plan -input=false -var-file=lab.tfvars
  ;;
stop)
  # Floci starts its containers again if they stop, so it goes first.
  compose stop
  docker ps -q --filter "name=^$FLOCI_PREFIX" | xargs -r docker stop -t 120 >/dev/null
  ;;
down)
  if [[ -f $ROOT/terraform/terraform.tfstate ]]; then
    step "Destroying what Terraform created"
    # Cleaning up must work even if the emulator is broken: what is left goes next.
    { (start_emulator) && tf destroy -auto-approve -input=false -var-file=lab.tfvars; } ||
      step "Terraform could not finish: deleting the containers directly"
  fi
  compose stop
  docker ps -aq --filter "name=^$FLOCI_PREFIX" | xargs -r docker rm -fv >/dev/null
  compose down -v --remove-orphans
  docker volume ls -q --filter "name=^$FLOCI_PREFIX" | xargs -r docker volume rm >/dev/null
  docker network ls -q --filter "name=^$FLOCI_PREFIX" | xargs -r docker network rm >/dev/null
  forget_state
  for item in context cluster user; do
    kubectl config "delete-$item" "$KUBE_CONTEXT" >/dev/null 2>&1 || true
  done
  ;;
*) die "usage: $0 up|plan|stop|down" ;;
esac
