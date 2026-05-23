export interface PolicyActivation {
  isEnabled(): boolean;
  enable(): void;
  disable(): void;
}

export function createPolicyActivation(initialEnabled: boolean): PolicyActivation {
  let enabled = initialEnabled;
  return {
    isEnabled: () => enabled,
    enable: () => {
      enabled = true;
    },
    disable: () => {
      enabled = false;
    },
  };
}

export function isPolicyEnabledForEnvironment(env: NodeJS.ProcessEnv, configEnabledByDefault: boolean): boolean {
  const value = env.PI_OVERSEER_ENABLED;
  if (value === '1' || value === 'true') return true;
  if (value === '0' || value === 'false') return false;
  return configEnabledByDefault;
}
