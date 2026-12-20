// Local development only. Never terminate unrelated processes occupying a port.
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const mode = process.argv[2] ?? 'demo';
if (!['demo', 'db', 'console-db'].includes(mode)) throw Error('Use demo or db');
const demo = mode === 'demo';
const env = { ...(existsSync(join(root, '.env')) ? parseEnv(readFileSync(join(root, '.env'), 'utf8')) : {}), ...process.env };
const probe = (port, host) => new Promise((resolve, reject) => {
  const s = createServer();
  s.once('error', e => ['EADDRINUSE','EACCES'].includes(e.code) ? resolve(false) : reject(e));
  s.listen({port, host, exclusive:true}, () => s.close(() => resolve(true)));
});
async function freePort(start, excluded = []) {
  start = Number(start);
  if (!Number.isInteger(start) || start < 1024 || start > 65515) throw Error('Invalid local port');
  for (let p = start; p < start + 20; p++) {
    if (excluded.includes(p)) continue;
    let available;
    try { available = await probe(p, '::'); }
    catch (e) { if (!['EAFNOSUPPORT','EADDRNOTAVAIL'].includes(e.code)) throw e; available = true; }
    if (available && await probe(p, '0.0.0.0')) return p;
  }
  throw Error('No free local port; close an old development server or set CONSOLE_PORT / API_PORT.');
}
const consolePort = await freePort(env.CONSOLE_PORT || 3000);
const apiPort = mode === 'db' ? await freePort(env.API_PORT || 4000, [consolePort]) : Number(env.API_PORT || 4000);
const consoleOrigin = 'http://localhost:' + consolePort;
console.log('\nMarket AI | ' + (demo ? 'BAZASIZ DEMO' : 'DATABASE') + '\n' + consoleOrigin + '/az/dashboard\n');
if (consolePort !== Number(env.CONSOLE_PORT || 3000)) console.log('Requested console port is occupied; using ' + consolePort + '. Open the NEW URL above.');
if (mode === 'db') console.log('Local API: http://127.0.0.1:' + apiPort);
const children = [];
let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  for (const p of children) {
    if (!p.pid) continue;
    try {
      if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], {stdio:'ignore', windowsHide:true});
      else process.kill(-p.pid, 'SIGTERM');
    } catch { /* already stopped */ }
  }
  process.exitCode = code;
}
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
const start = (cwd, args, extra) => {
  const p = spawn(process.execPath, args, {cwd, stdio:'inherit', detached:process.platform !== 'win32', env:{...env,...extra}});
  children.push(p);
  p.once('error', e => { console.error(e.message); stop(1); });
  p.once('exit', (code, signal) => { if (!stopping) { console.error('Development process stopped:', code ?? signal); stop(code ?? 1); } });
};
const consoleDir = join(root, 'apps', 'console');
const next = createRequire(join(consoleDir, 'package.json')).resolve('next/dist/bin/next');
if (mode === 'db') {
  start(join(root,'apps','api'), ['scripts/dev.mjs'], {API_PORT:String(apiPort), CONSOLE_ORIGIN:consoleOrigin, NEXT_PUBLIC_OFFLINE_DEMO:'0'});
}
start(consoleDir, [next,'dev','--port',String(consolePort),'--hostname','127.0.0.1'], {
  NEXT_PUBLIC_OFFLINE_DEMO:demo?'1':'0',
  MARKET_AI_DEV_DIST: consolePort===3000 ? (demo?'.next-demo':'.next') : (demo?'.next-demo-':'.next-dev-')+consolePort,
  CONSOLE_ORIGIN:consoleOrigin,
  ...(mode === 'db' ? {API_INTERNAL_URL:'http://127.0.0.1:'+apiPort,API_PORT:String(apiPort)} : {})
});
