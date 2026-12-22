import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  ACCESS_KEYS,
  CLAUDE_TOOLS,
  REQUIRED_ROLES,
  REQUIRED_SKILLS,
  buildClaudeAgent,
  buildExpected,
  buildOpenCodeAgent,
  checkCodingAgents,
  pathExistsIn,
  pathsInText,
  permissionAllowed,
  permissionEffect,
  privatePathErrors,
  referenceErrors,
  splitFrontmatter,
  validateClaudeAgent,
  validateOpenCodeAgent,
  validateRoleSource,
  validateSkillSource,
} from './check-coding-agents.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

describe('coding-agent definitions', () => {
  it('the repository definitions pass every check', () => {
    expect(checkCodingAgents()).toEqual([]);
  });

  it('both tools have every required role, generated from one source', () => {
    const { expected, errors } = buildExpected(ROOT);
    expect(errors).toEqual([]);
    for (const role of REQUIRED_ROLES) {
      for (const path of [`.claude/agents/${role}.md`, `.opencode/agents/${role}.md`]) {
        expect(path in expected, path).toBe(true);
        expect(readFileSync(resolve(ROOT, path), 'utf8'), path).toBe(expected[path]);
      }
    }
    for (const skill of REQUIRED_SKILLS) {
      for (const path of [`.claude/skills/${skill}/SKILL.md`, `.opencode/skills/${skill}/SKILL.md`]) {
        expect(path in expected, path).toBe(true);
        expect(readFileSync(resolve(ROOT, path), 'utf8'), path).toBe(expected[path]);
      }
    }
  });

  it('a read-only reviewer cannot edit or run a shell in either tool', () => {
    const { expected } = buildExpected(ROOT);
    const claude = splitFrontmatter(expected['.claude/agents/reviewer.md']);
    expect(claude).not.toBeNull();
    const tools = claude.data.tools.split(',').map((tool) => tool.trim());
    for (const tool of ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash']) expect(tools).not.toContain(tool);
    expect(tools).toContain('Read');

    const opencode = splitFrontmatter(expected['.opencode/agents/reviewer.md']);
    expect(opencode).not.toBeNull();
    expect(opencode.data.mode).toBe('subagent');
    expect(permissionAllowed(opencode.data.permissions, 'edit')).toBe(false);
    expect(permissionAllowed(opencode.data.permissions, 'shell')).toBe(false);
    expect(permissionAllowed(opencode.data.permissions, 'read')).toBe(true);
  });

  it('every role denies real env files after the read allow and allows only the template', () => {
    const { expected } = buildExpected(ROOT);
    for (const role of REQUIRED_ROLES) {
      const permissions = splitFrontmatter(expected[`.opencode/agents/${role}.md`]).data.permissions;
      const allowIndex = permissions.findIndex((rule) => rule.action === 'read' && rule.resource === '*' && rule.effect === 'allow');
      const envDeny = permissions.findIndex((rule) => rule.action === 'read' && rule.resource === '*.env' && rule.effect === 'deny');
      const envAllDeny = permissions.findIndex((rule) => rule.action === 'read' && rule.resource === '*.env.*' && rule.effect === 'deny');
      const templateAllow = permissions.findIndex((rule) => rule.action === 'read' && rule.resource === '*.env.example' && rule.effect === 'allow');
      expect(allowIndex, role).toBeGreaterThanOrEqual(0);
      expect(envDeny, role).toBeGreaterThan(allowIndex);
      expect(envAllDeny, role).toBeGreaterThan(allowIndex);
      expect(templateAllow, role).toBeGreaterThan(allowIndex);
      expect(templateAllow, role).toBeGreaterThan(envAllDeny);
      expect(permissionEffect(permissions, 'read', '.env'), `${role} .env`).toBe('deny');
      expect(permissionEffect(permissions, 'read', 'apps/api/.env'), `${role} nested .env`).toBe('deny');
      expect(permissionEffect(permissions, 'read', '.env.local'), `${role} .env.local`).toBe('deny');
      expect(permissionEffect(permissions, 'read', '.env.example'), `${role} .env.example`).toBe('allow');
      expect(permissionEffect(permissions, 'read', 'AGENTS.md'), `${role} source`).toBe('allow');
    }
  });

  it('the builder can edit and the verifier can run checks but not edit', () => {
    const builder = { name: 'builder', description: 'Builds', access: 'edit', body: 'Body.' };
    const builderTools = splitFrontmatter(buildClaudeAgent(builder)).data.tools;
    expect(builderTools).toContain('Edit');
    expect(builderTools).toContain('Bash');
    expect(permissionAllowed(splitFrontmatter(buildOpenCodeAgent(builder)).data.permissions, 'edit')).toBe(true);

    const verifier = { name: 'verifier', description: 'Verifies', access: 'verify', body: 'Body.' };
    const verifierTools = splitFrontmatter(buildClaudeAgent(verifier)).data.tools;
    expect(verifierTools).toContain('Bash');
    expect(verifierTools).not.toContain('Edit');
    const verifierPermissions = splitFrontmatter(buildOpenCodeAgent(verifier)).data.permissions;
    expect(permissionAllowed(verifierPermissions, 'shell')).toBe(true);
    expect(permissionAllowed(verifierPermissions, 'edit')).toBe(false);
  });

  it('rejects a read-only agent file that grants edit or shell access', () => {
    const claude = '---\nname: reviewer\ndescription: "Reviews"\ntools: Read, Edit, Bash\n---\n\nReview.\n';
    expect(validateClaudeAgent(claude, 'reviewer', 'read-only').join('\n')).toContain('cannot have tool Edit');
    const opencode = '---\ndescription: "Reviews"\nmode: subagent\npermissions:\n  - action: "*"\n    resource: "*"\n    effect: deny\n  - action: edit\n    resource: "*"\n    effect: allow\n---\n\nReview.\n';
    expect(validateOpenCodeAgent(opencode, 'reviewer', 'read-only').join('\n')).toContain('cannot allow edit');
  });

  it('validates role and skill source frontmatter', () => {
    expect(ACCESS_KEYS).toEqual(['read-only', 'edit', 'verify']);
    expect(CLAUDE_TOOLS['read-only']).not.toContain('Bash');
    const good = '---\nname: reviewer\ndescription: "Reviews changes"\naccess: read-only\n---\n\nReview.\n';
    expect(validateRoleSource('reviewer', good).errors).toEqual([]);
    expect(validateRoleSource('reviewer', good.replace('read-only', 'admin')).errors.join('\n')).toContain('access must be');
    expect(validateRoleSource('reviewer', good.replace('"Reviews changes"', '')).errors.join('\n')).toContain('description is required');
    expect(validateRoleSource('reviewer', good.replace('name: reviewer', 'name: other')).errors.join('\n')).toContain('name must match');
    expect(validateRoleSource('reviewer', 'no frontmatter').errors.join('\n')).toContain('malformed frontmatter');

    const skill = '---\nname: evals\ndescription: "Use when measuring"\n---\n\nRun the evals.\n';
    expect(validateSkillSource('evals', skill).errors).toEqual([]);
    expect(validateSkillSource('evals', skill.replace('name: evals', 'name: other')).errors.join('\n')).toContain('name must match');
    expect(validateSkillSource('Not_Valid', skill).errors.join('\n')).toContain('lowercase kebab-case');
    expect(splitFrontmatter('---\nname: [broken\n---\nbody')).toBeNull();
  });

  it('only accepts real npm scripts, workspaces and repository paths', () => {
    const scripts = { root: { 'test:unit': 'vitest', 'check:agents': 'node x' }, workspaces: new Map([['@bob/ai', { test: 'tsc' }]]) };
    const files = ['AGENTS.md', 'scripts/check-coding-agents.mjs', 'apps/ai/package.json'];
    const ok = 'Run `npm run test:unit` and `npm test --workspace @bob/ai`. Read `AGENTS.md` and `scripts/check-coding-agents.mjs`.';
    expect(referenceErrors('doc.md', ok, files, scripts)).toEqual([]);
    const bad = 'Run `npm run nope` and `npm test --workspace @bob/missing`. Read `docs/missing.md` at `npm run check:agents`.';
    const errors = referenceErrors('doc.md', bad, files, scripts).join('\n');
    expect(errors).toContain('npm script "nope" does not exist');
    expect(errors).toContain('workspace "@bob/missing" does not exist');
    expect(errors).toContain('path "docs/missing.md" does not exist');
    expect(errors).not.toContain('check:agents');
    expect(pathsInText('See `apps/ai/package.json:12`.')).toEqual([{ path: 'apps/ai/package.json', line: 1 }]);
    expect(pathExistsIn('folder/', ['folder/a.md'])).toBe(true);
    expect(pathExistsIn('folder/missing.md', ['folder/a.md'])).toBe(false);
    expect(pathExistsIn('package.json', ['apps/ai/package.json'])).toBe(true);
  });

  it('rejects private local paths, private settings paths and email addresses', () => {
    const windowsPath = `${'C'}:${'\\'}Users${'\\'}demo`;
    const homePath = `/${'Users'}/demo/project`;
    const settingsPath = `~/${'.claude'}/settings.local.json`;
    const email = `person${'@'}example.org`;
    for (const text of [windowsPath, homePath, settingsPath, email]) {
      expect(privatePathErrors('doc.md', text).length, text).toBeGreaterThan(0);
    }
    expect(privatePathErrors('doc.md', 'Run `npm run test:unit` on `apps/api` with the `planner` agent.')).toEqual([]);
  });
});
