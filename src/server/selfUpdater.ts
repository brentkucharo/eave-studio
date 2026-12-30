import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  ActivityLogCategory,
  AppUpdateStage,
  AppUpdateStatus,
} from '../types/lighting.ts';

const execFileAsync = promisify(execFile);

const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const BRANCH_PATTERN = /^[A-Za-z0-9._/-]+$/;
const SHA_PATTERN = /^[0-9a-f]{7,40}$/i;

export const UPDATE_RESTART_EXIT_CODE = 75;

interface BuildMetadata {
  repo?: string;
  branch?: string;
  commit?: string;
  builtAt?: number;
  installedAt?: number;
}

export interface SelfUpdaterOptions {
  appDir: string;
  dataDir: string;
  supported: boolean;
  onLog: (category: ActivityLogCategory, action: string, details: string) => void;
}

function sanitizeRepo(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let cleaned = raw.trim();
  if (!cleaned) return null;
  // Support full https://github.com/owner/repo(.git) or git@github.com:owner/repo(.git)
  const httpsMatch = /^https?:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i.exec(
    cleaned
  );
  if (httpsMatch) {
    cleaned = httpsMatch[1];
  } else {
    const sshMatch = /^git@github\.com:([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$/i.exec(cleaned);
    if (sshMatch) {
      cleaned = sshMatch[1];
    }
  }
  if (!REPO_PATTERN.test(cleaned)) return null;
  return cleaned;
}

function sanitizeBranch(raw: unknown): string {
  if (typeof raw !== 'string') return 'main';
  const cleaned = raw.trim();
  if (
    !cleaned ||
    cleaned.length > 80 ||
    cleaned.startsWith('-') ||
    cleaned.includes('..') ||
    !BRANCH_PATTERN.test(cleaned)
  ) {
    return 'main';
  }
  return cleaned;
}

function sanitizeSha(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().toLowerCase();
  return SHA_PATTERN.test(cleaned) ? cleaned : null;
}

function readJsonFileSafe(filePath: string): BuildMetadata | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      return parsed as BuildMetadata;
    }
  } catch {
    // ignore malformed metadata
  }
  return null;
}

function hashDependencyManifests(dir: string): string {
  const hash = crypto.createHash('sha256');
  for (const name of ['package.json', 'package-lock.json']) {
    const filePath = path.join(dir, name);
    if (fs.existsSync(filePath)) {
      hash.update(name);
      hash.update(fs.readFileSync(filePath));
    }
  }
  return hash.digest('hex');
}

export class SelfUpdaterController {
  private readonly appDir: string;
  private readonly dataDir: string;
  private readonly liveAppDir: string;
  private readonly supported: boolean;
  private readonly onLog: (category: ActivityLogCategory, action: string, details: string) => void;

  private repo: string | null = null;
  private branch = 'main';
  private currentCommit: string | null = null;
  private latestCommit: string | null = null;
  private latestMessage: string | null = null;
  private latestDate: string | null = null;
  private latestAuthor: string | null = null;
  private stage: AppUpdateStage = 'idle';
  private stageMessage: string | null = null;
  private lastCheckedAt: number | null = null;
  private lastError: string | null = null;
  private lastEtag: string | null = null;
  private isLiveOverride = false;
  private updateInProgress = false;
  private checkTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: SelfUpdaterOptions) {
    this.appDir = path.resolve(options.appDir);
    this.dataDir = path.resolve(options.dataDir);
    this.liveAppDir = path.resolve(this.dataDir, 'live-app');
    this.supported = options.supported;
    this.onLog = options.onLog;

    this.detectLocalMetadataSync();
  }

  private detectLocalMetadataSync(): void {
    const updateMeta = readJsonFileSafe(path.join(this.appDir, '.eave-update.json'));
    const buildMeta = readJsonFileSafe(path.join(this.appDir, '.eave-build.json'));
    const baseBuildMeta = readJsonFileSafe('/app/.eave-build.json');

    this.isLiveOverride =
      this.appDir === this.liveAppDir || Boolean(updateMeta && updateMeta.installedAt);

    this.repo =
      sanitizeRepo(process.env.EAVE_UPDATE_REPO) ||
      sanitizeRepo(updateMeta?.repo) ||
      sanitizeRepo(buildMeta?.repo) ||
      sanitizeRepo(baseBuildMeta?.repo) ||
      null;

    this.branch = sanitizeBranch(
      process.env.EAVE_UPDATE_BRANCH ||
        updateMeta?.branch ||
        buildMeta?.branch ||
        baseBuildMeta?.branch ||
        'main'
    );

    this.currentCommit =
      sanitizeSha(updateMeta?.commit) ||
      sanitizeSha(buildMeta?.commit) ||
      sanitizeSha(process.env.EAVE_BUILD_COMMIT) ||
      null;
  }

  private async hydrateFromLocalGitIfNeeded(): Promise<void> {
    if (this.repo && this.currentCommit) return;
    const gitDir = path.join(this.appDir, '.git');
    if (!fs.existsSync(gitDir)) return;

    try {
      if (!this.repo) {
        const { stdout } = await execFileAsync(
          'git',
          ['config', '--get', 'remote.origin.url'],
          { cwd: this.appDir, timeout: 4000 }
        );
        const parsed = sanitizeRepo(stdout);
        if (parsed) this.repo = parsed;
      }
      if (!this.currentCommit) {
        const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], {
          cwd: this.appDir,
          timeout: 4000,
        });
        const sha = sanitizeSha(stdout);
        if (sha) this.currentCommit = sha;
      }
      if (!process.env.EAVE_UPDATE_BRANCH) {
        const { stdout } = await execFileAsync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
          cwd: this.appDir,
          timeout: 4000,
        });
        const trimmed = stdout.trim();
        if (trimmed && trimmed !== 'HEAD') {
          this.branch = sanitizeBranch(trimmed);
        }
      }
    } catch {
      // git not present or not a git checkout — rely on metadata/env
    }
  }

  public startPeriodicChecks(intervalMs = 15 * 60 * 1000): void {
    if (!this.supported) return;
    setTimeout(() => {
      void this.checkForUpdates().catch(() => {});
    }, 12000);
    if (this.checkTimer) clearInterval(this.checkTimer);
    this.checkTimer = setInterval(() => {
      if (!this.updateInProgress) {
        void this.checkForUpdates().catch(() => {});
      }
    }, intervalMs);
  }

  public stop(): void {
    if (this.checkTimer) {
      clearInterval(this.checkTimer);
      this.checkTimer = null;
    }
  }

  public isUpdateAvailable(): boolean {
    if (!this.supported || !this.repo || !this.latestCommit) return false;
    if (!this.currentCommit) return false;
    return !this.latestCommit.toLowerCase().startsWith(this.currentCommit.toLowerCase()) &&
      !this.currentCommit.toLowerCase().startsWith(this.latestCommit.toLowerCase());
  }

  public getStatus(): AppUpdateStatus {
    const updateAvailable = this.isUpdateAvailable();
    const commitUrl =
      this.repo && this.latestCommit
        ? `https://github.com/${this.repo}/commit/${this.latestCommit}`
        : null;

    return {
      supported: this.supported,
      configured: Boolean(this.repo),
      repo: this.repo,
      branch: this.branch,
      currentCommit: this.currentCommit,
      currentCommitShort: this.currentCommit ? this.currentCommit.slice(0, 7) : null,
      latestCommit: this.latestCommit,
      latestCommitShort: this.latestCommit ? this.latestCommit.slice(0, 7) : null,
      latestMessage: this.latestMessage,
      latestDate: this.latestDate,
      latestAuthor: this.latestAuthor,
      commitUrl,
      updateAvailable,
      stage: this.stage,
      stageMessage: this.stageMessage,
      lastCheckedAt: this.lastCheckedAt,
      error: this.lastError,
      isLiveOverride: this.isLiveOverride,
    };
  }

  public async checkForUpdates(): Promise<AppUpdateStatus> {
    await this.hydrateFromLocalGitIfNeeded();

    if (!this.supported) {
      return this.getStatus();
    }
    if (!this.repo) {
      this.lastError = null;
      return this.getStatus();
    }
    if (this.updateInProgress) {
      return this.getStatus();
    }

    const prevStage = this.stage;
    this.stage = 'checking';
    this.stageMessage = 'Checking GitHub for updates…';
    this.lastError = null;

    try {
      const headers: Record<string, string> = {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'Eave-Studio-Updater',
      };
      if (this.lastEtag && this.latestCommit) {
        headers['If-None-Match'] = this.lastEtag;
      }

      const apiUrl = `https://api.github.com/repos/${this.repo}/commits/${encodeURIComponent(this.branch)}`;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10000);
      const res = await fetch(apiUrl, { headers, signal: controller.signal });
      clearTimeout(timeout);

      if (res.status === 304) {
        this.lastCheckedAt = Date.now();
        this.stage = 'idle';
        this.stageMessage = null;
        this.lastError = null;
        return this.getStatus();
      }

      if (!res.ok) {
        if (res.status === 403) {
          throw new Error('GitHub API rate limit reached. Please try again in a few minutes.');
        }
        if (res.status === 404) {
          throw new Error(`Could not find public repository ${this.repo} (branch ${this.branch}).`);
        }
        throw new Error(`GitHub check failed (HTTP ${res.status})`);
      }

      const etag = res.headers.get('etag');
      if (etag) this.lastEtag = etag;

      const data = (await res.json()) as {
        sha?: string;
        commit?: {
          message?: string;
          author?: { name?: string; date?: string };
          committer?: { date?: string };
        };
      };

      const sha = sanitizeSha(data?.sha);
      if (!sha) {
        throw new Error('Invalid commit response from GitHub.');
      }

      this.latestCommit = sha;
      const firstLine =
        typeof data?.commit?.message === 'string'
          ? data.commit.message.split(/\r?\n/)[0].trim().slice(0, 140)
          : null;
      this.latestMessage = firstLine || 'Latest commit';
      this.latestDate = data?.commit?.committer?.date || data?.commit?.author?.date || null;
      this.latestAuthor =
        typeof data?.commit?.author?.name === 'string'
          ? data.commit.author.name.slice(0, 60)
          : null;
      this.lastCheckedAt = Date.now();
      this.stage = 'idle';
      this.stageMessage = null;
      this.lastError = null;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.lastError = msg;
      this.stage = prevStage === 'checking' ? 'idle' : prevStage;
      this.stageMessage = null;
    }

    return this.getStatus();
  }

  public async applyUpdate(onBeforeRestart: () => Promise<void>): Promise<void> {
    await this.hydrateFromLocalGitIfNeeded();

    if (!this.supported) {
      throw new Error('Self-update is only available when running locally or in Docker.');
    }
    if (!this.repo) {
      throw new Error(
        'Update repository is not configured. Pull the latest GitHub Docker image or set EAVE_UPDATE_REPO=owner/repo.'
      );
    }
    if (this.updateInProgress) {
      throw new Error('An update is already in progress.');
    }

    this.updateInProgress = true;
    this.lastError = null;

    try {
      // Ensure git is installed before mutating anything
      try {
        await execFileAsync('git', ['--version'], { timeout: 5000 });
      } catch {
        throw new Error(
          'git is not installed in this container yet. Pull the latest Docker image once to enable in-app updates.'
        );
      }

      const isContainerSupervised =
        process.env.EAVE_SUPERVISED === '1' || fs.existsSync('/app/.eave-build.json');
      const targetDir = isContainerSupervised ? this.liveAppDir : this.appDir;

      // Strict path confinement check when writing to DATA_DIR/live-app
      if (isContainerSupervised && !targetDir.startsWith(this.dataDir + path.sep)) {
        throw new Error('Invalid update target directory.');
      }

      const repoHttpsUrl = `https://github.com/${this.repo}.git`;

      this.stage = 'downloading';
      this.stageMessage = `Downloading latest code from ${this.repo} (${this.branch})…`;

      const prevDepsHash = fs.existsSync(targetDir) ? hashDependencyManifests(targetDir) : '';
      const hasGitCheckout = fs.existsSync(path.join(targetDir, '.git'));

      if (isContainerSupervised) {
        fs.mkdirSync(this.dataDir, { recursive: true });
        if (!hasGitCheckout) {
          // Fresh shallow clone into staging then move atomically to live-app
          const stagingDir = path.resolve(this.dataDir, `.live-app-staging-${Date.now()}`);
          if (!stagingDir.startsWith(this.dataDir + path.sep)) {
            throw new Error('Invalid staging directory.');
          }
          try {
            fs.rmSync(stagingDir, { recursive: true, force: true });
            await execFileAsync(
              'git',
              [
                'clone',
                '--depth',
                '1',
                '--branch',
                this.branch,
                '--single-branch',
                repoHttpsUrl,
                stagingDir,
              ],
              { timeout: 120000, maxBuffer: 8 * 1024 * 1024 }
            );
            fs.rmSync(targetDir, { recursive: true, force: true });
            fs.renameSync(stagingDir, targetDir);
          } catch (cloneErr) {
            fs.rmSync(stagingDir, { recursive: true, force: true });
            throw cloneErr;
          }
        } else {
          await execFileAsync(
            'git',
            ['fetch', '--depth', '1', repoHttpsUrl, this.branch],
            { cwd: targetDir, timeout: 90000, maxBuffer: 8 * 1024 * 1024 }
          );
          await execFileAsync('git', ['reset', '--hard', 'FETCH_HEAD'], {
            cwd: targetDir,
            timeout: 30000,
          });
        }
      } else {
        // Local non-container git checkout: update safely via fast-forward pull
        if (!hasGitCheckout) {
          throw new Error('Current directory is not a Git repository.');
        }
        await execFileAsync(
          'git',
          ['fetch', '--depth', '1', repoHttpsUrl, this.branch],
          { cwd: targetDir, timeout: 90000, maxBuffer: 8 * 1024 * 1024 }
        );
        await execFileAsync('git', ['merge', '--ff-only', 'FETCH_HEAD'], {
          cwd: targetDir,
          timeout: 30000,
        });
      }

      const { stdout: newHeadRaw } = await execFileAsync('git', ['rev-parse', 'HEAD'], {
        cwd: targetDir,
        timeout: 10000,
      });
      const installedCommit = sanitizeSha(newHeadRaw) || this.latestCommit;

      const nextDepsHash = hashDependencyManifests(targetDir);
      const hasNodeModules = fs.existsSync(path.join(targetDir, 'node_modules'));
      const needsNpmInstall = !hasNodeModules || prevDepsHash !== nextDepsHash;

      if (needsNpmInstall) {
        this.stage = 'installing';
        this.stageMessage = 'Installing updated dependencies…';
        await execFileAsync('npm', ['install', '--legacy-peer-deps', '--no-audit', '--no-fund'], {
          cwd: targetDir,
          timeout: 240000,
          maxBuffer: 16 * 1024 * 1024,
          env: {
            ...process.env,
            NODE_ENV: 'development',
          },
        });
      }

      this.stage = 'building';
      this.stageMessage = 'Compiling updated web interface…';
      await execFileAsync('npm', ['run', 'build'], {
        cwd: targetDir,
        timeout: 180000,
        maxBuffer: 16 * 1024 * 1024,
      });

      const distIndex = path.join(targetDir, 'dist', 'index.html');
      if (!fs.existsSync(distIndex)) {
        throw new Error('Build completed but dist/index.html was not generated.');
      }

      // Record installed update metadata so supervisor boots this version & UI shows updated SHA
      const updateMetaPath = path.join(targetDir, '.eave-update.json');
      fs.writeFileSync(
        updateMetaPath,
        JSON.stringify(
          {
            repo: this.repo,
            branch: this.branch,
            commit: installedCommit,
            installedAt: Date.now(),
          },
          null,
          2
        ),
        'utf8'
      );

      this.stage = 'restarting';
      this.stageMessage = 'Reloading Eave Studio with the latest update…';
      this.onLog(
        'system',
        'Installed App Update',
        `Updated ${this.repo} (${this.branch}) to ${installedCommit?.slice(0, 7) || 'latest'}${
          needsNpmInstall ? ' (installed dependencies)' : ' (fast build)'
        }`
      );

      // Give HTTP polling clients a short beat to observe "restarting" before clean shutdown
      setTimeout(() => {
        void (async () => {
          try {
            await onBeforeRestart();
          } catch {
            // ignore shutdown hook errors
          }
          process.exit(UPDATE_RESTART_EXIT_CODE);
        })();
      }, 650);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.stage = 'error';
      this.stageMessage = null;
      this.lastError = msg;
      this.updateInProgress = false;
      this.onLog('error', 'App Update Failed', msg);
    }
  }
}
