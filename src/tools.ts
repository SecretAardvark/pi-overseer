import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { appendFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { defaultConfig, loadConfig } from './config';
import { canonicalWorkspacePath, DispatchError, dispatchWorker } from './dispatch';
import { readHandoff } from './handoff';
import { loadAgents, saveAgents, updateAgents, updateTasks, withStateLock, type OverseerAgentRecord, type OverseerTaskRecord } from './state';
import { createNodeCommandRunner, createWorkspace, type CommandRunner } from './workspace';
import type { OverseerRole, WorkerComplexity } from './types';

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
const complexitySchema = Type.Union([Type.Literal('low'), Type.Literal('medium'), Type.Literal('high')]);
const harnessSchema = Type.Union([Type.Literal('pi'), Type.Literal('codex'), Type.Literal('claude'), Type.Literal('hermes')]);
const effortSchema = Type.Union([
  Type.Literal('off'), Type.Literal('minimal'), Type.Literal('low'), Type.Literal('medium'),
  Type.Literal('high'), Type.Literal('xhigh'), Type.Literal('max'),
]);
const workspaceModeSchema = Type.Union([Type.Literal('auto'), Type.Literal('shared'), Type.Literal('isolated')]);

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
      complexity: complexitySchema,
      taskId: Type.Optional(Type.String()),
      workspacePath: Type.Optional(Type.String()),
      jjWorkspacePath: Type.Optional(Type.String()),
      herdrWorkspaceLabel: Type.Optional(Type.String()),
      herdrWorkspaceId: Type.Optional(Type.String()),
      workspaceMode: Type.Optional(workspaceModeSchema),
      mayEdit: Type.Optional(Type.Boolean()),
      baseRev: Type.Optional(Type.String()),
      independent: Type.Optional(Type.Boolean()),
      profile: Type.Optional(Type.String()),
      harness: Type.Optional(harnessSchema),
      model: Type.Optional(Type.String()),
      effort: Type.Optional(effortSchema),
      prompt: Type.String(),
      label: Type.String(),
    }),
    prepareArguments(args) {
      if (!args || typeof args !== 'object') return args;
      const input = args as Record<string, unknown>;
      return input.complexity === undefined ? { ...input, complexity: 'medium' } : input;
    },
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const role = await getEffectiveRole(ctx.cwd, getRole);
      const denial = requireOverseer(role, 'spawn agents');
      if (denial) return denial;
      if (params.role === 'overseer') throw new Error('role overseer cannot be dispatched as a worker');

      const config = await loadConfig(ctx.cwd);
      const targetPath = await canonicalWorkspacePath(params.jjWorkspacePath ?? params.workspacePath ?? ctx.cwd, ctx.cwd);
      const mayEdit = params.mayEdit ?? params.role === 'implementer';
      const now = new Date().toISOString();
      const provisionalId = `provisional-${params.role}-${stableId(params.taskId ?? params.label)}`;
      const lockKey = ctx.cwd;
      const existingAgents = await withStateLock(lockKey, async () => {
        const agents = await loadAgents(ctx.cwd);
        const previous = agents.find((agent) => agent.agentId === provisionalId);
        const reservation: OverseerAgentRecord = {
          agentId: provisionalId,
          role: params.role,
          taskId: params.taskId,
          workspacePath: targetPath,
          jjWorkspacePath: targetPath,
          mayEdit,
          complexity: params.complexity as WorkerComplexity,
          status: 'starting',
          createdAt: previous?.createdAt ?? now,
          updatedAt: now,
        };
        await saveAgents(ctx.cwd, [...agents.filter((agent) => agent.agentId !== provisionalId), reservation]);
        return agents;
      });

      const patchReservation = (patch: Partial<OverseerAgentRecord>) => withStateLock(lockKey, async () => {
        const agents = await loadAgents(ctx.cwd);
        const reservation = agents.find((agent) => agent.agentId === provisionalId);
        if (!reservation) return;
        await saveAgents(ctx.cwd, [
          ...agents.filter((agent) => agent.agentId !== provisionalId),
          { ...reservation, ...patch, agentId: provisionalId, updatedAt: new Date().toISOString() },
        ]);
      });

      try {
        const result = await dispatchWorker({
          role: params.role,
          complexity: params.complexity as WorkerComplexity,
          taskId: params.taskId,
          targetPath,
          workspaceMode: params.workspaceMode ?? config.workerSelection.workspace.defaultMode,
          mayEdit,
          independent: params.independent ?? false,
          baseRev: params.baseRev ?? config.workerSelection.workspace.baseRev,
          herdrWorkspaceLabel: params.herdrWorkspaceLabel,
          herdrWorkspaceId: params.herdrWorkspaceId,
          label: params.label,
          prompt: params.prompt,
          profile: params.profile,
          harness: params.harness,
          model: params.model,
          effort: params.effort,
        }, {
          projectRoot: ctx.cwd,
          config,
          runner,
          env: options.env,
          agents: existingAgents,
          lifecycle: {
            async onWorkspacePrepared(workspace) {
              await patchReservation({
                workspacePath: workspace.path,
                jjWorkspacePath: workspace.path,
                workspaceMode: workspace.isolated ? 'isolated' : 'shared',
                workspaceReason: workspace.reason,
                workspaceChangeId: workspace.changeId,
                workspaceBaseRev: workspace.baseRev,
              });
            },
            async onAgentSpawned(spawned, selection, rejections) {
              await patchReservation({
                herdrWorkspaceId: spawned.workspaceId,
                herdrPaneId: spawned.paneId,
                profile: selection.profile,
                harness: selection.harness,
                provider: selection.provider,
                model: selection.model,
                effort: selection.effort,
                selectionReason: selection.reason,
                candidateRejections: rejections,
                status: 'running',
              });
            },
          },
        });
        const metadata = {
          mayEdit,
          complexity: params.complexity as WorkerComplexity,
          profile: result.selection.profile,
          harness: result.selection.harness,
          provider: result.selection.provider,
          model: result.selection.model,
          effort: result.selection.effort,
          selectionReason: result.selectionReason,
          candidateRejections: result.rejections,
          workspaceMode: result.workspace.isolated ? 'isolated' as const : 'shared' as const,
          workspaceReason: result.workspace.reason,
          workspaceChangeId: result.workspace.changeId,
          workspaceBaseRev: result.workspace.baseRev,
        };
        await withStateLock(lockKey, async () => {
          const agents = await loadAgents(ctx.cwd);
          const reservation = agents.find((agent) => agent.agentId === provisionalId);
          const finalAgent: OverseerAgentRecord = {
            ...reservation!,
            agentId: result.spawned.agentId,
            role: params.role,
            taskId: params.taskId,
            workspacePath: result.workspace.path,
            jjWorkspacePath: result.workspace.path,
            herdrWorkspaceId: result.spawned.workspaceId,
            herdrPaneId: result.spawned.paneId,
            ...metadata,
            status: 'running',
            createdAt: reservation?.createdAt ?? now,
            updatedAt: new Date().toISOString(),
          };
          await saveAgents(ctx.cwd, [
            ...agents.filter((agent) => agent.agentId !== provisionalId && agent.agentId !== result.spawned.agentId),
            finalAgent,
          ]);
        });
        if (params.taskId) {
          await upsertTask(ctx.cwd, {
            taskId: params.taskId,
            agentIds: [result.spawned.agentId],
            integrationStatus: 'assigned',
            herdrWorkspaceId: result.spawned.workspaceId,
            herdrWorkspaceLabel: params.herdrWorkspaceLabel,
            updatedAt: now,
          });
        }
        return textResult(`spawned agent ${result.spawned.agentId}`, { ...result.spawned, ...metadata });
      } catch (error) {
        await patchReservation({
          ...(error instanceof DispatchError ? {
            workspacePath: error.workspace.path,
            jjWorkspacePath: error.workspace.path,
            candidateRejections: error.rejections,
            workspaceMode: error.workspace.isolated ? 'isolated' : 'shared',
            workspaceReason: error.workspace.reason,
            workspaceChangeId: error.workspace.changeId,
            workspaceBaseRev: error.workspace.baseRev,
          } : {}),
          launchError: error instanceof Error ? error.message : String(error),
          status: 'failed',
        });
        throw error;
      }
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

function stableId(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]/g, '-');
}

async function upsertAgent(projectRoot: string, agent: OverseerAgentRecord): Promise<void> {
  await updateAgents(projectRoot, (agents) => [
    ...agents.filter((existing) => existing.agentId !== agent.agentId),
    agent,
  ]);
}

async function upsertTask(projectRoot: string, task: OverseerTaskRecord): Promise<void> {
  await updateTasks(projectRoot, (tasks) => {
    const existing = tasks.find((candidate) => candidate.taskId === task.taskId);
    if (existing) {
      existing.agentIds = Array.from(new Set([...existing.agentIds, ...task.agentIds]));
      existing.integrationStatus = task.integrationStatus;
      existing.updatedAt = task.updatedAt;
    } else {
      tasks.push(task);
    }
    return tasks;
  });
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
  if (changed) {
    await updateAgents(projectRoot, (current) => current.map((agent) => {
      const paneId = agent.herdrPaneId ?? agent.agentId;
      const status = mapHerdrStatus(panesById.get(paneId), agent.status);
      return status === agent.status ? agent : { ...agent, status, updatedAt: now };
    }));
  }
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

