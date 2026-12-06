// Job store in one JSON file (survives restarts, so delivery can still be marked). One process per file.
import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import type { BondJob, BondJobStore } from '@agent402-dev/pay-server/bond';

export function fileBondStore(path: string): BondJobStore {
  let jobs: Record<string, BondJob> | null = null;
  const leases = new Map<string, number>();
  const load = () => {
    if (!jobs) jobs = existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as { jobs: Record<string, BondJob> }).jobs : {};
    return jobs;
  };
  const save = () => {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    // Unpredictable name, created exclusively ('wx' fails if anything, including a symlink, is already there),
    // owner-only, flushed, then renamed over the store in one step
    const tmp = `${path}.${randomBytes(8).toString('hex')}.tmp`;
    const fd = openSync(tmp, 'wx', 0o600);
    try { writeSync(fd, JSON.stringify({ version: 1, jobs: load() }, null, 1)); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(tmp, path);
  };
  return {
    async get(d) { return load()[d]; },
    async put(j) { load()[j.deal] = j; save(); },
    async list() { return Object.values(load()); },
    async delete(d) { delete load()[d]; save(); },
    async lock(d, ms) { const now = Date.now(); if ((leases.get(d) ?? 0) > now) return false; leases.set(d, now + ms); return true; },
    async unlock(d) { leases.delete(d); },
  };
}
