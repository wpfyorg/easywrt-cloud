#!/bin/sh
# Nightly backup: consistent SQLite copy plus uploaded backup files, sent to R2.
set -eu

DATA_DIR="${DATA_DIR:-/var/lib/easywrt-cloud}"
R2_REMOTE="${R2_REMOTE:-r2:easywrt-cloud-backups}"
KEEP_DAYS="${KEEP_DAYS:-30}"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

sqlite3 "$DATA_DIR/cloud.db" ".timeout 5000" ".backup '$WORK/cloud.db'"
tar -czf "$WORK/cloud.tar.gz" -C "$WORK" cloud.db -C "$DATA_DIR" backups

STAMP="$(date -u +%Y-%m-%dT%H%M%SZ)"
rclone copyto "$WORK/cloud.tar.gz" "$R2_REMOTE/$STAMP.tar.gz"
rclone delete --min-age "${KEEP_DAYS}d" "$R2_REMOTE"
