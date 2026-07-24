# Pi Overseer Dogfood Checklist

## Setup

```bash
mkdir -p ~/.pi/agent/extensions/pi-overseer
# From this repo, install or symlink the extension package:
ln -sfn "$PWD" ~/.pi/agent/extensions/pi-overseer
pi /reload
```

Alternative quick test:

```bash
pi -e ./src/index.ts
```

By default, loading the extension is passive: role defaults to `overseer`, but bash policy enforcement is inactive until you run `/overseer` or set `PI_OVERSEER_ENABLED=1`.

Set a role or force policy explicitly when needed:

```bash
PI_OVERSEER_ROLE=overseer pi -e ./src/index.ts
PI_OVERSEER_ROLE=implementer PI_OVERSEER_ENABLED=1 pi -e ./src/index.ts
```

## First Run

- [ ] Start pi as overseer.
- [ ] Run `/overseer` and confirm role/status renders.
- [ ] Spawn an implementer for a trivial `td` task:

  ```text
  /overseer-spawn implementer td-123
  ```

- [ ] Call `overseer_spawn_agent` with:

  ```text
  role: implementer
  complexity: medium
  workspaceMode: auto
  taskId: td-123
  ```

- [ ] Confirm a Herdr pane appears and the result explains the selected harness, model, and effort.
- [ ] Confirm a missing preferred executable records a fallback reason.
- [ ] Confirm clean sequential implementation shares the current JJ workspace.
- [ ] Confirm parallel or dirty-target implementation creates a separate JJ workspace.
- [ ] Confirm editing testers get isolated workspaces, while researchers and reviewers inspect read-only.
- [ ] Confirm `harness`, `model`, `effort`, or `profile` can explicitly override defaults.
- [ ] Confirm non-pi workers rely on harness permissions and neutral prompts, not overseer tools.
- [ ] Confirm worker cannot push:

  ```bash
  jj git push --bookmark test
  ```

- [ ] Confirm overseer cannot push until human approves the exact command:

  ```text
  /overseer-approve-external jj git push --remote origin --bookmark feature/foo
  ```

- [ ] Confirm worker handoff appears under `.pi/overseer/handoffs/`.
- [ ] Run tester and record a test result with `overseer_record_test_run`.
- [ ] Integrate manually only after gates pass.

## Recovery

- By default, `overseer_spawn_agent` launched from inside Herdr opens subagents in the current Herdr workspace as new panes/splits. Use `placement: "new-workspace"` only when you explicitly want a separate Herdr workspace. JJ workspaces remain the filesystem isolation boundary for implementers.
- If Herdr dies, inspect `.pi/overseer/agents.json` to find assigned JJ workspace paths, Herdr pane IDs, and task IDs.
- If a JJ workspace is stale, the overseer should rebase, abandon, or recreate it; workers should not delete shared workspace state.
- If a worker loses context, relaunch it with the task ID, workspace path, and required handoff format.
- If policy blocks a valid command, use an overseer override path with a reason; do not weaken worker defaults silently.
- If an approval token is stale, create a new token for the exact command and current revision.

## Acceptance Smoke Test

```bash
mkdir /tmp/pi-overseer-smoke
cd /tmp/pi-overseer-smoke
jj git init --colocate
printf '{"scripts":{"test":"echo ok"}}' > package.json
PI_OVERSEER_ROLE=overseer pi -e /path/to/pi-overseer/src/index.ts
```

Expected:

- Overseer status appears in footer.
- Worker roles are denied push/approve/close commands.
- Test runs and handoffs are persisted under `.pi/overseer/`.
- External side effects require exact, single-use approval tokens.
