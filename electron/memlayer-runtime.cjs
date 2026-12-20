const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createInterface } = require('node:readline');

let starting, owned, endpoint, closing;

async function installedRuntime(profile, bundled) {
  let existing;
  try { existing = JSON.parse(await fs.readFile(path.join(profile, 'memlayer-runtime.json'), 'utf8')); }
  catch { /* A fresh profile uses the application bundle. */ }
  const candidates=[existing,{python:path.join(bundled,process.resourcesPath===bundled?'python':'.build-runtime/python','python.exe'),bridge:path.join(bundled,process.resourcesPath===bundled?'memlayer':'vendor/memlayer','bridge.py')}];
  for (const candidate of candidates) {
    const { python, bridge } = candidate || {};
    if (typeof python !== 'string' || typeof bridge !== 'string' || !path.isAbsolute(python) ||
        !path.isAbsolute(bridge) || path.basename(bridge).toLowerCase() !== 'bridge.py') continue;
    const files = await Promise.all([fs.stat(python), fs.stat(bridge)]).catch(() => []);
    if (files.length === 2 && files.every(file => file.isFile())) return candidate;
  }
  return null;
}

async function ensureMemlayer(profile, bundled) {
  if (closing) return null;
  if (endpoint && owned) return endpoint;
  if (starting) return starting;
  starting = (async () => {
    const runtime = await installedRuntime(profile, bundled);
    if (closing || !runtime) return null;
    const { python, bridge, localEmbedding } = runtime;
    const data = path.join(profile, 'memlayer');
    const store = path.join(data, 'store');
    const embeddingArgs = typeof localEmbedding === 'string' && path.isAbsolute(localEmbedding)
      ? ['--local-embedding', localEmbedding] : [];
    const child=spawn(python,['-B','-X','utf8','-c',"import os,runpy,sys;entry=sys.argv.pop(1);sys.path.insert(0,os.path.dirname(entry));runpy.run_path(entry,run_name='__main__')",bridge,'--host','127.0.0.1','--port','0',
      '--root', store, '--retraction-mirror', path.join(data, 'retraction-mirror'), ...embeddingArgs],
    { cwd: path.dirname(bridge), windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, MEMLAYER_SEMANTIC: '0', MEMLAYER_LOCAL_EMBEDDING: '' } });
    owned = child;
    const lines = createInterface({ input: child.stdout });
    let finish;
    const ready = new Promise(resolve => { finish = resolve; });
    const release = () => {
      if (owned === child) { owned = null; endpoint = null; }
      finish(null);
    };
    const deadline = setTimeout(() => { finish(null); child.kill(); }, 7000);
    child.once('error', release);
    child.once('exit', release);
    lines.on('line', line => {
      let message;
      try { message = JSON.parse(line); } catch { return; }
      if (owned === child && !closing && message?.ok === true && message.root === store &&
          /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/u.test(message.url)) {
        endpoint = message.url;
        finish(endpoint);
      }
    });
    try { return await ready; }
    finally { clearTimeout(deadline); lines.close(); child.stdout.resume(); }
  })().finally(() => { starting = null; });
  return starting;
}

function closeMemlayer() {
  closing = true;
  owned?.kill();
}

module.exports = { ensureMemlayer, closeMemlayer };
