import { describe, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { defaultConfig, loadConfig } from '../config';

describe('overseer policy config', () => {
  test('missing config returns defaults', async () => {
    const dir = await makeTempDir();

    await expect(loadConfig(dir)).resolves.toEqual(defaultConfig);
  });

  test('worker selection has balanced multi-harness defaults', () => {
    expect(defaultConfig.workerSelection.assignments.implementer.medium[0]).toBe('codex-luna-medium');
    expect(defaultConfig.workerSelection.assignments.researcher.low[0]).toBe('hermes-fast');
    expect(defaultConfig.workerSelection.assignments.reviewer.high[0]).toBe('claude-opus-high');
    expect(defaultConfig.workerSelection.executables).toEqual({
      pi: 'pi', codex: 'codex', claude: 'claude', hermes: 'hermes',
    });
  });

  test('project config replaces one assignment without erasing defaults', async () => {
    const dir = await makeTempDir();
    await writeProjectConfig(dir, {
      workerSelection: {
        assignments: { implementer: { medium: ['pi-luna-medium'] } },
        executables: { codex: 'codex-nightly' },
      },
    });

    const config = await loadConfig(dir);
    expect(config.workerSelection.assignments.implementer.medium).toEqual(['pi-luna-medium']);
    expect(config.workerSelection.assignments.reviewer.high).toEqual(['claude-opus-high', 'pi-sol-high']);
    expect(config.workerSelection.executables.codex).toBe('codex-nightly');
  });

  test('unknown profile references fail during config load', async () => {
    const dir = await makeTempDir();
    await writeProjectConfig(dir, {
      workerSelection: { assignments: { tester: { low: ['missing-profile'] } } },
    });
    await expect(loadConfig(dir)).rejects.toThrow('Unknown worker profile: missing-profile');
  });

  test('project config overlays defaults', async () => {
    const dir = await makeTempDir();
    await writeProjectConfig(dir, {
      defaultRole: 'reviewer',
      herdr: { command: 'custom-herdr' },
      roles: {
        implementer: {
          allowedCommands: ['npm test *'],
          writableRoots: ['src'],
        },
      },
    });

    const config = await loadConfig(dir);

    expect(config.defaultRole).toBe('reviewer');
    expect(config.herdr.command).toBe('custom-herdr');
    expect(config.roles.implementer.allowedCommands).toEqual(['npm test *']);
    expect(config.roles.implementer.writableRoots).toEqual(['src']);
    expect(config.roles.implementer.canPush).toBe(false);
    expect(config.roles.overseer.canManageWorkspaces).toBe(true);
  });

  test('invalid role names fail fast', async () => {
    const dir = await makeTempDir();
    await writeProjectConfig(dir, {
      defaultRole: 'wizard',
    });

    await expect(loadConfig(dir)).rejects.toThrow('Invalid overseer role: wizard');
  });

  test('worker roles cannot push by default', () => {
    expect(defaultConfig.roles.implementer.canPush).toBe(false);
    expect(defaultConfig.roles.tester.canPush).toBe(false);
    expect(defaultConfig.roles.reviewer.canPush).toBe(false);
    expect(defaultConfig.roles.researcher.canPush).toBe(false);
  });

  test('overseer push-capable commands still require human approval by default', () => {
    expect(defaultConfig.roles.overseer.canPush).toBe(true);
    expect(defaultConfig.roles.overseer.requiresHumanApprovalForExternalEffects).toBe(true);
  });
});

async function makeTempDir(): Promise<string> {
  const dir = join(tmpdir(), `pi-overseer-${crypto.randomUUID()}`);
  await mkdir(dir, { recursive: true });
  return dir;
}

async function writeProjectConfig(dir: string, value: unknown): Promise<void> {
  const overseerDir = join(dir, '.pi', 'overseer');
  await mkdir(overseerDir, { recursive: true });
  await writeFile(join(overseerDir, 'config.json'), JSON.stringify(value, null, 2));
}
