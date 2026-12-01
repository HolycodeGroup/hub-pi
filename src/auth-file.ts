// HH-609 — writes one provider's API-key credential into Pi's auth.json (`~/.pi/agent/auth.json`,
// readable by the developer only). With a keychain the credential is the `!command` that reads the key
// from it; without one it is the key itself (Pi's own file, as /login would store it). Pi locks the
// file with a `<file>.lock` directory (proper-lockfile) and re-reads it when it changes, so the write
// takes the same lock and replaces the file atomically; every other provider's entry is kept.
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const LOCK_WAIT_MS = 5_000;
const LOCK_RETRY_MS = 25;
/** Pi's own stale limit (proper-lockfile `stale: 30_000`): an older lock was left by a crashed process. */
const LOCK_STALE_MS = 30_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function lock(file: string, now: () => number): Promise<string> {
  const dir = `${file}.lock`;
  const deadline = now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      mkdirSync(dir);
      return dir;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const held = statSync(dir, { throwIfNoEntry: false });
      if (held === undefined) continue; // released between the two calls
      if (now() - held.mtimeMs > LOCK_STALE_MS) rmdirSync(dir);
      else if (now() > deadline) throw new Error("Pi's credential file is locked by another Pi process — try again.");
      else await sleep(LOCK_RETRY_MS);
    }
  }
}

/** Sets `provider`'s API-key credential in `<agentDir>/auth.json`. Throws when the file stays locked. */
export async function writeAuthKey(agentDir: string, provider: string, key: string, now: () => number = Date.now): Promise<void> {
  mkdirSync(agentDir, { recursive: true, mode: 0o700 });
  const named = path.join(agentDir, 'auth.json');
  if (!existsSync(named)) writeFileSync(named, '{}', { mode: 0o600 });
  // Pi locks the resolved file, so a symlinked auth.json shares one lock.
  const file = realpathSync(named);
  const held = await lock(file, now);
  try {
    let current: Record<string, unknown> = {};
    try {
      current = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    } catch {
      // An unreadable file is replaced by one holding this credential, as Pi's /login would.
    }
    const temporary = `${file}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify({ ...current, [provider]: { type: 'api_key', key } }, null, 2), { mode: 0o600 });
    renameSync(temporary, file);
  } finally {
    rmdirSync(held);
  }
}
