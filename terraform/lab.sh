#!/usr/bin/env bash
# Applies this configuration to the MiniStack that runs in kind, and moves the
# wallet to what Terraform created. It can never reach a real AWS account.
set -euo pipefail
cd "$(dirname "$0")"

KUBE_CONTEXT=${KUBE_CONTEXT:-kind-wayni-local}
PORT=${TERRAFORM_LAB_PORT:-14566}
IN_CLUSTER=http://ministack.ministack.svc.cluster.local:4566/000000000000

unset AWS_PROFILE AWS_SESSION_TOKEN
export AWS_CONFIG_FILE=/dev/null AWS_SHARED_CREDENTIALS_FILE=/dev/null
export AWS_ACCESS_KEY_ID=test AWS_SECRET_ACCESS_KEY=test
export AWS_ENDPOINT_URL=http://127.0.0.1:$PORT

step() { printf '\033[1;36m==>\033[0m %s\n' "$*"; }
die() { printf '%s\n' "$*" >&2; exit 1; }
k() { kubectl --context "$KUBE_CONTEXT" "$@"; }
app() { k -n wayni "$@"; }
tf() { terraform "$@" -input=false -var-file=lab.tfvars; }

sqs() {
  local action=$1
  shift
  curl -fsS "$AWS_ENDPOINT_URL/" -d "Action=$action" -d Version=2012-11-05 "$@"
}

secret_value() {
  jq -n --arg id "$1" '{SecretId: $id}' |
    curl -fsS "$AWS_ENDPOINT_URL/" -H 'Content-Type: application/x-amz-json-1.1' \
      -H 'X-Amz-Target: secretsmanager.GetSecretValue' -d @- | jq -er .SecretString
}

connect() {
  for tool in terraform kubectl jq curl; do
    command -v "$tool" >/dev/null || die "$tool is missing"
  done
  k -n ministack rollout status deployment/ministack --timeout=120s >/dev/null ||
    die "MiniStack is not running: run 'make setup' first"
  # Restarting transaction-api would start a rollout that needs traffic to finish.
  [[ -z $(app get canary -o name 2>/dev/null) ]] ||
    die "Flagger is managing transaction-api: run 'make scenario-clean k8s-apply-core' first"

  # Called directly: through k() the trap would stop a subshell, not kubectl.
  kubectl --context "$KUBE_CONTEXT" -n ministack port-forward service/ministack "$PORT:4566" >/dev/null &
  trap 'kill %1 2>/dev/null || true' EXIT
  for _ in $(seq 1 30); do
    kill -0 %1 2>/dev/null || die "port $PORT is in use: set TERRAFORM_LAB_PORT"
    curl -fsS -o /dev/null "$AWS_ENDPOINT_URL/_ministack/health" 2>/dev/null && break
    sleep 1
  done
  terraform init -input=false >/dev/null
}

current_queue() { app get configmap sqs-config -o jsonpath='{.data.SQS_QUEUE_RECEIPT_COMMANDS}'; }

# Messages waiting or being processed; "missing" if the queue does not exist.
pending() {
  local attributes
  attributes=$(sqs GetQueueAttributes --data-urlencode "QueueUrl=$IN_CLUSTER/$1" \
    -d AttributeName.1=All 2>/dev/null) || { echo missing; return; }
  tr '<' '\n' <<<"$attributes" |
    awk -F'>' '/^Name>ApproximateNumberOfMessages(NotVisible)?$/ {on=1; next} on && /^Value>/ {sum+=$2; on=0} END {print sum+0}'
}

restart() {
  app rollout restart "deployment/$1" >/dev/null
  app rollout status "deployment/$1" --timeout=180s >/dev/null
  # The old pods keep working while they shut down.
  while app get pods -l "app.kubernetes.io/name=$1" -o json |
    jq -e 'any(.items[]; .metadata.deletionTimestamp)' >/dev/null; do sleep 1; done
}

# Only the AML extension has a database. Takes effect when the API restarts.
set_database_password() {
  local password url
  app get secret wallet-database >/dev/null 2>&1 || return 0
  password=$(secret_value "$1")
  url="postgresql://wallet:$password@wallet-postgres:5432/wallet"
  [[ $(app get secret wallet-database -o jsonpath='{.data.DATABASE_URL}' | base64 -d) != "$url" ]] || return 0

  step "Rotating the wallet database password"
  # Through stdin, so the password never shows up in a process list.
  printf "ALTER ROLE wallet PASSWORD '%s';" "$password" |
    app exec -i wallet-postgres-0 -- psql -q -v ON_ERROR_STOP=1
  printf '%s' "$password" | jq -Rs '{stringData: {WALLET_PASSWORD: .}}' |
    app patch secret wallet-database-admin --type merge --patch-file /dev/stdin >/dev/null
  printf '%s' "$url" | jq -Rs '{stringData: {DATABASE_URL: .}}' |
    app patch secret wallet-database --type merge --patch-file /dev/stdin >/dev/null
}

# Restarts even if the queue is the same: an interrupted run may have changed
# the configuration without reaching this point.
use_queue() {
  local queue=$1 previous
  previous=$(current_queue)
  step "Moving receipts from $previous to $queue"
  jq -n --arg q "$queue" --arg url "$IN_CLUSTER/$queue" \
    '{data: {SQS_QUEUE_RECEIPT_COMMANDS: $q, SQS_QUEUE_URL: $url}}' |
    app patch configmap sqs-config --type merge --patch-file /dev/stdin >/dev/null
  # The API moves first; the worker follows once the old queue is empty.
  restart transaction-api
  for _ in $(seq 1 60); do
    if [[ $(pending "$previous") =~ ^(0|missing)$ ]]; then
      restart receipt-worker
      return
    fi
    sleep 1
  done
  die "$previous still has messages: check receipt-worker and run this again"
}

# MiniStack keeps everything in memory. After a restart the state describes
# resources that are gone, and looking for each one takes minutes.
forget_lost_resources() {
  local queue
  queue=$(terraform output -json | jq -r '.receipts_queue.value // empty')
  [[ -n $queue && $(pending "$queue") == missing ]] || return 0
  step "MiniStack restarted and lost everything: starting from scratch"
  rm -f terraform.tfstate terraform.tfstate.backup
}

case ${1:-} in
up)
  connect
  forget_lost_resources
  step "Applying Terraform to MiniStack"
  tf apply -auto-approve
  set_database_password "$(terraform output -raw wallet_database_secret)"
  use_queue "$(terraform output -raw receipts_queue)"
  ;;
status)
  connect
  queue=$(current_queue)
  printf 'Resources in the state:  %s\n' "$(terraform state list | grep -vc '^data\.')"
  printf 'Queue the wallet uses:   %s (%s pending)\n' "$queue" "$(pending "$queue")"
  ;;
down)
  connect
  forget_lost_resources
  # The queue of the base manifests, in case MiniStack restarted since.
  sqs CreateQueue -d QueueName=receipt-commands >/dev/null
  use_queue receipt-commands
  step "Destroying what Terraform created"
  # The wallet keeps its current database password: it lives in the cluster.
  tf destroy -auto-approve
  ;;
*) die "usage: $0 up|status|down" ;;
esac
