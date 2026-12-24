import { expect, it } from 'vitest';
import { npmAuditEnvironment, runProductionDependencyAudit } from '../../scripts/audit-production-dependencies.mjs';

it('the audit does not inherit which install scripts npm run allows', () => {
  const inherited = { PATH: '/bin', npm_config_allow_scripts: 'esbuild', NPM_CONFIG_ALLOW_SCRIPTS: 'esbuild' };
  expect(npmAuditEnvironment(inherited)).toEqual({ PATH: '/bin' });
  expect(inherited.npm_config_allow_scripts).toBe('esbuild');
});

it('a failing audit fails the script, on Windows too', () => {
  const commands: string[] = [];
  const status = runProductionDependencyAudit({
    platform: 'win32',
    spawn: (command: string, args: readonly string[]) => {
      commands.push([command, ...args].join(' '));
      return { status: 1, signal: null };
    },
  });
  expect(status).toBe(1);
  expect(commands).toEqual(['npm.cmd audit --omit=dev --audit-level=high']);
});
