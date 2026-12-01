#!/usr/bin/env bash
# Publish the current HEAD to the public GitHub repo as one new commit on top of the last public one.
# Why: the working history has early commits with private notes in them, so the public repo gets
# snapshots (same files, its own short history) instead of the raw history. `.github/` is left out
# until the GitHub token has the `workflow` scope (`gh auth refresh -s workflow`).
# Works when: `git ls-remote origin main` equals `git rev-parse public` after a run.
# Stale when: the private history is clean enough to push directly; then push main and delete this.
# Usage: tools/publish-snapshot.sh "commit message"
set -euo pipefail
msg="${1:?commit message}"
cd "$(git rev-parse --show-toplevel)"
export GIT_TERMINAL_PROMPT=0
export GIT_INDEX_FILE=.git/public-index
git read-tree HEAD
git rm -q --cached -r --ignore-unmatch .github
tree=$(git write-tree)
unset GIT_INDEX_FILE
rm -f .git/public-index
parent=$(git rev-parse --verify -q public || true)
c=$(GIT_AUTHOR_NAME=Ren GIT_AUTHOR_EMAIL=ren@commons.local GIT_COMMITTER_NAME=Ren GIT_COMMITTER_EMAIL=ren@commons.local \
    git commit-tree "$tree" ${parent:+-p "$parent"} -m "$msg")
git update-ref refs/heads/public "$c"
git -c credential.helper= -c credential.helper='!gh auth git-credential' push origin "$c:refs/heads/main"
echo "published $c"
