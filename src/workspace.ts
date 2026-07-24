import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import type { OverseerConfig, OverseerRole } from './types';

export interface CreateWorkspaceArgs {
  taskId: string;
  role: OverseerRole;
  baseRev: string;
  baseCwd?: string;
  name?: string;
}

export interface AddedWorkspace {
  path: string;
  baseRev: string;
}

export interface CreatedWorkspace extends AddedWorkspace {
  changeId: string;
}

export interface CommandRunner {
  run(command: string, args: string[], options?: { cwd?: string }): Promise<{ stdout: string; stderr: string }>;
}

export interface WorkspaceContext {
  projectRoot: string;
  config: OverseerConfig;
  runner: CommandRunner;
}

export function createNodeCommandRunner(): CommandRunner {
  return {
    run(command, args, options) {
      return new Promise((resolvePromise, reject) => {
        const child = spawn(command, args, { cwd: options?.cwd });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (chunk) => (stdout += String(chunk)));
        child.stderr.on('data', (chunk) => (stderr += String(chunk)));
        child.on('error', reject);
        child.on('close', (code) => {
          if (code === 0) resolvePromise({ stdout, stderr });
          else reject(new Error(`${command} ${args.join(' ')} exited ${code}: ${stderr}`));
        });
      });
    },
  };
}

export async function createWorkspace(
  args: CreateWorkspaceArgs,
  ctx: WorkspaceContext,
  onAdded?: (workspace: AddedWorkspace) => void | Promise<void>,
): Promise<CreatedWorkspace> {
  const name = args.name ?? `${args.taskId}-${args.role}`;
  const workspacePath = resolve(ctx.projectRoot, ctx.config.jj.workspaceRoot, name);

  await ctx.runner.run('jj', ['workspace', 'add', workspacePath, '-r', args.baseRev], { cwd: args.baseCwd ?? ctx.projectRoot });
  await onAdded?.({ path: workspacePath, baseRev: args.baseRev });
  const result = await ctx.runner.run('jj', ['new', '-m', `work: ${args.taskId} ${args.role}`], { cwd: workspacePath });

  return {
    path: workspacePath,
    changeId: parseChangeId(result.stdout),
    baseRev: args.baseRev,
  };
}

export async function listWorkspaces(ctx: Pick<WorkspaceContext, 'projectRoot' | 'runner'>): Promise<Array<{ name: string; path: string }>> {
  const result = await ctx.runner.run('jj', ['workspace', 'list'], { cwd: ctx.projectRoot });
  return result.stdout
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [namePart, ...rest] = line.split(/\s+/);
      return { name: namePart.replace(/:$/, ''), path: rest.at(-1) ?? '' };
    });
}

export function isWorkspaceDirty(status: string): boolean {
  return !status.includes('The working copy has no changes.');
}

export async function workspaceStatus(path: string, runner: CommandRunner): Promise<string> {
  const result = await runner.run('jj', ['status'], { cwd: path });
  return result.stdout;
}

export async function cleanupWorkspace(
  workspaceName: string,
  role: OverseerRole,
  ctx: WorkspaceContext,
): Promise<void> {
  if (!ctx.config.roles[role].canManageWorkspaces) {
    throw new Error(`role ${role} cannot manage workspaces`);
  }
  await ctx.runner.run('jj', ['workspace', 'forget', workspaceName], { cwd: ctx.projectRoot });
}

function parseChangeId(output: string): string {
  const match = output.match(/(?:Working copy now at:|Working copy\s+\(@\)\s+:)\s*([a-zA-Z0-9]+)/);
  return match?.[1] ?? '';
}
