#!/usr/bin/env bash
# Copies local images into the cluster: load-images.sh IMAGE...
source "$(dirname "$0")/lib.sh"
load_images "$@"
