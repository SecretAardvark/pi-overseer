import { describe, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { defaultConfig, loadConfig } from '../config';
import { createPolicyActivation, isPolicyEnabledForEnvironment } from '../policy-activation';

describe('overseer activation', () => {
  test('default role is overseer and policy is inactive by default', async () => {
    const dir = await makeTempDir();
    const config = await loadConfig(dir);

    expect(config.defaultRole).toBe('overseer');
    expect(config.enabledByDefault).toBe(false);
    expect(defaultConfig.defaultRole).toBe('overseer');
  });

  test('project config can enable policy by default', async () => {
    const dir = await makeTempDir();
    await writeProjectConfig(dir, { enabledByDefault: true });

    expect((await loadConfig(dir)).enabledByDefault).toBe(true);
  });

  test('environment can explicitly enable policy enforcement', () => {
    expect(isPolicyEnabledForEnvironment({ PI_OVERSEER_ENABLED: '1' }, false)).toBe(true);
    expect(isPolicyEnabledForEnvironment({ PI_OVERSEER_ENABLED: 'true' }, false)).toBe(true);
    expect(isPolicyEnabledForEnvironment({ PI_OVERSEER_ENABLED: '0' }, true)).toBe(false);
  });

  test('/overseer activation flips policy on for the current extension runtime', () => {
    const activation = createPolicyActivation(false);

    expect(activation.isEnabled()).toBe(false);
    activation.enable();
    expect(activation.isEnabled()).toBe(true);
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
