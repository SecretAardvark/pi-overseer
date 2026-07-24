import { buildHarnessCommand } from './harness-adapters';
import { buildRolePrompt, spawnAgent, type SpawnedHerdrAgent } from './herdr';
import type { OverseerAgentRecord } from './state';
import type { OverseerConfig, WorkerHarness, WorkerWorkspaceMode } from './types';
import { resolveWorkerCandidates, type ResolvedWorkerCandidate, type WorkerSelectionRequest } from './worker-selection';
import { decideWorkspace, nextWorkspaceName } from './workspace-policy';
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
}

export class DispatchError extends Error {
  constructor(message: string, public workspace: DispatchWorkspace, public rejections: CandidateRejection[]) {
    super(message);
    this.name = 'DispatchError';
  }
}

export async function dispatchWorker(request: DispatchWorkerRequest, context: DispatchContext): Promise<DispatchWorkerResult> {
  const candidates = resolveWorkerCandidates(request, context.config.workerSelection);
  const activeMutatingOwner = context.agents.some((agent) =>
    ['starting', 'running', 'blocked'].includes(agent.status)
    && (agent.role === 'implementer' || agent.role === 'tester')
    && (agent.jjWorkspacePath ?? agent.workspacePath) === request.targetPath,
  );
  const status = await workspaceStatus(request.targetPath, context.runner);
  const decision = decideWorkspace({
    role: request.role,
    mode: request.workspaceMode,
    mayEdit: request.mayEdit,
    dirty: isWorkspaceDirty(status),
    activeMutatingOwner,
    independent: request.independent,
  });

  let workspace: DispatchWorkspace = {
    path: request.targetPath,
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
      name,
    }, context);
    workspace = { ...created, isolated: true, reason: decision.reason };
  }

  const rolePrompt = buildRolePrompt({
    role: request.role,
    taskId: request.taskId,
    jjWorkspacePath: workspace.path,
    herdrWorkspaceLabel: request.herdrWorkspaceLabel,
    mayEdit: request.mayEdit,
  });
  const rejections: CandidateRejection[] = [];

  for (const candidate of candidates) {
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

    try {
      const command = buildHarnessCommand(candidate, {
        role: request.role,
        taskId: request.taskId,
        cwd: workspace.path,
        prompt: request.prompt,
        rolePrompt,
        mayEdit: request.mayEdit,
      }, context.config.workerSelection);
      const spawned = await spawnAgent({
        taskId: request.taskId,
        jjWorkspacePath: workspace.path,
        herdrWorkspaceLabel: request.herdrWorkspaceLabel,
        herdrWorkspaceId: request.herdrWorkspaceId,
        label: request.label,
        command,
      }, { config: context.config, runner: context.runner, env: context.env });
      return { spawned, selection: candidate, selectionReason: candidate.reason, rejections, workspace };
    } catch (error) {
      rejections.push({
        profile: candidate.profile,
        harness: candidate.harness,
        reason: errorMessage(error),
      });
    }
  }

  throw new DispatchError('Unable to launch any worker candidate', workspace, rejections);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
