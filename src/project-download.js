import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { sandboxCommand } from './codex.js';
import { projectPath, HttpError } from './store.js';

const workerPath = fileURLToPath(new URL('./zip-worker.js', import.meta.url));
const libraries = ['yazl', 'buffer-crc32'].map(name =>
  fileURLToPath(new URL('../node_modules/' + name, import.meta.url)));
const downloads = new Map();

export function cancelProjectDownloads(id) {
  for (const worker of downloads.get(id) || []) worker.kill();
}

export async function sendProjectZip(res, project) {
  const directory = projectPath(project);
  const command = sandboxCommand(directory, [process.execPath, workerPath, directory], { readable: [workerPath, ...libraries] });
  const worker = spawn(command.executable, command.args, { cwd: directory, env: command.env, stdio: ['ignore', 'pipe', 'pipe'] });
  worker.stderr.resume();
  const children = downloads.get(project.id) || new Set();
  downloads.set(project.id, children);
  children.add(worker);
  function disconnect() {
    if (worker.exitCode === null) worker.kill();
  }
  res.once('close', disconnect);
  try {
    // Set download headers as soon as the worker emits the first bytes.
    const exit = once(worker, 'close');
    void exit.catch(() => {});
    worker.stdout.once('data', () => {
      const filename = encodeURIComponent(project.name + '.zip').replace(/[!'()*]/g, char => '%' + char.charCodeAt(0).toString(16));
      res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': "attachment; filename*=UTF-8''" + filename });
    });
    await pipeline(worker.stdout, res, { end: false });
    const [code] = await exit;
    if (!res.headersSent) throw new HttpError(503, '无法打包项目，请稍后重试。');
    if (code !== 0) return res.destroy();
    res.end();
  } finally {
    res.off('close', disconnect);
    disconnect();
    children.delete(worker);
    if (!children.size) downloads.delete(project.id);
  }
}
