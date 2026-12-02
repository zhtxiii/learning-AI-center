import { bootstrapAdmin } from './store.js';

let password = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) password += chunk;
try {
  await bootstrapAdmin(password.replace(/\r?\n$/, ''));
  console.log('管理员账号已创建。');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
