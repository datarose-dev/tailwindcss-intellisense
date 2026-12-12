#!/usr/bin/env bash
set -euo pipefail

open=$(gh pr list --repo "$GITHUB_REPOSITORY" --base master --state open \
  --json headRefName --jq '.[].headRefName | select(startswith("automation/upstream-"))')
if [[ -n "$open" ]]; then
  echo "Review the existing sync PR first: $open"
  exit 0
fi

git fetch --no-tags https://github.com/tailwindlabs/tailwindcss-intellisense.git refs/heads/main
target=$(git rev-parse FETCH_HEAD)
git merge-base --is-ancestor origin/upstream "$target"
if git merge-base --is-ancestor "$target" HEAD; then
  echo "Already up to date."
  exit 0
fi

branch="automation/upstream-$target"
git switch -c "$branch"
git config user.name 'github-actions[bot]'
git config user.email '41898282+github-actions[bot]@users.noreply.github.com'
if ! git merge --no-ff --no-commit "$target"; then
  git rev-parse --verify MERGE_HEAD >/dev/null
fi
git restore --source=HEAD --staged --worktree -- .github README.md LICENSE UPSTREAM-LICENSE \
  .datarose 'packages/*/README.md' 'packages/*/LICENSE' 'packages/*/UPSTREAM-LICENSE'
if [[ -n $(git diff --name-only --diff-filter=U) ]]; then
  git diff --name-only --diff-filter=U
  echo 'Resolve upstream conflicts manually before pushing.'
  exit 1
fi
git commit -m "chore(sync): merge upstream $target"
git push --atomic origin "$target:refs/heads/upstream" "HEAD:refs/heads/$branch"
gh pr create --repo "$GITHUB_REPOSITORY" --base master --head "$branch" \
  --title "chore(sync): merge upstream ${target:0:12}" \
  --body "Review https://github.com/tailwindlabs/tailwindcss-intellisense/commit/$target and verify the extension before merging."
