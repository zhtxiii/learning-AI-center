import { spawn } from 'node:child_process';
import { closeSync, constants, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { deepseekAccount } from './agent-accounts.js';
import { HttpError, root, uploadFolder } from './store.js';

const bridge = fileURLToPath(new URL('./agent-bridge.js', import.meta.url));
const dshDir = process.env.WORKBENCH_DEEPSEEK_DIR || '/usr/local/lib/node_modules/@deepseek-ai/dsh';
const relayUrl = 'http://127.0.0.1:8766';
const providers = new Map([
  ['codex', { label: 'Codex' }],
  ['deepseek', {
    label: 'DeepSeek Harness',
    runtime: dshDir,
    files: [join(dshDir, 'lib/bin.js')],
    key: process.env.WORKBENCH_DEEPSEEK_API_KEY,
    url: process.env.WORKBENCH_DEEPSEEK_API_BASE || 'https://api.deepseek.com/anthropic',
    model: process.env.WORKBENCH_DEEPSEEK_MODEL
  }]
]);

function modelBase(agent) {
  try {
    const url = new URL(agent.url);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash) {
      return url.href.replace(/\/+$/, '').replace(/\/v1$/, '') + '/v1';
    }
  } catch {}
  return null;
}

function unavailable(id, agent) {
  if (id === 'codex') return '';
  if (process.platform !== 'linux' || !existsSync('/usr/bin/bwrap')) return '需要 Linux 和 Bubblewrap';
  if (!agent.runtime || !isAbsolute(agent.runtime) || agent.files.some(file => !existsSync(file))) return '宿主机尚未配置程序';
  if (agent.key) return modelBase(agent) ? '' : '宿主机的 API 地址无效';
  try {
    if (!deepseekAccount(agent)) return '宿主机尚未连接账号';
  } catch { return '宿主机尚未连接账号'; }
  return '';
}

export function agentList() {
  return [...providers].map(([id, agent]) => {
    const reason = unavailable(id, agent);
    return { id, label: agent.label, available: !reason, reason };
  });
}

export function requireAgent(id) {
  const agent = providers.get(id);
  if (!agent) throw new HttpError(400, '请选择有效的 Agent。');
  const reason = unavailable(id, agent);
  if (reason) throw new HttpError(503, agent.label + '：' + reason + '。');
  return agent;
}

function observeModelStream(onProgress) {
  const decoder = new TextDecoder();
  let buffered = '';
  return new Transform({
    transform(chunk, encoding, done) {
      buffered += decoder.decode(chunk, { stream: true });
      let newline;
      while ((newline = buffered.indexOf('\n')) !== -1) {
        const line = buffered.slice(0, newline);
        buffered = buffered.slice(newline + 1);
        if (!line.startsWith('data:')) continue;
        let frame;
        try { frame = JSON.parse(line.slice(5)); } catch { continue; }
        if (frame.type === 'content_block_start' && frame.content_block?.type === 'thinking') {
          onProgress({ activity: 'DeepSeek 正在思考…' });
        }
        if (frame.type === 'content_block_delta' && frame.delta?.type === 'text_delta' && typeof frame.delta.text === 'string') {
          onProgress({ text: frame.delta.text, activity: 'DeepSeek 正在回复…' });
        }
      }
      if (buffered.length > 1_000_000) buffered = '';
      done(null, chunk);
    }
  });
}

function modelRelay(agent, signal, onFailure, onProgress) {
  const auth = agent.key
    ? { base: modelBase(agent), headers: { 'x-api-key': agent.key, authorization: 'Bearer ' + agent.key } }
    : deepseekAccount(agent);
  if (!auth) throw new Error('DeepSeek login is unavailable');
  let calls = 0;
  let inFlight = 0;
  return createServer({ requestTimeout: 20_000, headersTimeout: 10_000 }, async (req, res) => {
    const path = req.method === 'POST' && req.url === '/v1/messages' ? '/messages'
      : req.method === 'GET' && req.url === '/v1/models' ? '/models' : null;
    if (!path) return res.writeHead(404).end();
    if (calls >= 256 || inFlight >= 4) return res.writeHead(429).end();
    calls++;
    inFlight++;
    const requestAbort = new AbortController();
    res.once('close', () => requestAbort.abort());
    try {
      let body;
      if (req.method === 'POST') {
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 16 * 1024 * 1024) {
            res.writeHead(413).end();
            return;
          }
          chunks.push(chunk);
        }
        body = Buffer.concat(chunks, size);
      }

      const target = path === '/models' && auth.models ? auth.models : auth.base + path;
      const response = await fetch(target, {
        method: req.method,
        body,
        headers: {
          'content-type': 'application/json', 'anthropic-version': '2023-06-01',
          ...auth.headers
        },
        redirect: 'error',
        signal: AbortSignal.any([signal, requestAbort.signal, AbortSignal.timeout(240_000)])
      });
      // Provider error bodies may include sensitive request diagnostics.
      if (!response.ok) {
        onFailure(response.status);
        await response.body?.cancel();
        return res.writeHead(response.status, { 'content-type': 'application/json' })
          .end(JSON.stringify({ error: { type: 'provider_error', message: 'Model API request failed (' + response.status + ')' } }));
      }
      const type = response.headers.get('content-type') || 'application/json';
      res.writeHead(response.status, { 'content-type': type });
      if (!response.body) return res.end();
      const stream = Readable.fromWeb(response.body);
      // Session-title requests lack tools and should never appear as assistant output.
      let showStream = false;
      if (path === '/messages' && type.startsWith('text/event-stream')) {
        try { showStream = Boolean(JSON.parse(body).tools?.length); } catch {}
      }
      if (showStream) await pipeline(stream, observeModelStream(onProgress), res);
      else await pipeline(stream, res);
    } catch (error) {
      if (process.env.WORKBENCH_DEBUG === '1') console.error('Model relay:', error.name, error.cause?.code || '');
      if (!res.headersSent && !res.destroyed) res.writeHead(502).end();
      else res.destroy();
    } finally { inFlight--; }
  });
}

function sandboxArgs(directory, state, scratch, plan, descriptors) {
  const mount = (path, target, readonly) => {
    const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    descriptors.push(fd);
    return [readonly ? '--ro-bind-fd' : '--bind-fd', String(descriptors.length + 2), target];
  };
  const args = [
    '--unshare-all', '--die-with-parent', '--new-session', '--clearenv',
    '--ro-bind', '/usr/bin', '/usr/bin', '--ro-bind', '/usr/lib', '/usr/lib',
    '--ro-bind-try', '/usr/lib64', '/usr/lib64', '--ro-bind-try', '/lib', '/lib',
    '--ro-bind-try', '/lib64', '/lib64', '--ro-bind-try', '/etc/ld.so.cache', '/etc/ld.so.cache',
    '--ro-bind-try', '/usr/share/nodejs', '/usr/share/nodejs',
    '--symlink', 'usr/bin', '/bin', '--dev', '/dev', '--proc', '/proc',
    '--tmpfs', '/tmp', '--ro-bind', scratch, '/run/workbench',
    ...mount(state, '/state', false), ...mount(directory, '/workspace', plan),
    '--ro-bind', process.execPath, '/opt/workbench/bin/node',
    '--ro-bind', bridge, '/opt/workbench/agent-bridge.mjs',
    '--setenv', 'PATH', '/opt/workbench/bin:/usr/bin:/bin',
    '--setenv', 'HOME', '/state', '--setenv', 'LANG', 'C.UTF-8',
    '--setenv', 'GIT_CONFIG_NOSYSTEM', '1', '--setenv', 'GIT_CONFIG_GLOBAL', '/dev/null',
    '--chdir', '/workspace'
  ];
  const uploads = join(directory, uploadFolder);
  if (lstatSync(uploads, { throwIfNoEntry: false })?.isDirectory()) {
    args.push(...mount(uploads, '/workspace/' + uploadFolder, true));
  }
  return args;
}

function cliArgs(agent, args, thread, plan) {
  args.push('--ro-bind', agent.runtime, '/opt/deepseek', '--setenv', 'DSH_HOME', '/state/dsh',
    '--setenv', 'DSH_TELEMETRY_MODE', 'DISABLED', '--setenv', 'DEEPSEEK_API_KEY', 'workbench',
    '--setenv', 'DEEPSEEK_BASE_URL', relayUrl);
  if (agent.model) args.push('--setenv', 'DSH_MODEL', agent.model);
  return ['/opt/workbench/bin/node', '/opt/deepseek/lib/bin.js', 'headless', '--json',
    '--approval-policy', 'never', '--permission-mode', plan ? 'read-only' : 'workspace-write',
    ...(thread ? ['--session-id', thread] : []), '-'];
}

export function launchAgent({ agent, chat, directory, prompt, plan, onProgress, onDone }) {
  const state = join(root, 'agent-chats', chat.id);
  const abort = new AbortController();
  let providerStatus;
  const relay = modelRelay(agent, abort.signal, status => { providerStatus = status; }, onProgress);
  const scratch = mkdtempSync(join(tmpdir(), 'wb-agent-'));
  let child;
  let stopped = false;
  let result;
  const descriptors = [];

  function stop() {
    if (stopped) return;
    stopped = true;
    abort.abort();
    relay.close();
    relay.closeAllConnections();
    if (child && child.exitCode === null) child.kill('SIGKILL');
    rmSync(scratch, { recursive: true, force: true });
  }
  function complete(value) {
    if (!stopped) onDone(value);
  }
  relay.on('error', () => complete(null));
  relay.listen(join(scratch, 'model.sock'), () => {
    if (stopped) return relay.close();
    try {
      mkdirSync(state, { recursive: true, mode: 0o700 });
      const args = sandboxArgs(directory, state, scratch, plan, descriptors);
      const command = cliArgs(agent, args, chat.thread_id, plan);
      child = spawn('/usr/bin/bwrap', [...args, '--', '/opt/workbench/bin/node', '/opt/workbench/agent-bridge.mjs', ...command], {
        env: {}, stdio: ['pipe', 'pipe', 'pipe', ...descriptors]
      });
      child.stdin.on('error', () => {});
      child.stdin.end(prompt);
      if (process.env.WORKBENCH_DEBUG === '1') child.stderr.pipe(process.stderr, { end: false });
      else child.stderr.resume();
      createInterface({ input: child.stdout }).on('line', line => {
        if (stopped) return;
        let event;
        try { event = JSON.parse(line); } catch { return; }
        if (event.type === 'status' && event.phase === 'step_start') {
          onProgress({ reset: true, activity: '正在请求模型…' });
        } else if (event.type === 'tool_call') {
          onProgress({ activity: '正在执行项目操作…' });
        } else if (event.type === 'tool_result') {
          onProgress({ activity: '正在处理操作结果…' });
        } else if (event.type === 'final') {
          result = { text: event.text, thread: event.sessionId, complete: event.reason?.kind === 'completed' };
        }
      });
      child.once('error', () => complete(null));
      child.once('close', code => complete(code === 0 && result?.complete ? result : { providerStatus }));
    } catch (error) {
      console.error('Agent launch:', error.code || error.name);
      complete(null);
    } finally {
      for (const fd of descriptors) closeSync(fd);
    }
  });
  return { end: stop };
}
