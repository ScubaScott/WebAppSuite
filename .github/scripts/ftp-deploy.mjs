// Deploys htdocs/ to the FTP host and PROVES every uploaded file arrived intact.
//
// Why: the free host drops FTP connections and can leave truncated or empty files behind. A plain sync only uploads files
// that changed and never looks again, so a damaged file stays damaged. This script
//   1. decides what to upload by comparing each local file with the server (size from a directory listing, plus the
//      SHA-256 recorded in the server's manifest file from the last verified deploy),
//   2. uploads each file under a temporary name and renames it, so visitors never get a half-written file,
//   3. downloads every uploaded file again and compares its SHA-256 with the repository copy,
//   4. repeats steps 2 and 3 for any mismatch (up to ROUNDS times, reconnecting whenever the host drops the connection),
//   5. writes the manifest only for files that were verified, and exits with an error when any file is still wrong.
// MODE=verify downloads and checks every file instead of trusting the manifest, and repairs mismatches.
//
// Environment: FTP_SERVER, FTP_USERNAME, FTP_PASSWORD (required); FTP_PORT (21), FTP_SECURE (false | true | implicit),
// TARGET_DIR (relative to the FTP login folder, e.g. htdocs/), LOCAL_DIR (htdocs), MODE (deploy | verify), DRY_RUN (1).
// Files are only ever added or overwritten on the server; nothing is deleted there.

import { createHash } from 'node:crypto';
import { createReadStream, promises as fsp } from 'node:fs';
import { Writable } from 'node:stream';
import path from 'node:path';
import { Client } from 'basic-ftp';

const env = process.env;
const HOST = env.FTP_SERVER;
const USER = env.FTP_USERNAME;
const PASS = env.FTP_PASSWORD;
const PORT = Number(env.FTP_PORT || 21);
const SECURE = env.FTP_SECURE === 'implicit' ? 'implicit' : env.FTP_SECURE === 'true';
const TARGET = (env.TARGET_DIR || '.').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
const LOCAL = path.resolve(env.LOCAL_DIR || 'htdocs');
const MODE = env.MODE === 'verify' ? 'verify' : 'deploy';
const DRY_RUN = env.DRY_RUN === '1';
const ROUNDS = 3;                       // upload and verify attempts per file
const OP_RETRIES = 6;                   // reconnect attempts for one FTP operation
const TIMEOUT_MS = 30000;               // control and data connection timeout
const MANIFEST = '.htdeploy-manifest.json';   // ".ht" prefix: the web server refuses to serve it

// Never uploaded: version-control files, dependencies and the API config that holds real credentials
const EXCLUDE = [/(^|\/)\.git[^/]*(\/|$)/, /(^|\/)node_modules(\/|$)/, /^api\/config\.php$/];

if (!HOST || !USER || !PASS) { console.error('FTP_SERVER, FTP_USERNAME and FTP_PASSWORD are required.'); process.exit(2); }

// A failure that escapes every retry ends the run with one clear line and a non-zero exit code
for (const event of ['uncaughtException', 'unhandledRejection']) {
  process.on(event, (err) => { console.error('::error::Deploy stopped: ' + ((err && err.message) || err)); process.exit(1); });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const kb = (n) => (n / 1024).toFixed(1) + ' KB';

// ---- Local files ------------------------------------------------------------------------------------------

/** Lists every deployable file under LOCAL as a posix path relative to it, sorted. */
async function walk(dir, base = '') {
  const out = [];
  for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
    const rel = base ? base + '/' + e.name : e.name;
    if (EXCLUDE.some((re) => re.test(rel))) continue;
    if (e.isDirectory()) out.push(...await walk(path.join(dir, e.name), rel));
    else if (e.isFile()) out.push(rel);
  }
  return out.sort();
}

/** SHA-256 and size of a local file. */
async function hashLocal(rel) {
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of createReadStream(path.join(LOCAL, rel))) { hash.update(chunk); size += chunk.length; }
  return { sha256: hash.digest('hex'), size };
}

// ---- FTP with automatic reconnect -------------------------------------------------------------------------

let client = null;
let home = '/';

async function connect() {
  if (client) client.close();
  client = new Client(TIMEOUT_MS);
  await client.access({ host: HOST, port: PORT, user: USER, password: PASS, secure: SECURE });
  home = await client.pwd();
}

/** True when the host says the file or folder does not exist (550 on most servers, other codes with a "no such file" text on some). */
function isMissing(err) {
  return !!err && (err.code === 550 || /ENOENT|no such file|not found|does not exist/i.test(String(err.message || '')));
}

/** Permanent answers that retrying will not change (bad login, missing file, permission denied). */
function permanent(err) {
  return [530, 550, 553].includes(err && err.code) || isMissing(err);
}

/** Runs one FTP operation, reconnecting and retrying when the host drops the connection. */
async function op(label, fn) {
  let last;
  for (let attempt = 1; attempt <= OP_RETRIES; attempt++) {
    try {
      if (!client || client.closed) await connect();
      return await fn(client);
    } catch (err) {
      last = err;
      if (permanent(err)) throw err;
      console.log(`  ! ${label}: ${err.message || err} (attempt ${attempt}/${OP_RETRIES}), reconnecting`);
      if (client) client.close();
      client = null;
      await sleep(Math.min(2000 * attempt, 10000));
    }
  }
  throw last;
}

const remotePath = (rel) => path.posix.join(home, TARGET, rel);

/** Downloads a remote file and returns its { sha256, size }, or null when it does not exist. */
async function hashRemote(rel) {
  try {
    return await op('download ' + rel, async (c) => {
      const hash = createHash('sha256');
      let size = 0;
      const sink = new Writable({ write(chunk, _enc, cb) { hash.update(chunk); size += chunk.length; cb(); } });
      await c.downloadTo(sink, remotePath(rel));
      return { sha256: hash.digest('hex'), size };
    });
  } catch (err) {
    if (isMissing(err)) return null;
    throw err;
  }
}

/** Uploads one file under a temporary name, then renames it over the real name. */
async function upload(rel) {
  const finalPath = remotePath(rel);
  const tmpPath = finalPath + '.uploading';
  await op('upload ' + rel, async (c) => {
    await c.ensureDir(path.posix.dirname(finalPath));
    await c.uploadFrom(createReadStream(path.join(LOCAL, rel)), tmpPath);
  });
  await op('rename ' + rel, async (c) => {
    try { await c.rename(tmpPath, finalPath); }
    catch (err) { await c.remove(finalPath, true).catch(() => {}); await c.rename(tmpPath, finalPath); }   // hosts that will not overwrite on rename
  });
}

/** Size of every remote file under TARGET, from one directory listing per folder: Map(rel path -> size). */
async function remoteSizes(dirs) {
  const sizes = new Map();
  for (const dir of dirs) {
    let list = [];
    try { list = await op('list ' + (dir || '.'), (c) => c.list(path.posix.join(home, TARGET, dir))); }
    catch (err) { if (!isMissing(err)) throw err; }      // folder does not exist yet
    for (const f of list) if (f.type === 1) sizes.set(dir ? dir + '/' + f.name : f.name, f.size);
  }
  return sizes;
}

/** The manifest from the last verified deploy, or an empty one. */
async function readManifest() {
  try {
    const text = await op('manifest', async (c) => {
      const chunks = [];
      await c.downloadTo(new Writable({ write(ch, _e, cb) { chunks.push(ch); cb(); } }), remotePath(MANIFEST));
      return Buffer.concat(chunks).toString('utf8');
    });
    const m = JSON.parse(text);
    return (m && m.files && typeof m.files === 'object') ? m.files : {};
  } catch (err) {
    return {};
  }
}

// ---- Main -------------------------------------------------------------------------------------------------

const started = Date.now();
const rels = await walk(LOCAL);
const local = new Map();
for (const rel of rels) local.set(rel, await hashLocal(rel));
const dirs = [...new Set(rels.map((r) => path.posix.dirname(r)).map((d) => (d === '.' ? '' : d)))].sort();
console.log(`${MODE} to ${HOST}:${TARGET || '.'}  ${rels.length} files, ${kb([...local.values()].reduce((s, f) => s + f.size, 0))}`);

await connect();
console.log('connected; login folder ' + home);

// Decide what needs uploading
const trusted = {};                       // files known good: rel -> { size, sha256 }
let pending = [];
if (MODE === 'verify') {
  let n = 0;
  for (const rel of rels) {
    const want = local.get(rel);
    const got = await hashRemote(rel);
    n++;
    if (got && got.sha256 === want.sha256) trusted[rel] = want;
    else { pending.push(rel); console.log(`  x ${rel}: ${got ? 'differs (server ' + got.size + ' bytes, expected ' + want.size + ')' : 'missing on server'}`); }
    if (n % 25 === 0) console.log(`  checked ${n}/${rels.length}`);
  }
} else {
  const sizes = await remoteSizes(dirs);
  const manifest = await readManifest();
  for (const rel of rels) {
    const want = local.get(rel);
    const onServer = sizes.get(rel);
    const known = manifest[rel];
    if (onServer === want.size && known && known.sha256 === want.sha256) trusted[rel] = want;
    else pending.push(rel);
  }
  console.log(`${pending.length} file(s) to upload, ${Object.keys(trusted).length} unchanged`);
}

// Upload, then prove each upload by downloading it again
const failed = [];
for (let round = 1; pending.length && round <= ROUNDS; round++) {
  console.log(`round ${round}: uploading ${pending.length} file(s)`);
  const next = [];
  for (const rel of pending) {
    const want = local.get(rel);
    if (DRY_RUN) { console.log(`  (dry run) up ${rel}`); continue; }
    try {
      await upload(rel);
      const got = await hashRemote(rel);
      if (got && got.sha256 === want.sha256) { trusted[rel] = want; console.log(`  ok ${rel} (${kb(want.size)})`); }
      else { next.push(rel); console.log(`  x ${rel}: server copy ${got ? got.size + ' bytes, wrong content' : 'missing'} after upload`); }
    } catch (err) {
      next.push(rel);
      console.log(`  x ${rel}: ${err.message || err}`);
    }
  }
  pending = next;
}
failed.push(...pending);

// Record what was verified. A file that failed is left out so the next run tries it again.
if (!DRY_RUN) {
  const body = JSON.stringify({ version: 1, updated: new Date().toISOString(), commit: env.GITHUB_SHA || null, files: trusted }, null, 1);
  try {
    const tmp = path.join(LOCAL, '..', MANIFEST + '.tmp');
    await fsp.writeFile(tmp, body);
    await op('manifest upload', async (c) => {
      await c.ensureDir(path.posix.dirname(remotePath(MANIFEST)));
      await c.uploadFrom(createReadStream(tmp), remotePath(MANIFEST));
    });
    await fsp.rm(tmp, { force: true });
  } catch (err) {
    console.log(`  ! could not write the manifest: ${err.message || err}`);
  }
}
if (client) client.close();

const secs = Math.round((Date.now() - started) / 1000);
if (failed.length) {
  for (const rel of failed) console.log(`::error file=htdocs/${rel}::Still damaged or missing on the server after ${ROUNDS} attempts`);
  console.log(`FAILED: ${failed.length} file(s) could not be verified: ${failed.join(', ')} (${secs}s)`);
  process.exit(1);
}
console.log(`OK: all ${rels.length} files verified on the server (${secs}s)`);
