#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const binariesDir = path.join(rootDir, 'src-tauri', 'binaries');

// Map Rust target triples to Bun --target cross-compilation flags
const RUST_TO_BUN_TARGET = {
  'x86_64-pc-windows-msvc': 'bun-windows-x64',
  'aarch64-apple-darwin': 'bun-darwin-arm64',
  'x86_64-apple-darwin': 'bun-darwin-x64',
  'x86_64-unknown-linux-gnu': 'bun-linux-x64',
  'aarch64-unknown-linux-gnu': 'bun-linux-arm64',
};

function detectHostTriple() {
  if (process.platform === 'win32') {
    return 'x86_64-pc-windows-msvc';
  }
  if (process.platform === 'darwin') {
    return process.arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin';
  }
  if (process.platform === 'linux') {
    return process.arch === 'arm64' ? 'aarch64-unknown-linux-gnu' : 'x86_64-unknown-linux-gnu';
  }
  throw new Error(`Unsupported platform: ${process.platform} (${process.arch})`);
}

function parseTargetArg() {
  const idx = process.argv.indexOf('--target');
  if (idx !== -1 && process.argv[idx + 1]) {
    return process.argv[idx + 1].trim();
  }
  if (process.env.TAURI_ENV_TARGET_TRIPLE) {
    return process.env.TAURI_ENV_TARGET_TRIPLE.trim();
  }
  return detectHostTriple();
}

const rustTriple = parseTargetArg();
const bunTarget = RUST_TO_BUN_TARGET[rustTriple];
if (!bunTarget) {
  console.error(`Unsupported Rust target triple: ${rustTriple}`);
  console.error(`Supported targets: ${Object.keys(RUST_TO_BUN_TARGET).join(', ')}`);
  process.exit(1);
}

const isWindowsTarget = rustTriple.includes('windows');
const ext = isWindowsTarget ? '.exe' : '';
const outfile = path.join(binariesDir, `eave-server-${rustTriple}${ext}`);

fs.mkdirSync(binariesDir, { recursive: true });

const args = [
  'build',
  '--compile',
  '--external',
  'vite',
  '--define',
  'process.env.NODE_ENV="production"',
  `--target=${bunTarget}`,
  path.join(rootDir, 'server.ts'),
  '--outfile',
  outfile,
];

console.log(`[Eave Desktop] Compiling standalone sidecar for ${rustTriple} (${bunTarget})...`);
try {
  execFileSync('bun', args, {
    stdio: 'inherit',
    cwd: rootDir,
    env: { ...process.env, NODE_ENV: 'production' },
  });
  if (!isWindowsTarget && fs.existsSync(outfile)) {
    fs.chmodSync(outfile, 0o755);
  }
  console.log(`[Eave Desktop] Sidecar ready: ${outfile}`);
} catch (err) {
  console.error(
    '[Eave Desktop] Failed to compile sidecar. Make sure Bun (https://bun.sh) is installed and on your PATH.'
  );
  process.exit(err?.status || 1);
}
