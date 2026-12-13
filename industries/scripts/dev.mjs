import { spawn } from 'node:child_process';

const shell = process.platform === 'win32';
const children = [];
let shuttingDown = false;

function run(name, command, args) {
  // detached: true makes each child a process-group leader so Ctrl-C can take
  // down its own grandchildren (npm -> tsx/vite -> esbuild) in one signal.
  const child = spawn(command, args, { stdio: 'inherit', shell, detached: !shell });
  child.on('exit', (code) => {
    if (!shuttingDown && code !== null && code !== 0) {
      console.error(`[${name}] exited with ${code}`);
      shutdown(code || 1);
    }
  });
  children.push(child);
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const c of children) {
    if (!c.pid) continue;
    try {
      if (shell) c.kill('SIGTERM');
      else process.kill(-c.pid, 'SIGTERM');
    } catch {
      /* already gone */
    }
  }
  setTimeout(() => process.exit(code), 150);
}

run('api', 'npx', ['tsx', 'watch', 'src/server/index.ts']);
run('ui', 'npx', ['vite']);

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
