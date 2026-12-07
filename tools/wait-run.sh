#!/usr/bin/env bash
# Waits for a release run and prints what happened.
#   bash tools/wait-run.sh          the release run started just now (gh workflow run release.yml …), or the next one
#   bash tools/wait-run.sh <run id> that run
# Only release.yml counts: the daily clock (clock.yml) starts runs too, and one of those waits for a whole day.
# Without an id it waits for a release run created after this script started, so it never reports an older run
# that is already finished. A run started by hand shortly before counts too (the clocks of this PC and GitHub differ,
# and gh workflow run returns before the run exists): WAIT_RUN_SLACK seconds, 120 by default.
R=Vipex9999/void-code
ID="$1"
if [[ -z "$ID" ]]; then
  since="$(date -u -d "-${WAIT_RUN_SLACK:-120} seconds" +%FT%TZ)"
  echo "Waiting for a release run created after $since …" >&2
  for _ in $(seq 1 90); do
    ID="$(gh run list -R $R -w release.yml --limit 20 --json databaseId,createdAt --jq "[.[] | select(.createdAt >= \"$since\")] | sort_by(.createdAt) | last | .databaseId // empty")"
    [[ -n "$ID" ]] && break
    sleep 10
  done
  [[ -n "$ID" ]] || { echo "No release run started within 15 minutes. Pass its id: bash tools/wait-run.sh <run id>" >&2; exit 1; }
  echo "Run $ID" >&2
fi
until [ "$(gh run view "$ID" -R $R --json status --jq .status)" = "completed" ]; do sleep 20; done
gh run view "$ID" -R $R --json conclusion,jobs --jq '.conclusion,(.jobs[]|"\(.name): \(.conclusion) \(.startedAt[11:19]) \(.completedAt[11:19])")'
gh run view "$ID" -R $R --log 2>/dev/null | grep -E $'\t[^\t]*Z (OK  |FAIL) ' | cut -f1,3 | cut -c1-320
gh run view "$ID" -R $R --log-failed 2>/dev/null | cut -f1,3 | grep -i -E "error|fail|timeout|assert|not ok" | grep -v -E "Removing|errors-" | tail -20 | cut -c1-260
