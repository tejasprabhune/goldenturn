#!/usr/bin/env bash
# Copy the data that is not in git to Azure Blob Storage, or bring it back.
#
#   deploy/backup.sh up      upload the raw zips, both databases, the index and the labels
#   deploy/backup.sh down    download them: DATA/raw, DATA/cards.db, DATA/deploy/serve.db,
#                            DATA/index (the served index) and eval/out
#
# The container mirrors those paths: raw/*.zip, db/cards.db, db/serve.db, index/ and
# eval/out/ (candidate pools, teacher labels and logs). The account key is read at run time
# and never printed.
set -euo pipefail
RG=${RG:-cardsearch}
ACCOUNT=${ACCOUNT:-cardsearchdata0057b8}
CONTAINER=${CONTAINER:-cardsearch-data}
DATA=${DATA:-/home/user/data}
INDEX=${INDEX:-$DATA/index3}
ROOT=$(cd "$(dirname "$0")/.." && pwd)
export AZURE_STORAGE_ACCOUNT=$ACCOUNT
AZURE_STORAGE_KEY=$(az storage account keys list -g "$RG" -n "$ACCOUNT" --query '[0].value' -o tsv)
export AZURE_STORAGE_KEY
az storage container create -n "$CONTAINER" -o none

case "${1:-}" in
up)
  up() { az storage blob upload -c "$CONTAINER" -f "$1" -n "$2" --overwrite --max-connections 8 -o none; echo "  $2"; }
  for z in "$DATA"/raw/*.zip; do up "$z" "raw/$(basename "$z")"; done
  up "$DATA/cards.db" db/cards.db
  up "$DATA/deploy/serve.db" db/serve.db
  az storage blob upload-batch -d "$CONTAINER" -s "$INDEX" --destination-path index --overwrite -o none && echo "  index/"
  az storage blob upload-batch -d "$CONTAINER" -s "$ROOT/eval/out" --destination-path eval/out --overwrite -o none && echo "  eval/out/"
  ;;
down)
  mkdir -p "$DATA/deploy" "$ROOT/eval"
  az storage blob download-batch -d "$DATA" -s "$CONTAINER" --pattern 'raw/*' -o none
  az storage blob download-batch -d "$DATA" -s "$CONTAINER" --pattern 'index/*' -o none
  az storage blob download -c "$CONTAINER" -n db/cards.db -f "$DATA/cards.db" --max-connections 8 -o none
  az storage blob download -c "$CONTAINER" -n db/serve.db -f "$DATA/deploy/serve.db" --max-connections 8 -o none
  az storage blob download-batch -d "$ROOT" -s "$CONTAINER" --pattern 'eval/out/*' -o none
  echo "restored into $DATA and $ROOT/eval/out"
  ;;
*) echo "usage: $0 up|down" >&2; exit 1 ;;
esac
