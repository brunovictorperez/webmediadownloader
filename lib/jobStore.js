import crypto from 'node:crypto';
import EventEmitter from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';

const JOB_TTL_MS = 20 * 60 * 1000;
const CLEANUP_INTERVAL_MS = 5 * 60 * 1000;

/**
 * Removes a file or directory with short retries on Windows EBUSY/EPERM locks.
 * @param {string} targetPath
 */
export async function safeRemove(targetPath) {
  if (!targetPath) return;
  const maxAttempts = 5;
  for (let i = 0; i < maxAttempts; i++) {
    try {
      await fs.rm(targetPath, { recursive: true, force: true });
      return;
    } catch (err) {
      if (i === maxAttempts - 1) return;
      if (err && (err.code === 'EBUSY' || err.code === 'EPERM' || err.code === 'ENOTEMPTY')) {
        await new Promise((r) => setTimeout(r, 200 * (i + 1)));
      } else {
        return;
      }
    }
  }
}

/**
 * Terminates a child process and its descendants reliably on Windows and POSIX.
 * @param {import('node:child_process').ChildProcess | null} child
 */
export function terminateProcessTree(child) {
  if (!child || !child.pid) return;
  try {
    child.kill('SIGTERM');
  } catch {
    // Ignore
  }

  if (process.platform === 'win32') {
    try {
      const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        shell: false,
        windowsHide: true,
        stdio: 'ignore'
      });
      killer.unref();
    } catch {
      // Ignore
    }
  } else {
    setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Ignore
      }
    }, 800).unref();
  }
}

/**
 * In-memory job store with SSE event emitters and automatic temp directory cleanup.
 */
export class JobStore {
  /**
   * @param {string} baseTmpDir
   */
  constructor(baseTmpDir) {
    this.baseTmpDir = baseTmpDir;
    /** @type {Map<string, any>} */
    this.jobs = new Map();
    this._cleanupTimer = null;
  }

  async init() {
    await fs.mkdir(this.baseTmpDir, { recursive: true });
    // Clean up any stale directories left over from previous runs
    try {
      const entries = await fs.readdir(this.baseTmpDir, { withFileTypes: true });
      await Promise.all(
        entries.map((entry) => safeRemove(path.join(this.baseTmpDir, entry.name)))
      );
    } catch {
      // Ignore startup cleanup errors
    }

    this._cleanupTimer = setInterval(() => {
      this.cleanupExpired().catch(() => {});
    }, CLEANUP_INTERVAL_MS);
    this._cleanupTimer.unref();
  }

  /**
   * @returns {Promise<any>}
   */
  async createJob() {
    const id = crypto.randomUUID();
    const dir = path.join(this.baseTmpDir, id);
    await fs.mkdir(dir, { recursive: true });

    const now = Date.now();
    const job = {
      id,
      status: 'queued',
      phase: 'queued',
      percent: 0,
      speed: '',
      eta: '',
      message: 'Na fila...',
      result: null,
      error: null,
      cancelled: false,
      dir,
      childProcess: null,
      createdAt: now,
      updatedAt: now,
      emitter: new EventEmitter()
    };
    job.emitter.setMaxListeners(25);
    this.jobs.set(id, job);
    return job;
  }

  getJob(id) {
    return this.jobs.get(id) || null;
  }

  /**
   * Returns a JSON-safe snapshot of the job without internal handles.
   * @param {any} job
   */
  serializeJob(job) {
    if (!job) return null;
    const { childProcess, emitter, dir, ...safe } = job;
    if (safe.result) {
      const { filePath, ...safeResult } = safe.result;
      safe.result = safeResult;
    }
    return safe;
  }

  updateJob(id, patch) {
    const job = this.jobs.get(id);
    if (!job) return null;
    Object.assign(job, patch, { updatedAt: Date.now() });
    return job;
  }

  emitEvent(id, eventName, data) {
    const job = this.jobs.get(id);
    if (!job) return;
    job.emitter.emit('sse', { event: eventName, data });
  }

  async cancelJob(id) {
    const job = this.jobs.get(id);
    if (!job) return null;
    if (job.status === 'done' || job.status === 'error' || job.status === 'cancelled') {
      return job;
    }
    job.cancelled = true;
    if (job.childProcess) {
      terminateProcessTree(job.childProcess);
      job.childProcess = null;
    }
    this.updateJob(id, {
      status: 'cancelled',
      phase: 'cancelled',
      message: 'Download cancelado pelo usuário.',
      error: 'Download cancelado.'
    });
    this.emitEvent(id, 'cancelled', this.serializeJob(job));
    await safeRemove(job.dir);
    return job;
  }

  async cleanupExpired() {
    const now = Date.now();
    for (const [id, job] of this.jobs.entries()) {
      const isTerminal = job.status === 'done' || job.status === 'error' || job.status === 'cancelled';
      if (isTerminal && now - job.updatedAt > JOB_TTL_MS) {
        this.jobs.delete(id);
        await safeRemove(job.dir);
      }
    }
  }
}
