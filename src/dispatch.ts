import { buildHarnessCommand } from './harness-adapters';
import { buildRolePrompt, spawnAgent, type SpawnedHerdrAgent } from './herdr';
import type { OverseerAgentRecord } from './state';
import { realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { OverseerConfig, WorkerHarness, WorkerWorkspaceMode } from './types';
import { resolveWorkerCandidates, type ResolvedWorkerCandidate, type WorkerSelectionRequest } from './worker-selection';
import { decideWorkspace, nextWorkspaceName, validateWorkspaceRequest } from './workspace-policy';
import {
  createWorkspace,
  isWorkspaceDirty,
  listWorkspaces,
  workspaceStatus,
  type CommandRunner,
} from './workspace';

export interface DispatchWorkerRequest extends WorkerSelectionRequest {
  taskId?: string;
  targetPath: string;
  workspaceMode: WorkerWorkspaceMode;
  mayEdit: boolean;
  independent: boolean;
  baseRev: string;
  herdrWorkspaceLabel?: string;
  herdrWorkspaceId?: string;
  label: string;
  prompt: string;
}

export interface CandidateRejection { profile: string; harness: WorkerHarness; reason: string }
export interface DispatchWorkspace {
  path: string;
  isolated: boolean;
  reason: string;
  changeId?: string;
  baseRev?: string;
}
export interface DispatchWorkerResult {
  spawned: SpawnedHerdrAgent;
  selection: ResolvedWorkerCandidate;
  selectionReason: string;
  rejections: CandidateRejection[];
  workspace: DispatchWorkspace;
}

export interface DispatchContext {
  projectRoot: string;
  config: OverseerConfig;
  runner: CommandRunner;
  env?: Pick<NodeJS.ProcessEnv, 'HERDR_ENV'>;
  agents: OverseerAgentRecord[];
  lifecycle?: {
    onWorkspacePrepared?(workspace: DispatchWorkspace): void | Promise<void>;
    onAgentSpawned?(
      spawned: SpawnedHerdrAgent,
      selection: ResolvedWorkerCandidate,
      rejections: CandidateRejection[],
      workspace: DispatchWorkspace,
    ): void | Promise<void>;
  };
}

export class DispatchError extends Error {
  constructor(message: string, public workspace: DispatchWorkspace, public rejections: CandidateRejection[]) {
    super(message);
    this.name = 'DispatchError';
  }
}

export async function dispatchWorker(request: DispatchWorkerRequest, context: DispatchContext): Promise<DispatchWorkerResult> {
  const candidates = resolveWorkerCandidates(request, context.config.workerSelection);
  validateWorkspaceRequest(request);
  const targetPath = await canonicalWorkspacePath(request.targetPath, context.projectRoot);
  const rejections: CandidateRejection[] = [];
  const validCandidates = candidates.filter((candidate) => {
    try {
      buildHarnessCommand(candidate, {
        role: request.role,
        taskId: request.taskId,
        cwd: targetPath,
        prompt: request.prompt,
        rolePrompt: '',
        mayEdit: request.mayEdit,
      }, context.config.workerSelection);
      return true;
    } catch (error) {
      if (candidate.exact) throw error;
      rejections.push({ profile: candidate.profile, harness: candidate.harness, reason: errorMessage(error) });
      return false;
    }
  });
  if (validCandidates.length === 0) {
    throw new DispatchError('Unable to launch any worker candidate', {
      path: targetPath,
      isolated: false,
      reason: 'all candidates failed preflight',
    }, rejections);
  }

  const agentPaths = await Promise.all(context.agents.map((agent) =>
    canonicalWorkspacePath(agent.jjWorkspacePath ?? agent.workspacePath, context.projectRoot),
  ));
  const activeMutatingOwner = context.agents.some((agent, index) =>
    ['starting', 'running', 'blocked'].includes(agent.status)
    && (agent.mayEdit === true || (agent.mayEdit === undefined && agent.role === 'implementer'))
    && agentPaths[index] === targetPath,
  );
  const status = await workspaceStatus(targetPath, context.runner);
  const decision = decideWorkspace({
    role: request.role,
    mode: request.workspaceMode,
    mayEdit: request.mayEdit,
    dirty: isWorkspaceDirty(status),
    activeMutatingOwner,
    independent: request.independent,
  });

  let workspace: DispatchWorkspace = {
    path: targetPath,
    isolated: false,
    reason: decision.reason,
  };
  if (decision.isolated) {
    const existing = await listWorkspaces(context);
    const name = nextWorkspaceName(request.taskId ?? request.label, request.role, existing.map((item) => item.name));
    const created = await createWorkspace({
      taskId: request.taskId ?? request.label,
      role: request.role,
      baseRev: request.baseRev,
      baseCwd: targetPath,
      name,
    }, context, async (added) => {
      workspace = { ...added, isolated: true, reason: decision.reason };
      await context.lifecycle?.onWorkspacePrepared?.(workspace);
    });
    workspace = { ...created, isolated: true, reason: decision.reason };
  } else {
    await context.lifecycle?.onWorkspacePrepared?.(workspace);
  }

  const rolePrompt = buildRolePrompt({
    role: request.role,
    taskId: request.taskId,
    jjWorkspacePath: workspace.path,
    herdrWorkspaceLabel: request.herdrWorkspaceLabel,
    mayEdit: request.mayEdit,
  });
  for (const candidate of validCandidates) {
    const executable = context.config.workerSelection.executables[candidate.harness];
    try {
      await context.runner.run('which', [executable]);
    } catch (error) {
      rejections.push({
        profile: candidate.profile,
        harness: candidate.harness,
        reason: `${executable} is not available: ${errorMessage(error)}`,
      });
      continue;
    }

    let spawned: SpawnedHerdrAgent;
    try {
      const command = buildHarnessCommand(candidate, {
        role: request.role,
        taskId: request.taskId,
        cwd: workspace.path,
        prompt: request.prompt,
        rolePrompt,
        mayEdit: request.mayEdit,
      }, context.config.workerSelection);
      spawned = await spawnAgent({
        taskId: request.taskId,
        jjWorkspacePath: workspace.path,
        herdrWorkspaceLabel: request.herdrWorkspaceLabel,
        herdrWorkspaceId: request.herdrWorkspaceId,
        label: request.label,
        command,
      }, { config: context.config, runner: context.runner, env: context.env });
    } catch (error) {
      rejections.push({
        profile: candidate.profile,
        harness: candidate.harness,
        reason: errorMessage(error),
      });
      continue;
    }
    await context.lifecycle?.onAgentSpawned?.(spawned, candidate, [...rejections], workspace);
    return { spawned, selection: candidate, selectionReason: candidate.reason, rejections, workspace };
  }

  throw new DispatchError('Unable to launch any worker candidate', workspace, rejections);
}

export async function canonicalWorkspacePath(path: string, projectRoot: string): Promise<string> {
  const absolute = resolve(projectRoot, path);
  try {
    return await realpath(absolute);
  } catch {
    return absolute;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
