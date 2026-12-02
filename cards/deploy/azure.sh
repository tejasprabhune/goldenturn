#!/usr/bin/env bash
# Build the image in Azure Container Registry and roll it out to Azure Container Apps.
#
#   deploy/azure.sh build    assemble the context and build the image remotely
#   deploy/azure.sh app      create or update the container app in each region
#
# Settings below; data comes from DATA (the card database, index and serving database).
set -euo pipefail
RG=${RG:-cardsearch}
LOCATION=${LOCATION:-eastus2}
ACR=${ACR:-cardsearchacr0057b8}
REGIONS=${REGIONS:-eastus2}
DATA=${DATA:-/home/user/data}
TAG=${TAG:-$(git -C "$(dirname "$0")/.." rev-parse --short HEAD)}
ROOT=$(cd "$(dirname "$0")/.." && pwd)

case "${1:-}" in
build)
  ctx="$DATA/deploy"
  cp "$ROOT/deploy/Dockerfile" "$ROOT/server/aliases.txt" "$ctx/"
  cp "$ROOT/server/target/release/cardsearch" "$ctx/"
  rm -rf "$ctx/web" "$ctx/index" "$ctx/models"
  cp -r "$ROOT/web" "$ctx/web" && cp -r "${INDEX:-$DATA/index}" "$ctx/index" && cp -r "$ROOT/server/models" "$ctx/models"
  az acr build --registry "$ACR" --image "cardsearch:$TAG" --file "$ctx/Dockerfile" "$ctx" --no-logs
  ;;
app)
  server=$(az acr show -n "$ACR" --query loginServer -o tsv)
  user=$(az acr credential show -n "$ACR" --query username -o tsv)
  pass=$(az acr credential show -n "$ACR" --query 'passwords[0].value' -o tsv)
  for region in $REGIONS; do
    env="cardsearch-$region"; app="cardsearch-$region"
    az containerapp env show -g "$RG" -n "$env" >/dev/null 2>&1 ||
      az containerapp env create -g "$RG" -n "$env" --location "$region" --logs-destination none >/dev/null
    if az containerapp show -g "$RG" -n "$app" >/dev/null 2>&1; then
      az containerapp update -g "$RG" -n "$app" --image "$server/cardsearch:$TAG" >/dev/null
    else
      az containerapp create -g "$RG" -n "$app" --environment "$env" --image "$server/cardsearch:$TAG" \
        --registry-server "$server" --registry-username "$user" --registry-password "$pass" \
        --ingress external --target-port 8080 --transport http \
        --cpu 1 --memory 2Gi --min-replicas 1 --max-replicas 5 >/dev/null
    fi
    echo "$region: https://$(az containerapp show -g "$RG" -n "$app" --query properties.configuration.ingress.fqdn -o tsv)"
  done
  # Front Door keeps what it served; a new page and script must replace them everywhere.
  if az afd profile show -g "$RG" --profile-name "${FD:-cardsearch-fd}" >/dev/null 2>&1; then
    az afd endpoint purge -g "$RG" --profile-name "${FD:-cardsearch-fd}" --endpoint-name cardsearch --content-paths "/*" --no-wait
    echo "purged the Front Door cache"
  fi
  ;;
*) echo "usage: $0 build|app" >&2; exit 1 ;;
esac
