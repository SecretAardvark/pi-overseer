import { loadAgents, type OverseerAgentRecord } from './state';
import type { OverseerRole } from './types';

export interface StatusContext {
  cwd: string;
  ui: {
    setStatus(name: string, value: string): void;
    setWidget(name: string, value: string[]): void;
  };
}

export function buildStatusLine(args: { role: OverseerRole; taskId?: string; workspaceState?: string }): string {
  return `role: ${args.role} | task: ${args.taskId ?? '-'} | workspace: ${args.workspaceState ?? 'unknown'}`;
}

export function buildWorkerWidget(agents: OverseerAgentRecord[]): string[] {
  const lines = ['Agent       Role         Task       Worker                   Workspace       State'];
  for (const agent of agents) {
    const worker = agent.harness
      ? `${agent.harness}/${shortModel(agent.model)}:${agent.effort ?? '-'}`
      : '-';
    lines.push(`${pad(agent.agentId, 11)} ${pad(agent.role, 12)} ${pad(agent.taskId ?? '-', 10)} ${pad(worker, 24)} ${pad(agent.workspacePath, 15)} ${agent.status}`);
  }
  return lines;
}

export async function refreshOverseerStatus(ctx: StatusContext, role: OverseerRole): Promise<void> {
  const agents = await loadAgents(ctx.cwd);
  ctx.ui.setStatus('overseer', buildStatusLine({ role, taskId: agents[0]?.taskId, workspaceState: 'unknown' }));
  if (role === 'overseer') ctx.ui.setWidget('overseer', buildWorkerWidget(agents));
}

function shortModel(model?: string): string {
  if (!model) return '-';
  return model.split('/').at(-1)!.replace(/^gpt-5\.6-/, '');
}

function pad(value: string, length: number): string {
  return value.length >= length ? value : value.padEnd(length, ' ');
}
