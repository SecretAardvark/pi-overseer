import type { OverseerConfig, OverseerRole } from './types';
import type { CommandRunner } from './workspace';

export interface SpawnAgentArgs {
  /** @deprecated prepared commands carry harness-specific role settings */
  role?: OverseerRole;
  taskId?: string;
  /** @deprecated use jjWorkspacePath */
  workspacePath?: string;
  jjWorkspacePath?: string;
  herdrWorkspaceLabel?: string;
  herdrWorkspaceId?: string;
  placement?: 'current-workspace' | 'new-workspace';
  label: string;
  command: { executable: string; args: string[] };
}

export interface SpawnedHerdrAgent {
  agentId: string;
  workspaceId?: string;
  paneId?: string;
  status?: string;
}

export interface HerdrContext {
  config: OverseerConfig;
  runner: CommandRunner;
  env?: Pick<NodeJS.ProcessEnv, 'HERDR_ENV'>;
}

interface ResolvedHerdrWorkspace {
  workspaceId: string;
  created: boolean;
}

export async function spawnAgent(args: SpawnAgentArgs, ctx: HerdrContext): Promise<SpawnedHerdrAgent> {
  const jjWorkspacePath = args.jjWorkspacePath ?? args.workspacePath;
  if (!jjWorkspacePath) throw new Error('jjWorkspacePath is required');

  const herdrWorkspace = args.herdrWorkspaceId
    ? { workspaceId: args.herdrWorkspaceId, created: false }
    : await resolveHerdrWorkspace(args, ctx, jjWorkspacePath);
  try {
    const result = await ctx.runner.run(ctx.config.herdr.command, [
      'agent',
      'start',
      args.label,
      '--workspace',
      herdrWorkspace.workspaceId,
      '--cwd',
      jjWorkspacePath,
      '--split',
      'right',
      '--',
      args.command.executable,
      ...args.command.args,
    ]);

    return { workspaceId: herdrWorkspace.workspaceId, ...parseHerdrOutput(result.stdout) };
  } catch (error) {
    if (herdrWorkspace.created) {
      await ctx.runner.run(ctx.config.herdr.command, ['workspace', 'close', herdrWorkspace.workspaceId]);
    }
    throw error;
  }
}

export function buildRolePrompt(args: {
  role: OverseerRole;
  taskId?: string;
  /** @deprecated use jjWorkspacePath */
  workspacePath?: string;
  jjWorkspacePath?: string;
  herdrWorkspaceLabel?: string;
  mayEdit: boolean;
}): string {
  const jjWorkspacePath = args.jjWorkspacePath ?? args.workspacePath ?? 'unassigned';
  const responsibility = roleResponsibility(args.role);
  return [
    'You are a pi-overseer worker agent.',
    `Role: ${args.role}`,
    `Task ID: ${args.taskId ?? 'unassigned'}`,
    `Herdr task group: ${args.herdrWorkspaceLabel ?? args.taskId ?? 'unassigned'}`,
    `Assigned JJ workspace path: ${jjWorkspacePath}`,
    `Edits allowed: ${args.mayEdit ? 'yes' : 'no'}`,
    '',
    'Responsibilities:',
    `- ${responsibility}`,
    '- Treat Herdr as the shared task dashboard with other role panes.',
    '- Treat the assigned JJ workspace as the filesystem/source-control isolation boundary.',
    '- Work only inside the assigned JJ workspace unless explicitly instructed by the overseer.',
    '- Use the Herdr and JJ skills available in your harness.',
    '- Do not assume pi-overseer extension tools are available.',
    '',
    'Denied actions:',
    '- Do not push, publish, merge PRs, delete remote resources, approve tasks, close tasks, move shared bookmarks, or delete workspaces.',
    '- Do not modify files outside the assigned JJ workspace path.',
    '',
    'Required handoff format:',
    '- When done, provide taskId, role, workspacePath (the assigned JJ workspace path), status, summary, changedFiles, tests with evidence, risks, and integrationNotes.',
  ].join('\n');
}

async function resolveHerdrWorkspace(args: SpawnAgentArgs, ctx: HerdrContext, cwd: string): Promise<ResolvedHerdrWorkspace> {
  if (args.placement === 'new-workspace') return focusOrCreateHerdrWorkspace(args, ctx, cwd);

  if ((ctx.env ?? process.env).HERDR_ENV === '1') {
    const currentWorkspaceId = await getCurrentHerdrWorkspaceId(ctx);
    if (currentWorkspaceId) return { workspaceId: currentWorkspaceId, created: false };
  }

  return focusOrCreateHerdrWorkspace(args, ctx, cwd);
}

async function getCurrentHerdrWorkspaceId(ctx: HerdrContext): Promise<string | undefined> {
  const panes = await ctx.runner.run(ctx.config.herdr.command, ['pane', 'list']);
  return parseFocusedPaneWorkspaceId(panes.stdout);
}

async function focusOrCreateHerdrWorkspace(args: SpawnAgentArgs, ctx: HerdrContext, cwd: string): Promise<ResolvedHerdrWorkspace> {
  const label = args.herdrWorkspaceLabel ?? args.taskId ?? args.label;
  const listed = await ctx.runner.run(ctx.config.herdr.command, ['workspace', 'list']);
  const existingId = findWorkspaceIdByLabel(listed.stdout, label);
  if (existingId) {
    await ctx.runner.run(ctx.config.herdr.command, ['workspace', 'focus', existingId]);
    return { workspaceId: existingId, created: false };
  }

  const created = await ctx.runner.run(ctx.config.herdr.command, ['workspace', 'create', '--cwd', cwd, '--label', label, '--focus']);
  return { workspaceId: parseHerdrWorkspaceId(created.stdout) ?? label, created: true };
}

function parseFocusedPaneWorkspaceId(output: string): string | undefined {
  try {
    const parsed = JSON.parse(output) as {
      result?: { panes?: Array<{ focused?: boolean; workspace_id?: string; workspaceId?: string }> };
      panes?: Array<{ focused?: boolean; workspace_id?: string; workspaceId?: string }>;
    };
    const panes = parsed.result?.panes ?? parsed.panes ?? [];
    const focused = panes.find((pane) => pane.focused);
    return focused?.workspace_id ?? focused?.workspaceId;
  } catch {
    return undefined;
  }
}

function findWorkspaceIdByLabel(output: string, label: string): string | undefined {
  try {
    const parsed = JSON.parse(output) as {
      result?: { workspaces?: Array<{ workspace_id?: string; workspaceId?: string; id?: string; label?: string }> };
      workspaces?: Array<{ workspace_id?: string; workspaceId?: string; id?: string; label?: string }>;
    };
    const workspaces = parsed.result?.workspaces ?? parsed.workspaces ?? [];
    const match = workspaces.find((workspace) => workspace.label === label);
    return match?.workspace_id ?? match?.workspaceId ?? match?.id;
  } catch {
    return undefined;
  }
}

function parseHerdrWorkspaceId(output: string): string | undefined {
  try {
    const parsed = JSON.parse(output) as {
      workspaceId?: string;
      workspace_id?: string;
      result?: {
        workspaceId?: string;
        workspace_id?: string;
        workspace?: { workspace_id?: string; workspaceId?: string; id?: string };
      };
      workspace?: { workspace_id?: string; workspaceId?: string; id?: string };
    };
    return (
      parsed.workspaceId ??
      parsed.workspace_id ??
      parsed.workspace?.workspace_id ??
      parsed.workspace?.workspaceId ??
      parsed.workspace?.id ??
      parsed.result?.workspaceId ??
      parsed.result?.workspace_id ??
      parsed.result?.workspace?.workspace_id ??
      parsed.result?.workspace?.workspaceId ??
      parsed.result?.workspace?.id
    );
  } catch {
    return output.match(/workspace\s+([a-zA-Z0-9-]+)/)?.[1];
  }
}

function roleResponsibility(role: OverseerRole): string {
  switch (role) {
    case 'implementer':
      return 'Implement assigned changes, edit code, run local tests, and prepare a structured handoff.';
    case 'tester':
      return 'Run configured checks, watch failures, record test results, and report exact evidence.';
    case 'reviewer':
      return 'inspect diffs against the task/spec and report issues, risks, and acceptance concerns.';
    case 'researcher':
      return 'Research code and context without editing production files.';
    case 'overseer':
      return 'Coordinate worker outputs and integration gates; external side effects still need human approval.';
  }
}

function parseHerdrOutput(output: string): SpawnedHerdrAgent {
  try {
    const parsed = JSON.parse(output) as Partial<SpawnedHerdrAgent> & {
      result?: { agent?: { name?: string; pane_id?: string; paneId?: string; workspace_id?: string; workspaceId?: string; agent_status?: string; status?: string } };
    };
    if (typeof parsed.agentId === 'string') {
      return {
        agentId: parsed.agentId,
        workspaceId: parsed.workspaceId,
        paneId: parsed.paneId,
      };
    }
    const agent = parsed.result?.agent;
    const paneId = agent?.pane_id ?? agent?.paneId;
    if (agent && paneId) {
      return {
        agentId: paneId,
        workspaceId: agent.workspace_id ?? agent.workspaceId,
        paneId,
        status: agent.agent_status ?? agent.status,
      } as SpawnedHerdrAgent;
    }
  } catch {
    // Fall through to best-effort text parsing.
  }

  const agentId = output.match(/agent\s+([a-zA-Z0-9-]+)/)?.[1] ?? output.match(/\b(agent[-_][a-zA-Z0-9-]+)/)?.[1] ?? 'unknown';
  const workspaceId = output.match(/workspace\s+([a-zA-Z0-9-]+)/)?.[1];
  const paneId = output.match(/pane\s+([a-zA-Z0-9-]+)/)?.[1];
  return { agentId, workspaceId, paneId };
}
