#!/bin/sh
set -eu
set -o pipefail
umask 077
cd /backups
: "${AGE_RECIPIENT:?Missing encryption recipient}"
days=${DAILY_DAYS:-30}
months=${MONTHLY_DAYS:-365}
for n in "$days" "$months"; do
  case "$n" in ''|*[!0-9]*) exit 2;; esac
  test "$n" -gt 0
done
export PGCONNECT_TIMEOUT=10
run_backup() (
  set -e
  file="tracepulse-$(date -u +%Y%m%dT%H%M%SZ).dump.age"
  monthly="monthly-$(date -u +%Y%m).dump.age"
  trap 'rm -f "$file.partial" "$monthly.partial"' EXIT
  pg_isready -q -t 5 || { echo 'PostgreSQL is not ready' >&2; exit 1; }
  pg_dump --no-password --format=custom | age -r "$AGE_RECIPIENT" -o "$file.partial"
  mv "$file.partial" "$file"
  if [ ! -e "$monthly" ]; then
    cp "$file" "$monthly.partial"
    mv "$monthly.partial" "$monthly"
  fi
  find . -maxdepth 1 -type f -name 'tracepulse-????????T??????Z.dump.age' -mtime +"$days" -delete
  find . -maxdepth 1 -type f -name 'monthly-??????.dump.age' -mtime +"$months" -delete
  psql -X -w -v ON_ERROR_STOP=1 -c "INSERT INTO storage_backups(completed_at) VALUES (CURRENT_TIMESTAMP)"
)
# CronJobs must return the failure to Kubernetes. The local Docker worker
# stays alive across database restarts, even if the first connection fails.
if [ "${DAILY_LOOP:-false}" != true ]; then
  run_backup
  exit 0
fi
retry=10
while :; do
  # Keep errexit active inside run_backup, including the dump/age pipeline.
  set +e
  run_backup
  result=$?
  set -e
  if [ "$result" -eq 0 ]; then
    retry=10
    sleep 86400
  else
    echo "Backup failed; retrying in $retry seconds" >&2
    sleep "$retry"
    retry=$((retry * 2))
    if [ "$retry" -gt 900 ]; then retry=900; fi
  fi
done
