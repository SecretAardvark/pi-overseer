import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { appendFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { defaultConfig, loadConfig } from './config';
import { readHandoff } from './handoff';
import { spawnAgent } from './herdr';
import { loadAgents, loadTasks, saveAgents, saveTasks, type OverseerAgentRecord, type OverseerTaskRecord } from './state';
import { createNodeCommandRunner, createWorkspace, type CommandRunner } from './workspace';
import type { OverseerRole } from './types';

export interface ToolRegistrationOptions {
  runner?: CommandRunner;
  getRole?: () => OverseerRole;
  env?: Pick<NodeJS.ProcessEnv, 'HERDR_ENV'>;
}

const roleSchema = Type.Union([
  Type.Literal('overseer'),
  Type.Literal('implementer'),
  Type.Literal('tester'),
  Type.Literal('reviewer'),
  Type.Literal('researcher'),
]);

export function registerOverseerTools(pi: ExtensionAPI, options: ToolRegistrationOptions = {}): void {
  const runner = options.runner ?? createNodeCommandRunner();
  const getRole = options.getRole ?? getCurrentRole;

  pi.registerTool({
    name: 'overseer_create_workspace',
    label: 'Overseer Create Workspace',
    description: 'Create a JJ workspace for a worker and record it in overseer state',
    parameters: Type.Object({
      taskId: Type.String(),
      role: roleSchema,
      baseRev: Type.String(),
      name: Type.Optional(Type.String()),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const role = await getEffectiveRole(ctx.cwd, getRole);
      const denial = requireOverseer(role, 'create workspaces');
      if (denial) return denial;

      const config = await loadConfig(ctx.cwd);
      const created = await createWorkspace(params, { projectRoot: ctx.cwd, config, runner });
      const now = new Date().toISOString();
      const agentId = `${params.role}-${params.taskId}`;
      await upsertAgent(ctx.cwd, {
        agentId,
        role: params.role,
        taskId: params.taskId,
        workspacePath: created.path,
        jjWorkspacePath: created.path,
        status: 'starting',
        createdAt: now,
        updatedAt: now,
      });
      await upsertTask(ctx.cwd, {
        taskId: params.taskId,
        agentIds: [agentId],
        integrationStatus: 'assigned',
        updatedAt: now,
      });
      return textResult(`created workspace ${created.path}`, { ...created, agentId });
    },
  });

  pi.registerTool({
    name: 'overseer_spawn_agent',
    label: 'Overseer Spawn Agent',
    description: 'Spawn a role-based Herdr/pi agent',
    parameters: Type.Object({
      role: roleSchema,
      taskId: Type.Optional(Type.String()),
      workspacePath: Type.Optional(Type.String()),
      jjWorkspacePath: Type.Optional(Type.String()),
      herdrWorkspaceLabel: Type.Optional(Type.String()),
      herdrWorkspaceId: Type.Optional(Type.String()),
      prompt: Type.String(),
      label: Type.String(),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const role = await getEffectiveRole(ctx.cwd, getRole);
      const denial = requireOverseer(role, 'spawn agents');
      if (denial) return denial;

      const config = await loadConfig(ctx.cwd);
      const spawned = await spawnAgent(params, { config, runner, env: options.env });
      const now = new Date().toISOString();
      const jjWorkspacePath = params.jjWorkspacePath ?? params.workspacePath ?? '';
      if (params.taskId) {
        await upsertAgent(ctx.cwd, {
          agentId: spawned.agentId,
          role: params.role,
          taskId: params.taskId,
          workspacePath: jjWorkspacePath,
          jjWorkspacePath,
          herdrWorkspaceId: spawned.workspaceId,
          herdrPaneId: spawned.paneId,
          status: 'running',
          createdAt: now,
          updatedAt: now,
        });
        await upsertTask(ctx.cwd, {
          taskId: params.taskId,
          agentIds: [spawned.agentId],
          integrationStatus: 'assigned',
          herdrWorkspaceId: spawned.workspaceId,
          herdrWorkspaceLabel: params.herdrWorkspaceLabel,
          updatedAt: now,
        });
      }
      return textResult(`spawned agent ${spawned.agentId}`, spawned);
    },
  });

  pi.registerTool({
    name: 'overseer_agent_status',
    label: 'Overseer Agent Status',
    description: 'List recorded overseer agents',
    parameters: Type.Object({}),
    async execute(_toolCallId, _params, _signal, _onUpdate, ctx) {
      const agents = await refreshAgentStatuses(ctx.cwd, await loadAgents(ctx.cwd), runner);
      return textResult(JSON.stringify(agents, null, 2), { agents });
    },
  });

  pi.registerTool({
    name: 'overseer_read_handoff',
    label: 'Overseer Read Handoff',
    description: 'Read a structured worker handoff for a task and agent',
    parameters: Type.Object({ taskId: Type.String(), agentId: Type.String() }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const handoff = await readHandoff(ctx.cwd, params.taskId, params.agentId);
      return textResult(JSON.stringify(handoff, null, 2), { handoff });
    },
  });

  pi.registerTool({
    name: 'overseer_record_test_run',
    label: 'Overseer Record Test Run',
    description: 'Record a tester result in .pi/overseer/test-runs.jsonl',
    parameters: Type.Object({
      taskId: Type.String(),
      command: Type.String(),
      status: Type.Union([Type.Literal('passed'), Type.Literal('failed'), Type.Literal('not_run')]),
      evidence: Type.String(),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const role = await getEffectiveRole(ctx.cwd, getRole);
      if (role !== 'overseer' && role !== 'tester') return deny(`role ${role} cannot record test runs`);

      const filePath = join(ctx.cwd, '.pi', 'overseer', 'test-runs.jsonl');
      await mkdir(dirname(filePath), { recursive: true });
      await appendFile(filePath, `${JSON.stringify({ ...params, role, timestamp: new Date().toISOString() })}\n`);
      return textResult('recorded test run', { recorded: true });
    },
  });
}

export async function getEffectiveRole(projectRoot: string, getRole: () => OverseerRole = getCurrentRole): Promise<OverseerRole> {
  const configured = await loadConfig(projectRoot).catch(() => defaultConfig);
  return getRole() ?? configured.defaultRole;
}

export function getCurrentRole(): OverseerRole {
  const role = process.env.PI_OVERSEER_ROLE;
  if (role === 'overseer' || role === 'implementer' || role === 'tester' || role === 'reviewer' || role === 'researcher') return role;
  return defaultConfig.defaultRole;
}

async function upsertAgent(projectRoot: string, agent: OverseerAgentRecord): Promise<void> {
  const agents = (await loadAgents(projectRoot)).filter((existing) => existing.agentId !== agent.agentId);
  agents.push(agent);
  await saveAgents(projectRoot, agents);
}

async function upsertTask(projectRoot: string, task: OverseerTaskRecord): Promise<void> {
  const tasks = await loadTasks(projectRoot);
  const existing = tasks.find((candidate) => candidate.taskId === task.taskId);
  if (existing) {
    existing.agentIds = Array.from(new Set([...existing.agentIds, ...task.agentIds]));
    existing.integrationStatus = task.integrationStatus;
    existing.updatedAt = task.updatedAt;
  } else {
    tasks.push(task);
  }
  await saveTasks(projectRoot, tasks);
}

function requireOverseer(role: OverseerRole, action: string) {
  return role === 'overseer' ? undefined : deny(`role ${role} denied: only overseer can ${action}`);
}

function deny(reason: string) {
  return textResult(`denied: ${reason}`, { allow: false, reason });
}

async function refreshAgentStatuses(projectRoot: string, agents: OverseerAgentRecord[], runner: CommandRunner): Promise<OverseerAgentRecord[]> {
  if (agents.length === 0) return agents;
  let panesById: Map<string, string>;
  try {
    const result = await runner.run('herdr', ['pane', 'list']);
    panesById = parsePaneStatuses(result.stdout);
  } catch {
    return agents;
  }

  let changed = false;
  const now = new Date().toISOString();
  const refreshed = agents.map((agent) => {
    const paneId = agent.herdrPaneId ?? agent.agentId;
    const herdrStatus = panesById.get(paneId);
    const status = mapHerdrStatus(herdrStatus, agent.status);
    if (status === agent.status) return agent;
    changed = true;
    return { ...agent, status, updatedAt: now };
  });
  if (changed) await saveAgents(projectRoot, refreshed);
  return refreshed;
}

function parsePaneStatuses(output: string): Map<string, string> {
  try {
    const parsed = JSON.parse(output) as {
      result?: { panes?: Array<{ pane_id?: string; paneId?: string; agent_status?: string; agentStatus?: string }> };
      panes?: Array<{ pane_id?: string; paneId?: string; agent_status?: string; agentStatus?: string }>;
    };
    const panes = parsed.result?.panes ?? parsed.panes ?? [];
    return new Map(panes.flatMap((pane) => {
      const id = pane.pane_id ?? pane.paneId;
      const status = pane.agent_status ?? pane.agentStatus;
      return id && status ? [[id, status] as const] : [];
    }));
  } catch {
    return new Map();
  }
}

function mapHerdrStatus(herdrStatus: string | undefined, fallback: OverseerAgentRecord['status']): OverseerAgentRecord['status'] {
  if (herdrStatus === 'idle' || herdrStatus === 'done') return 'done';
  if (herdrStatus === 'working') return 'running';
  if (herdrStatus === 'blocked') return 'blocked';
  return fallback;
}

function textResult(text: string, details: Record<string, unknown>) {
  return { content: [{ type: 'text' as const, text }], details };
}

