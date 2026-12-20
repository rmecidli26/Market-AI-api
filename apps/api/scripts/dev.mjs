// Dev runner: compiles with tsc in watch mode (tsc emits the decorator metadata NestJS needs)
// and restarts the API when compiled modules change. Restart the launcher after .env edits.
import { spawn, spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const tsc = join(root, 'node_modules', 'typescript', 'bin', 'tsc');
// A fresh ZIP deliberately has no compiled files. Build the workspace dependency first.
const schemas = join(root, '..', '..', 'packages', 'schemas');
const buildSchemas = spawnSync(process.execPath, [tsc, '-p', 'tsconfig.json'], { cwd: schemas, stdio: 'inherit' });
if (buildSchemas.status !== 0) { console.error('Schema build failed. Run pnpm install first.'); process.exit(buildSchemas.status ?? 1); }
const first = spawnSync(process.execPath, [tsc, '-p', 'tsconfig.build.json', '--incremental', '--tsBuildInfoFile', 'dist/.tsbuildinfo'], { cwd: root, stdio: 'inherit' });
if (first.status !== 0) { console.error('TypeScript build failed. Fix the errors above.'); process.exit(first.status ?? 1); }
const compiler = spawn(process.execPath, [tsc, '-p', 'tsconfig.build.json', '--incremental', '--tsBuildInfoFile', 'dist/.tsbuildinfo', '--watch', '--preserveWatchOutput'], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] });
const watch = ['--watch'];
const api = spawn(process.execPath, [...watch, 'dist/main.js'], { cwd: root, stdio: 'inherit' });
let stopping = false;
function stop(code) { if (stopping) return; stopping = true; compiler.kill(); api.kill(); process.exitCode = code; }
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
api.on('exit', (code) => stop(code ?? 1));
compiler.on('exit', (code) => stop(code ?? 1));
