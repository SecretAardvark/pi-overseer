import type { OverseerConfig, OverseerRole } from './types';
import type { CommandRunner } from './workspace';

export interface SpawnAgentArgs {
  role: OverseerRole;
  taskId?: string;
  workspacePath: string;
  prompt: string;
  label: string;
}

export interface SpawnedHerdrAgent {
  agentId: string;
  workspaceId?: string;
  paneId?: string;
}

export interface HerdrContext {
  config: OverseerConfig;
  runner: CommandRunner;
}

export async function spawnAgent(args: SpawnAgentArgs, ctx: HerdrContext): Promise<SpawnedHerdrAgent> {
  const rolePrompt = buildRolePrompt({ role: args.role, taskId: args.taskId, workspacePath: args.workspacePath });
  const result = await ctx.runner.run(ctx.config.herdr.command, [
    'agent',
    'start',
    args.label,
    '--cwd',
    args.workspacePath,
    '--split',
    'right',
    '--',
    'pi',
    '--append-system-prompt',
    rolePrompt,
    args.prompt,
  ]);

  return parseHerdrOutput(result.stdout);
}

export function buildRolePrompt(args: { role: OverseerRole; taskId?: string; workspacePath: string }): string {
  const responsibility = roleResponsibility(args.role);
  return [
    'You are a pi-overseer worker agent.',
    `Role: ${args.role}`,
    `Task ID: ${args.taskId ?? 'unassigned'}`,
    `Allowed workspace path: ${args.workspacePath}`,
    '',
    'Responsibilities:',
    `- ${responsibility}`,
    '- Work only inside the assigned workspace unless explicitly instructed by the overseer.',
    '',
    'Denied actions:',
    '- Do not push, publish, merge PRs, delete remote resources, approve tasks, close tasks, move shared bookmarks, or delete workspaces.',
    '- Do not modify files outside the allowed workspace path.',
    '',
    'Required handoff format:',
    '- When done, provide taskId, role, workspacePath, status, summary, changedFiles, tests with evidence, risks, and integrationNotes.',
  ].join('\n');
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
    const parsed = JSON.parse(output) as Partial<SpawnedHerdrAgent>;
    if (typeof parsed.agentId === 'string') {
      return {
        agentId: parsed.agentId,
        workspaceId: parsed.workspaceId,
        paneId: parsed.paneId,
      };
    }
  } catch {
    // Fall through to best-effort text parsing.
  }

  const agentId = output.match(/agent\s+([a-zA-Z0-9-]+)/)?.[1] ?? output.match(/\b(agent[-_][a-zA-Z0-9-]+)/)?.[1] ?? 'unknown';
  const workspaceId = output.match(/workspace\s+([a-zA-Z0-9-]+)/)?.[1];
  const paneId = output.match(/pane\s+([a-zA-Z0-9-]+)/)?.[1];
  return { agentId, workspaceId, paneId };
}
