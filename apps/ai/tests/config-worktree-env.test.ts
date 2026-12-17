/**
 * C-19-f2: a git worktree has no root .env (it is git-ignored), so dev servers started there ran
 * with no gateway key. resolveDotenvPath falls back to the main checkout's root .env, while a
 * worktree's own .env still wins. Fake layouts in temp dirs only; the real .env is never read.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveDotenvPath } from '../src/config.ts';

describe('resolveDotenvPath (C-19-f2)', () => {
  let root: string;
  let main: string;
  let worktree: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'bob-env-'));
    main = join(root, 'main');
    worktree = join(main, '.claude', 'worktrees', 'x');
    const gitdir = join(main, '.git', 'worktrees', 'x');
    mkdirSync(gitdir, { recursive: true });
    mkdirSync(worktree, { recursive: true });
    writeFileSync(join(gitdir, 'commondir'), '../..\n');
    writeFileSync(join(worktree, '.git'), `gitdir: ${gitdir.replaceAll('\\', '/')}\n`);
    writeFileSync(join(main, '.env'), 'AI_GATEWAY_API_KEY=fake-main-key\n');
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("loads the main checkout's .env when a worktree has none", () => {
    expect(resolveDotenvPath(join(worktree, '.env'))).toBe(join(main, '.env'));
  });

  it("prefers the worktree's own .env when it exists", () => {
    writeFileSync(join(worktree, '.env'), 'AI_GATEWAY_API_KEY=fake-local-key\n');
    expect(resolveDotenvPath(join(worktree, '.env'))).toBe(join(worktree, '.env'));
  });

  it('falls back to the gitdir parent when the worktree gitdir has no commondir file', () => {
    rmSync(join(main, '.git', 'worktrees', 'x', 'commondir'));
    expect(resolveDotenvPath(join(worktree, '.env'))).toBe(join(main, '.env'));
  });

  it('resolves a relative gitdir against the worktree folder, not the working directory', () => {
    writeFileSync(join(worktree, '.git'), 'gitdir: ../../../.git/worktrees/x\n');
    const elsewhere = join(root, 'elsewhere');
    mkdirSync(elsewhere);
    const cwd = process.cwd();
    process.chdir(elsewhere);
    try {
      expect(resolveDotenvPath(join(worktree, '.env'))).toBe(join(main, '.env'));
    } finally {
      process.chdir(cwd);
    }
  });

  it('keeps the given path when the .git file has no gitdir line', () => {
    writeFileSync(join(worktree, '.git'), 'not a gitdir pointer\n');
    expect(resolveDotenvPath(join(worktree, '.env'))).toBe(join(worktree, '.env'));
  });

  it('keeps the given path when .git is a directory (a plain checkout)', () => {
    rmSync(join(worktree, '.git'));
    mkdirSync(join(worktree, '.git'));
    expect(resolveDotenvPath(join(worktree, '.env'))).toBe(join(worktree, '.env'));
  });

  it('keeps the given path in a plain checkout with no .env', () => {
    expect(resolveDotenvPath(join(main, 'missing', '.env'))).toBe(join(main, 'missing', '.env'));
  });
});
