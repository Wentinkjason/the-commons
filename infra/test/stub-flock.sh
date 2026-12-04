#!/usr/bin/env bash
# What: a stand-in for `flock` (util-linux), for infra/test/*.test.sh only (copied into a temp bin folder as `flock`).
# Records each call in $STUB_LOG as "flock <args>" and exits $STUB_FLOCK_EXIT (default 0: the lock is taken; 1: another
# holder kept it past the wait). It locks nothing.
# Why: Git Bash on the dev machine has no flock, and the tests need to say "the lock is busy" on demand
# (infra/files-lib.sh take_db_lock, outside review 2026-12-02 M21).
# What makes it stale: take_db_lock calling flock some other way (the tests read "flock -w").
echo "flock $*" >> "${STUB_LOG:-/dev/null}"
exit "${STUB_FLOCK_EXIT:-0}"
