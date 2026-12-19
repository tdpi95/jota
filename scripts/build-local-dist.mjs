#!/usr/bin/env node
// Builds the portable local-mode download (milestone 41, PLAN.md "Local
// mode"): a folder (plus a .tar.gz / .zip) that runs jota with no Node
// install:
//
//   jota-<version>-<platform>-<arch>/
//     bin/jota, bin/jota.cmd      launcher wrappers (run `bin/jota install` once)
//     runtime/node[.exe]          a Node runtime (22.5+, for node:sqlite)
//     app/server/dist, app/server/package.json
//     app/node_modules            the server's production dependencies only
//     app/client/dist             the built client (PWA files included)
//     README.txt
//
// Run `npm run package` (builds server + client first). Options:
//   --target <platform>-<arch>   e.g. win32-x64; default: this machine
//   --node <path>                Node binary to bundle; default: the one running
//                                this script, which only fits the host target.
//                                For another target, download that target's
//                                Node from nodejs.org and pass its binary here.
//   --out <dir>                  default: release/local
//
// Dependencies come from the repo's own lockfile install (`npm ls --omit=dev
// --workspace server`), so the bundle has exactly the tested versions. They
// are pure JS, so the same files work on every OS.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const hostTarget = `${process.platform}-${process.arch}`;
const target = arg('target', hostTarget);
const [targetPlatform] = target.split('-');
const isWindows = targetPlatform === 'win32';
const nodeBinary = arg('node', target === hostTarget ? process.execPath : null);
const outRoot = path.resolve(repoRoot, arg('out', 'release/local'));

function fail(message) {
  console.error(`build-local-dist: ${message}`);
  process.exit(1);
}

if (!nodeBinary) fail(`--node <path> is required for target ${target} (this machine is ${hostTarget}). Download that target's Node 22.5+ from nodejs.org and point --node at its binary.`);
if (!fs.existsSync(nodeBinary)) fail(`Node binary not found: ${nodeBinary}`);
for (const required of ['server/dist/index.js', 'server/dist/cli/jota.js', 'client/dist/index.html']) {
  if (!fs.existsSync(path.join(repoRoot, required))) fail(`missing ${required}: run \`npm run build -w server && npm run build -w client\` first (or use \`npm run package\`).`);
}
if (target === hostTarget) {
  const version = execFileSync(nodeBinary, ['-p', 'process.versions.node'], { encoding: 'utf8' }).trim();
  const [major, minor] = version.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 5)) fail(`Node ${version} is too old: node:sqlite needs 22.5+.`);
}

const { version } = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
const name = `jota-${version}-${target}`;
const out = path.join(outRoot, name);
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

const copy = (from, to, opts = {}) => fs.cpSync(path.join(repoRoot, from), path.join(out, to), { recursive: true, dereference: true, ...opts });

// App files.
copy('server/dist', 'app/server/dist');
copy('server/package.json', 'app/server/package.json');
copy('client/dist', 'app/client/dist');

// Production dependencies, at the same relative paths as in the repo.
const depDirs = execFileSync('npm', ['ls', '--omit=dev', '--workspace', 'server', '--all', '--parseable'], { cwd: repoRoot, encoding: 'utf8', shell: process.platform === 'win32' })
  .split(/\r?\n/)
  .filter(Boolean)
  .map((abs) => path.relative(repoRoot, abs))
  .filter((rel) => rel.startsWith('node_modules') && rel !== path.join('node_modules', 'server'));
for (const rel of depDirs) {
  // Nested node_modules are listed (and copied) as their own entries.
  copy(rel, path.join('app', rel), { filter: (src) => path.basename(src) !== 'node_modules' || src === path.join(repoRoot, rel) });
}

// Runtime.
const runtimeName = isWindows ? 'node.exe' : 'node';
fs.mkdirSync(path.join(out, 'runtime'), { recursive: true });
fs.copyFileSync(nodeBinary, path.join(out, 'runtime', runtimeName));
fs.chmodSync(path.join(out, 'runtime', runtimeName), 0o755);

// Launcher wrappers. JOTA_LAUNCHER lets the app show `bin/jota mcp` in its
// MCP setup snippet and point app-menu entries at this wrapper.
fs.mkdirSync(path.join(out, 'bin'), { recursive: true });
fs.writeFileSync(
  path.join(out, 'bin', 'jota'),
  `#!/bin/sh
# jota launcher (portable download). Resolves its own folder, follows symlinks.
SELF="$0"
while [ -L "$SELF" ]; do
  LINK=$(readlink "$SELF")
  case "$LINK" in /*) SELF="$LINK" ;; *) SELF="$(dirname "$SELF")/$LINK" ;; esac
done
ROOT=$(cd "$(dirname "$SELF")/.." && pwd)
JOTA_LAUNCHER="$ROOT/bin/jota"
export JOTA_LAUNCHER
exec "$ROOT/runtime/node" --disable-warning=ExperimentalWarning "$ROOT/app/server/dist/cli/jota.js" "$@"
`,
);
fs.chmodSync(path.join(out, 'bin', 'jota'), 0o755);
fs.writeFileSync(
  path.join(out, 'bin', 'jota.cmd'),
  `@echo off\r\nset "JOTA_LAUNCHER=%~f0"\r\n"%~dp0..\\runtime\\node.exe" --disable-warning=ExperimentalWarning "%~dp0..\\app\\server\\dist\\cli\\jota.js" %*\r\n`,
);

fs.writeFileSync(
  path.join(out, 'README.txt'),
  `jota ${version} (${target}) - portable local install

Everything runs on this machine; nothing is sent anywhere.

First time:
  ${isWindows ? 'bin\\jota.cmd install' : 'bin/jota install'}
    Starts jota now and at every login, and adds "Jota" to your app menu.
    It also removes the old Jota desktop app's login item and menu entry, if present.

Then open "Jota" from the app menu, or run: ${isWindows ? 'bin\\jota.cmd' : 'bin/jota'}
In Chrome, Edge or Firefox you can install it as an app (own window and icon).

Other commands: jota status | stop | logs [-f] | uninstall | mcp | help
  jota mcp is the MCP server for Claude Code / Claude Desktop (Settings shows the config).

Your workspaces and settings stay where they were (~/.jota/config.json lists them).
Port 4174 is used by default; set JOTA_PORT to change it.
${isWindows ? 'History/Undo need Git for Windows: https://git-scm.com/download/win\n' : ''}`,
);

// Archive.
let archive = null;
try {
  if (isWindows) {
    archive = `${out}.zip`;
    fs.rmSync(archive, { force: true });
    // Windows' own tar (bsdtar) writes a zip with -a; elsewhere use zip.
    if (process.platform === 'win32') execFileSync('tar', ['-a', '-cf', archive, name], { cwd: outRoot });
    else execFileSync('zip', ['-qr', archive, name], { cwd: outRoot });
  } else {
    archive = `${out}.tar.gz`;
    execFileSync('tar', ['-czf', archive, name], { cwd: outRoot });
  }
} catch {
  archive = null;
}

const size = (p) => {
  let total = 0;
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else total += fs.statSync(full).size;
    }
  };
  if (fs.statSync(p).isDirectory()) walk(p);
  else total = fs.statSync(p).size;
  return `${(total / 1024 / 1024).toFixed(1)} MB`;
};

console.log(`Built ${path.relative(repoRoot, out)} (${size(out)}, ${depDirs.length} dependency folders)`);
if (archive) console.log(`Archive ${path.relative(repoRoot, archive)} (${size(archive)})`);
else console.log('No archive written (tar/zip not available).');
