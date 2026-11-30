import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';

const credentials = join(process.env.WORKBENCH_DEEPSEEK_HOME || process.env.DSH_HOME || join(homedir(), '.dsh'), '.credentials.yaml');

function deepseekGrant(agent) {
  const vendorRequire = createRequire(join(agent.runtime, 'node_modules/@deepseek-ai/dsh-credentials-local/package.json'));
  const records = vendorRequire('yaml').parse(readFileSync(credentials, 'utf8')).records;
  const grant = records?.['deepseek-account-platform/default'];
  const token = grant?.payload?.token;
  if (grant?.kind !== 'grant' || grant.payload.issuer !== 'https://platform.deepseek.com' ||
      typeof token !== 'string' || !/^[!-~]+$/.test(token) || token.startsWith('dsh_mock_')) return null;
  return token;
}

export function deepseekAccount(agent) {
  const token = deepseekGrant(agent);
  if (!token) return null;
  return {
    base: 'https://api.deepseek.com/anthropic/v1', models: 'https://api.deepseek.com/models',
    headers: { 'x-dsh-auth-token': token }
  };
}
