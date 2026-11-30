#!/usr/bin/env bash
# Waits for the newest release run and prints what happened.
R=Vipex9999/void-code
ID="${1:-$(gh run list -R $R --limit 1 --json databaseId --jq '.[0].databaseId')}"
until [ "$(gh run view "$ID" -R $R --json status --jq .status)" = "completed" ]; do sleep 20; done
gh run view "$ID" -R $R --json conclusion,jobs --jq '.conclusion,(.jobs[]|"\(.name): \(.conclusion) \(.startedAt[11:19]) \(.completedAt[11:19])")'
gh run view "$ID" -R $R --log 2>/dev/null | grep -E $'\t[^\t]*Z (OK  |FAIL) ' | cut -f1,3 | cut -c1-320
gh run view "$ID" -R $R --log-failed 2>/dev/null | cut -f1,3 | grep -i -E "error|fail|timeout|assert|not ok" | grep -v -E "Removing|errors-" | tail -20 | cut -c1-260
