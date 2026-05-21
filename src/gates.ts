import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { readHandoff } from './handoff';
import type { OverseerRole } from './types';

export interface GateResult {
  ok: boolean;
  failures: string[];
}

export interface AssertCanIntegrateArgs {
  projectRoot: string;
  taskId: string;
  agentId: string;
  diffText?: string;
  hasConflicts?: boolean;
  reviewerPassed?: boolean;
  reviewerRequired?: boolean;
  onIntegrationWorkspace?: boolean;
  deniedPaths?: string[];
}

interface ApprovalRecord {
  token: string;
  command: string;
  revision: string;
  expiresAt: number;
  used: boolean;
}

const defaultDeniedPathPatterns = ['.env', '.env.*', '**/node_modules/**', '**/.git/**', '**/.jj/**'];
const secretPatterns: Array<[string, RegExp]> = [
  ['gho_', /gho_[A-Za-z0-9_]+/],
  ['github_pat_', /github_pat_[A-Za-z0-9_]+/],
  ['sk-ant-', /sk-ant-[A-Za-z0-9_-]+/],
  ['sk-proj-', /sk-proj-[A-Za-z0-9_-]+/],
  ['AKIA[0-9A-Z]{16}', /AKIA[0-9A-Z]{16}/],
];
const externalPatterns = ['jj git push *', 'git push *', 'gh pr merge *', 'gh repo delete *', 'gh secret set *', 'gh variable set *', 'npm publish *', 'pnpm publish *', 'bun publish *'];

export async function assertCanIntegrate(args: AssertCanIntegrateArgs): Promise<GateResult> {
  const failures: string[] = [];
  let handoff;

  try {
    handoff = await readHandoff(args.projectRoot, args.taskId, args.agentId);
  } catch {
    failures.push('handoff does not exist');
  }

  if (args.hasConflicts) failures.push('worker workspace has unresolved conflicts');

  if (handoff) {
    for (const file of touchesDeniedPath(handoff.changedFiles, args.deniedPaths)) {
      failures.push(`worker touched denied path: ${file}`);
    }
    if (handoff.tests.length === 0 && !handoff.integrationNotes.toLowerCase().includes('waive')) {
      failures.push('tests are not recorded or waived');
    }
  }

  if (args.reviewerRequired && !args.reviewerPassed) failures.push('reviewer has not passed');

  for (const secret of scanDiffForSecrets(args.diffText ?? '')) {
    failures.push(`diff contains possible secret: ${secret}`);
  }

  if (args.onIntegrationWorkspace === false) failures.push('current overseer is not on integration workspace');

  return { ok: failures.length === 0, failures };
}

export function touchesDeniedPath(paths: string[], extraPatterns: string[] = []): string[] {
  const patterns = [...defaultDeniedPathPatterns, ...extraPatterns];
  return paths.filter((path) => patterns.some((pattern) => matchesPathPattern(pattern, path)));
}

export function scanDiffForSecrets(diffText: string): string[] {
  return secretPatterns.filter(([, regex]) => regex.test(diffText)).map(([label]) => label);
}

export async function createApprovalToken(
  projectRoot: string,
  args: { role: OverseerRole; command: string; revision: string; ttlMs: number },
): Promise<string> {
  if (args.role !== 'overseer') return `denied-${crypto.randomUUID()}`;

  const approvals = await loadApprovals(projectRoot);
  const token = crypto.randomUUID();
  approvals.push({ token, command: normalize(args.command), revision: args.revision, expiresAt: Date.now() + args.ttlMs, used: false });
  await saveApprovals(projectRoot, approvals);
  return token;
}

export async function assertCanRunExternalCommand(
  projectRoot: string,
  role: OverseerRole,
  command: string,
  revision: string,
  token?: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!matchesExternal(command)) return { ok: true };
  if (role !== 'overseer') return { ok: false, reason: 'worker roles cannot run external side-effect commands' };
  if (!token) return { ok: false, reason: 'approval token required' };

  const approvals = await loadApprovals(projectRoot);
  const approval = approvals.find((candidate) => candidate.token === token && !candidate.used);
  if (!approval) return { ok: false, reason: 'approval token not found' };
  if (approval.command !== normalize(command)) return { ok: false, reason: 'approval token command mismatch' };
  if (approval.revision !== revision) return { ok: false, reason: 'approval token revision mismatch' };
  if (approval.expiresAt < Date.now()) return { ok: false, reason: 'approval token expired' };

  approval.used = true;
  await saveApprovals(projectRoot, approvals);
  return { ok: true };
}

function matchesPathPattern(pattern: string, path: string): boolean {
  const parts = path.split('/').filter(Boolean);
  const basename = parts.at(-1) ?? path;
  if (pattern === path || pattern === basename) return true;
  if (pattern === '.env.*') return basename.startsWith('.env.');
  if (pattern === '**/node_modules/**') return parts.includes('node_modules');
  if (pattern === '**/.git/**') return parts.includes('.git');
  if (pattern === '**/.jj/**') return parts.includes('.jj');
  if (pattern.endsWith('*')) return path.startsWith(pattern.slice(0, -1)) || basename.startsWith(pattern.slice(0, -1));
  return false;
}

function matchesExternal(command: string): boolean {
  const normalized = normalize(command);
  return externalPatterns.some((pattern) => (pattern.endsWith('*') ? normalized.startsWith(pattern.slice(0, -1)) : normalized === pattern));
}

async function loadApprovals(projectRoot: string): Promise<ApprovalRecord[]> {
  try {
    return JSON.parse(await readFile(approvalPath(projectRoot), 'utf8')) as ApprovalRecord[];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

async function saveApprovals(projectRoot: string, approvals: ApprovalRecord[]): Promise<void> {
  const filePath = approvalPath(projectRoot);
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, JSON.stringify(approvals, null, 2));
}

function approvalPath(projectRoot: string): string {
  return join(projectRoot, '.pi', 'overseer', 'approvals.json');
}

function normalize(command: string): string {
  return command.trim().replace(/\s+/g, ' ');
}
