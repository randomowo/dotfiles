# Global preferences

- Keep code self-explanatory. Add a short comment only when a newcomer would otherwise miss a local constraint or rationale.
- Put standalone specs, plans, and design notes in a temporary directory outside the repository and share the path in chat.
- Avoid compatibility shims for unreleased code. Handle data format transitions in migrations when needed.
- Prefer dedicated file tools when available. Use `rg` for text and file discovery, and apply patches for targeted edits.

## Subagents

- Delegate independent work when delegation is authorized and the split saves time. Give each agent a self-contained assignment with its scope and expected output.
- Run independent assignments in parallel. Keep dependent steps in order and verify the combined result.

## Version control

- Use jj when the repository has a `.jj` directory. Use Git otherwise. Read-only Git commands are fine in colocated jj repositories.
- Leave edits for the user to review unless they request commits. When asked to commit, keep changes small and atomic and aim for subjects under 80 characters.
- For nontrivial changes where the user requests commits, agree on the main checkout or a separate worktree or jj workspace before changing history. Get explicit approval before landing isolated work.
- Ask before fetching or making other remote updates. Leave pushes to the user.
- For Git, land with a local fast-forward merge. If the base has advanced, rebase the worktree branch first. Clean up the worktree after landing.
- For jj, use jj for history changes and leave a fresh working-copy change after a requested commit. Use the `vcs-workflows` skill for isolation, landing, cleanup, and conflict resolution.
