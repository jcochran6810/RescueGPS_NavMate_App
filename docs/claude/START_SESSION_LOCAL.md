# Start a session without the hook (local, or the hook did not run)

Do this before any other work:

1. `git fetch origin --prune`
2. `git checkout <working-branch>`; create it from `origin/main` if it does not exist
   (**never create a branch from an older commit**).
3. Check where it stands: `git rev-list --count HEAD..origin/main` (behind),
   `git rev-list --count origin/main..HEAD` (ahead), `git status --porcelain` (dirty).
   - Only behind: `git merge --ff-only origin/main`.
   - Only ahead: earlier work on this branch. Tell the user, keep it, continue.
   - Ahead and behind: ask the user; to keep the work, `git merge origin/main` and resolve.
   - Dirty at `origin/main` HEAD in a resumed session: work in progress, carry on. Otherwise stop
     and ask.
   - Never `git reset --hard` over commits or changes without the user's OK.
4. `npm ci`, then `npm run typecheck`, `npm run lint` and `npm test`. Fix anything broken before
   adding new work.
