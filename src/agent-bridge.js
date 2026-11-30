import { spawn } from 'node:child_process';
import { createConnection, createServer } from 'node:net';

const [executable, ...args] = process.argv.slice(2);
// Only the sandbox's private loopback can reach this TCP listener.
const bridge = createServer(client => {
  const model = createConnection('/run/workbench/model.sock');
  client.on('error', () => model.destroy());
  model.on('error', () => client.destroy());
  client.on('close', () => model.destroy());
  model.on('close', () => client.destroy());
  client.pipe(model).pipe(client);
});
bridge.on('error', () => process.exit(1));
bridge.listen(8766, '127.0.0.1', () => {
  const agent = spawn(executable, args, { stdio: 'inherit' });
  agent.once('error', () => process.exit(1));
  agent.once('close', code => process.exit(code ?? 1));
});
