#!/usr/bin/env bash
# Run one configuration through Harbor on a list of SWE-rebench task ids.
#
#   scripts/run_config.sh A    HELDOUT.md     # Pi pinned to the strongest model (policy tier "frontier")
#   scripts/run_config.sh B    HELDOUT.md     # Pi pinned to the cheapest model  (policy tier "cheap")
#   scripts/run_config.sh Best HELDOUT.md     # Pi with copperline-router (copperline/auto)
#   scripts/run_config.sh Best tuning.txt     # tuning ids; write to runs-tuning/ instead
#
# Task-id files: one id per line; lines starting with '#' or '-' bullets are fine.
# Needs: docker, harbor (pinned below), and a .env file with provider keys at the repo root.
# Keys are read by Harbor from .env; they never appear on a command line.
set -euo pipefail

CONFIG="${1:?config: A | B | Best}"
IDS_FILE="${2:?file with task ids}"
OUT_ROOT="${OUT_ROOT:-runs}"
DATASET="${DATASET:?set DATASET to the SWE-rebench dataset name@version (harbor datasets list | grep -i rebench)}"
PI_VERSION="${PI_VERSION:-1.8.0}"
CONCURRENCY="${CONCURRENCY:-2}"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO"

model_of_tier() { python3 -c "import yaml,sys; print(yaml.safe_load(open('policy.yaml'))['tiers'][sys.argv[1]]['model'])" "$1"; }
pinned() { python3 -c "import yaml; print(yaml.safe_load(open('policy.yaml'))['pinned_model'])"; }

case "$CONFIG" in
  A)    AGENT=(-a pi);                                MODEL="$(pinned)" ;;
  B)    AGENT=(-a pi);                                MODEL="$(model_of_tier cheap)" ;;
  Best) AGENT=(-a harness.router_pi_agent:RouterPiAgent); MODEL="copperline/auto"; export PYTHONPATH="$REPO${PYTHONPATH:+:$PYTHONPATH}" ;;
  *) echo "unknown config $CONFIG" >&2; exit 2 ;;
esac

# Task ids: strip comments, bullets, blank lines.
mapfile -t IDS < <(sed -E 's/^\s*[-*]\s*//; s/#.*//; s/`//g; s/\s+$//' "$IDS_FILE" | grep -E '\S' || true)
[ "${#IDS[@]}" -gt 0 ] || { echo "no task ids in $IDS_FILE" >&2; exit 2; }
INCLUDE=()
for id in "${IDS[@]}"; do INCLUDE+=(-i "$id"); done

JOB="${CONFIG}-$(date -u +%Y%m%dT%H%M%SZ)"
echo "config=$CONFIG model=$MODEL pi=$PI_VERSION tasks=${#IDS[@]} job=$OUT_ROOT/$CONFIG/$JOB"

harbor run \
  -d "$DATASET" "${INCLUDE[@]}" \
  "${AGENT[@]}" -m "$MODEL" --ak "version=$PI_VERSION" \
  --env-file .env \
  -o "$OUT_ROOT/$CONFIG" --job-name "$JOB" \
  -n "$CONCURRENCY" -y

# Record exactly what ran, next to the results.
{
  echo "config: $CONFIG"; echo "model: $MODEL"; echo "pi_version: $PI_VERSION"
  echo "harbor_version: $(harbor --version 2>/dev/null || pip show harbor 2>/dev/null | awk '/^Version/{print $2}')"
  echo "agent: ${AGENT[*]}"; echo "dataset: $DATASET"; echo "policy_version: $(python3 -c "import yaml; print(yaml.safe_load(open('policy.yaml'))['version'])")"
  echo "git_commit: $(git rev-parse HEAD)"; echo "ids_file: $IDS_FILE"
} > "$OUT_ROOT/$CONFIG/$JOB/RUN_INFO.yaml"
echo "done: $OUT_ROOT/$CONFIG/$JOB"
