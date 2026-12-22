#!/usr/bin/env node
/**
 * Coding-agent definitions check.
 *
 * `agents/roles/` and `agents/skills/` are the single source of truth for the
 * sub-agents and domain skills that Claude Code and OpenCode load. This script
 * generates the tool-specific files (`.claude/agents`, `.claude/skills`,
 * `.opencode/agents`, `.opencode/skills`) and, with `--write`, updates them.
 *
 * The check (run by `npm run validate`) fails when:
 *   - a required role or skill is missing from the source of truth;
 *   - either tool's copy is missing, out of date or has an unexpected file;
 *   - frontmatter is invalid or grants a read-only role edit or shell access;
 *   - a referenced `npm` script or repository path does not exist;
 *   - a private path or email address appears in a definition or the guide.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export const SOURCE_ROLES = 'agents/roles';
export const SOURCE_SKILLS = 'agents/skills';
export const CLAUDE_AGENTS = '.claude/agents';
export const CLAUDE_SKILLS = '.claude/skills';
export const OPENCODE_AGENTS = '.opencode/agents';
export const OPENCODE_SKILLS = '.opencode/skills';
export const GUIDE = 'apps/docs/src/content/docs/guides/coding-agents.md';
export const ASTRO_CONFIG = 'apps/docs/astro.config.mjs';

export const REQUIRED_ROLES = ['planner', 'builder', 'reviewer', 'verifier'];
export const REQUIRED_SKILLS = ['device-wire-contract', 'migrations-and-rls', 'evals', 'ui'];

export const ACCESS_KEYS = ['read-only', 'edit', 'verify'];

/** Claude Code tools per access level. Read-only and verify never get file-edit tools. */
export const CLAUDE_TOOLS = {
  'read-only': ['Read', 'Grep', 'Glob', 'Skill'],
  edit: ['Read', 'Grep', 'Glob', 'Edit', 'Write', 'Bash', 'Skill'],
  verify: ['Read', 'Grep', 'Glob', 'Bash', 'Skill'],
};

/** OpenCode permissions per access level. Rules are checked in order; the last match wins. */
export const OPENCODE_PERMISSIONS = {
  'read-only': ['read', 'glob', 'grep', 'skill'],
  edit: ['read', 'glob', 'grep', 'edit', 'shell', 'skill'],
  verify: ['read', 'glob', 'grep', 'shell', 'skill'],
};

const EDIT_TOOLS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'];
const PATH_EXT = 'ts|tsx|mjs|cjs|js|jsx|json|jsonc|md|mdx|h|hpp|cpp|c|yml|yaml|toml|sql|ini|sh|css|html|txt|example';
const PATH_RE = new RegExp(`^(?:[\\w@.~-]+/)*[\\w@.~-]+\\.(?:${PATH_EXT})$|^(?:[\\w@.~-]+/)+$`, 'u');
const SKILL_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const ROLE_NAME_RE = /^[a-z][a-z0-9-]*$/u;

/** Splits `---` YAML frontmatter from the Markdown body. Returns null when malformed. */
export function splitFrontmatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/u.exec(text);
  if (!match) return null;
  try {
    const data = parseYaml(match[1]);
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    return { data, body: match[2] };
  } catch {
    return null;
  }
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

/** Validates one canonical role file. Returns its parsed role and any errors. */
export function validateRoleSource(name, text) {
  const errors = [];
  const parsed = splitFrontmatter(text);
  if (!parsed) return { role: null, errors: [`${SOURCE_ROLES}/${name}.md: missing or malformed frontmatter`] };
  const { data, body } = parsed;
  const keys = Object.keys(data).sort();
  if (keys.join(',') !== 'access,description,name') {
    errors.push(`${SOURCE_ROLES}/${name}.md: frontmatter must have exactly name, description and access`);
  }
  if (data.name !== name || !ROLE_NAME_RE.test(String(data.name))) {
    errors.push(`${SOURCE_ROLES}/${name}.md: name must match the file name in kebab-case`);
  }
  if (!isNonEmptyString(data.description)) errors.push(`${SOURCE_ROLES}/${name}.md: description is required`);
  if (!ACCESS_KEYS.includes(data.access)) errors.push(`${SOURCE_ROLES}/${name}.md: access must be one of ${ACCESS_KEYS.join(', ')}`);
  if (!isNonEmptyString(body)) errors.push(`${SOURCE_ROLES}/${name}.md: body is empty`);
  const role = errors.length === 0
    ? { name: data.name, description: data.description.trim(), access: data.access, body: body.trim() }
    : null;
  return { role, errors };
}

/** Validates one canonical skill file. */
export function validateSkillSource(id, text) {
  const errors = [];
  if (!SKILL_ID_RE.test(id)) errors.push(`${SOURCE_SKILLS}/${id}/SKILL.md: skill directory must be lowercase kebab-case`);
  const parsed = splitFrontmatter(text);
  if (!parsed) return { errors: [...errors, `${SOURCE_SKILLS}/${id}/SKILL.md: missing or malformed frontmatter`] };
  const { data, body } = parsed;
  const keys = Object.keys(data).sort();
  if (keys.join(',') !== 'description,name') {
    errors.push(`${SOURCE_SKILLS}/${id}/SKILL.md: frontmatter must have exactly name and description`);
  }
  if (data.name !== id) errors.push(`${SOURCE_SKILLS}/${id}/SKILL.md: name must match the skill directory`);
  if (!isNonEmptyString(data.description)) errors.push(`${SOURCE_SKILLS}/${id}/SKILL.md: description is required`);
  if (!isNonEmptyString(body)) errors.push(`${SOURCE_SKILLS}/${id}/SKILL.md: body is empty`);
  return { errors };
}

/** The Claude Code agent file for a canonical role. */
export function buildClaudeAgent(role) {
  const tools = CLAUDE_TOOLS[role.access];
  return `---\nname: ${role.name}\ndescription: ${JSON.stringify(role.description)}\ntools: ${tools.join(', ')}\n---\n\n${role.body}\n`;
}

/** The OpenCode agent file for a canonical role. */
export function buildOpenCodeAgent(role) {
  const allowed = OPENCODE_PERMISSIONS[role.access];
  // Last match wins. After the read allow, deny real env files (OpenCode's built-in ask for them is cancelled by
  // `read * allow`), and allow only the committed template.
  const rules = [
    { action: '*', resource: '*', effect: 'deny' },
    ...allowed.map((action) => ({ action, resource: '*', effect: 'allow' })),
    { action: 'read', resource: '*.env', effect: 'deny' },
    { action: 'read', resource: '*.env.*', effect: 'deny' },
    { action: 'read', resource: '*.env.example', effect: 'allow' },
  ];
  const lines = rules.map((rule) => `  - action: ${JSON.stringify(rule.action)}\n    resource: ${JSON.stringify(rule.resource)}\n    effect: ${rule.effect}`);
  return `---\ndescription: ${JSON.stringify(role.description)}\nmode: subagent\npermissions:\n${lines.join('\n')}\n---\n\n${role.body}\n`;
}

/** True when a permission resource pattern matches a concrete resource path. */
function resourceMatches(pattern, resource) {
  if (pattern === '*' || pattern === resource) return true;
  if (!pattern.includes('*')) return false;
  const escaped = pattern.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/gu, '\\$&')).join('.*');
  return new RegExp(`^${escaped}$`, 'u').test(resource);
}

function toolList(tools) {
  if (typeof tools === 'string') return tools.split(',').map((tool) => tool.trim()).filter(Boolean);
  if (Array.isArray(tools)) return tools.filter((tool) => typeof tool === 'string');
  return [];
}

/** Validates a generated Claude Code agent file and its least-privilege tool list. */
export function validateClaudeAgent(text, expectedName, access) {
  const errors = [];
  const parsed = splitFrontmatter(text);
  if (!parsed) return [`${CLAUDE_AGENTS}/${expectedName}.md: malformed frontmatter`];
  const { data, body } = parsed;
  const keys = Object.keys(data).sort();
  if (keys.join(',') !== 'description,name,tools') {
    errors.push(`${CLAUDE_AGENTS}/${expectedName}.md: frontmatter must have exactly name, description and tools`);
  }
  if (data.name !== expectedName) errors.push(`${CLAUDE_AGENTS}/${expectedName}.md: name must be ${expectedName}`);
  if (!isNonEmptyString(data.description)) errors.push(`${CLAUDE_AGENTS}/${expectedName}.md: description is required`);
  const tools = toolList(data.tools);
  if (tools.length === 0) errors.push(`${CLAUDE_AGENTS}/${expectedName}.md: tools list is empty`);
  const forbidden = access === 'edit' ? [] : access === 'verify' ? EDIT_TOOLS : [...EDIT_TOOLS, 'Bash'];
  for (const tool of tools) {
    if (forbidden.includes(tool)) errors.push(`${CLAUDE_AGENTS}/${expectedName}.md: role access ${access} cannot have tool ${tool}`);
  }
  if (!isNonEmptyString(body)) errors.push(`${CLAUDE_AGENTS}/${expectedName}.md: body is empty`);
  return errors;
}

/** Effect of the last matching permission rule for `action` on `resource`. */
export function permissionEffect(permissions, action, resource = '*') {
  let effect = 'ask';
  for (const rule of permissions) {
    const actionMatches = rule.action === action || rule.action === '*';
    if (actionMatches && resourceMatches(rule.resource, resource)) effect = rule.effect;
  }
  return effect;
}

/** True when the last matching permission rule allows `action` on `resource`. */
export function permissionAllowed(permissions, action, resource = '*') {
  return permissionEffect(permissions, action, resource) === 'allow';
}

function validatePermissionRule(rule, expectedName) {
  const ruleKeys = rule && typeof rule === 'object' ? Object.keys(rule).sort().join(',') : '';
  const valid = ruleKeys === 'action,effect,resource'
    && isNonEmptyString(rule.action) && isNonEmptyString(rule.resource)
    && ['allow', 'ask', 'deny'].includes(rule.effect);
  return valid ? null : `${OPENCODE_AGENTS}/${expectedName}.md: invalid permission rule`;
}

function validateOpenCodeAccess(permissions, access, expectedName) {
  if (permissions.length === 0 || !permissions.every((rule) => rule && typeof rule === 'object')) return [];
  const errors = [];
  const editAllowed = permissionAllowed(permissions, 'edit')
    || permissionAllowed(permissions, 'write')
    || permissionAllowed(permissions, 'patch');
  if (access !== 'edit' && editAllowed) errors.push(`${OPENCODE_AGENTS}/${expectedName}.md: role access ${access} cannot allow edit`);
  if (access === 'read-only' && permissionAllowed(permissions, 'shell')) {
    errors.push(`${OPENCODE_AGENTS}/${expectedName}.md: role access read-only cannot allow shell`);
  }
  return errors;
}

/** Validates a generated OpenCode agent file and its least-privilege permissions. */
export function validateOpenCodeAgent(text, expectedName, access) {
  const errors = [];
  const parsed = splitFrontmatter(text);
  if (!parsed) return [`${OPENCODE_AGENTS}/${expectedName}.md: malformed frontmatter`];
  const { data, body } = parsed;
  const keys = Object.keys(data).sort();
  if (keys.join(',') !== 'description,mode,permissions') {
    errors.push(`${OPENCODE_AGENTS}/${expectedName}.md: frontmatter must have exactly description, mode and permissions`);
  }
  if (!isNonEmptyString(data.description)) errors.push(`${OPENCODE_AGENTS}/${expectedName}.md: description is required`);
  if (data.mode !== 'subagent') errors.push(`${OPENCODE_AGENTS}/${expectedName}.md: mode must be subagent`);
  const permissions = Array.isArray(data.permissions) ? data.permissions : [];
  if (permissions.length === 0) errors.push(`${OPENCODE_AGENTS}/${expectedName}.md: permissions must be a non-empty list`);
  for (const rule of permissions) {
    const problem = validatePermissionRule(rule, expectedName);
    if (problem) errors.push(problem);
  }
  errors.push(...validateOpenCodeAccess(permissions, access, expectedName));
  if (!isNonEmptyString(body)) errors.push(`${OPENCODE_AGENTS}/${expectedName}.md: body is empty`);
  return errors;
}

function expectedRoles(root, expected, errors) {
  const roleDir = join(root, SOURCE_ROLES);
  const roleFiles = existsSync(roleDir)
    ? readdirSync(roleDir).filter((file) => file.endsWith('.md')).sort()
    : [];
  const roleNames = roleFiles.map((file) => file.replace(/\.md$/u, ''));
  for (const required of REQUIRED_ROLES) {
    if (!roleNames.includes(required)) errors.push(`${SOURCE_ROLES}/${required}.md: required role is missing`);
  }
  for (const file of roleFiles) {
    const name = file.replace(/\.md$/u, '');
    const { role, errors: roleErrors } = validateRoleSource(name, readFileSync(join(roleDir, file), 'utf8'));
    errors.push(...roleErrors);
    if (!role) continue;
    const claudePath = `${CLAUDE_AGENTS}/${name}.md`;
    const opencodePath = `${OPENCODE_AGENTS}/${name}.md`;
    expected[claudePath] = buildClaudeAgent(role);
    expected[opencodePath] = buildOpenCodeAgent(role);
    errors.push(...validateClaudeAgent(expected[claudePath], name, role.access));
    errors.push(...validateOpenCodeAgent(expected[opencodePath], name, role.access));
  }
}

function expectedSkills(root, expected, errors) {
  const skillDir = join(root, SOURCE_SKILLS);
  const skillIds = existsSync(skillDir)
    ? readdirSync(skillDir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort()
    : [];
  for (const required of REQUIRED_SKILLS) {
    if (!skillIds.includes(required)) errors.push(`${SOURCE_SKILLS}/${required}/SKILL.md: required skill is missing`);
  }
  for (const id of skillIds) {
    const dir = join(skillDir, id);
    const files = walk(dir).map((file) => relative(dir, file).split(sep).join('/')).sort();
    if (!files.includes('SKILL.md')) {
      errors.push(`${SOURCE_SKILLS}/${id}/SKILL.md: skill entry file is missing`);
      continue;
    }
    errors.push(...validateSkillSource(id, readFileSync(join(dir, 'SKILL.md'), 'utf8')).errors);
    for (const rel of files) {
      const content = readFileSync(join(dir, rel), 'utf8');
      expected[`${CLAUDE_SKILLS}/${id}/${rel}`] = content;
      expected[`${OPENCODE_SKILLS}/${id}/${rel}`] = content;
    }
  }
}

/** All generated files (`path -> content`) derived from the canonical source of truth. */
export function buildExpected(root = ROOT) {
  const errors = [];
  const expected = {};
  expectedRoles(root, expected, errors);
  expectedSkills(root, expected, errors);
  return { expected, errors };
}

function walk(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

/** Lists candidate repository files from git, including untracked files that are not ignored. */
export function repoFiles(root = ROOT) {
  const listed = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return [...new Set(listed.split('\n').map((line) => line.trim()).filter(Boolean))];
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function addWorkspaceScripts(base, workspaces) {
  if (!existsSync(base)) return;
  for (const entry of readdirSync(base, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const pkgPath = join(base, entry.name, 'package.json');
    if (!existsSync(pkgPath)) continue;
    const pkg = readJson(pkgPath);
    if (pkg.name) workspaces.set(pkg.name, pkg.scripts ?? {});
  }
}

/** Scripts declared by the root package and each workspace package. */
export function packageScripts(root = ROOT) {
  const rootPkg = readJson(join(root, 'package.json'));
  const workspaces = new Map();
  for (const pattern of rootPkg.workspaces ?? []) {
    if (!pattern.startsWith('!')) addWorkspaceScripts(join(root, pattern.replace(/\/\*$/u, '')), workspaces);
  }
  return { root: rootPkg.scripts ?? {}, workspaces };
}

/** Backticked path-like spans of a Markdown text with their line numbers. */
export function pathsInText(text) {
  const found = [];
  text.split('\n').forEach((line, index) => {
    for (const match of line.matchAll(/`([^`\n]+)`/gu)) {
      const span = match[1].replace(/:\d+(?:-\d+)?$/u, '');
      if (!PATH_RE.test(span) || /^https?:/u.test(span) || span.includes('*') || span.includes('<') || span.includes('>')) continue;
      found.push({ path: span.replace(/^\.\//u, ''), line: index + 1 });
    }
  });
  return found;
}

/** True when a path-like reference exists in `files` (exact repo path, or folder prefix, or bare file name). */
export function pathExistsIn(path, files) {
  if (path.endsWith('/')) return files.some((file) => file.startsWith(path));
  if (path.includes('/')) return files.includes(path);
  return files.some((file) => file === path || file.endsWith(`/${path}`));
}

/** Missing npm scripts and paths referenced by a Markdown file. */
export function referenceErrors(file, text, files, scripts) {
  const errors = [];
  for (const match of text.matchAll(/\bnpm run ([a-z][\w:-]*)/gu)) {
    if (!(match[1] in scripts.root)) errors.push(`${file}: npm script "${match[1]}" does not exist`);
  }
  for (const match of text.matchAll(/\bnpm test --workspace ([^\s`]+)/gu)) {
    const name = match[1].replace(/[.,;)]+$/u, '');
    if (!scripts.workspaces.has(name)) errors.push(`${file}: workspace "${name}" does not exist`);
    else if (!('test' in scripts.workspaces.get(name))) errors.push(`${file}: workspace "${name}" has no test script`);
  }
  for (const { path, line } of pathsInText(text)) {
    if (!pathExistsIn(path, files)) errors.push(`${file}:${line}: path "${path}" does not exist`);
  }
  return errors;
}

/** Local paths, private agent settings and email addresses that must not appear in public files. */
export function privatePathErrors(file, text) {
  const errors = [];
  const rules = [
    { name: 'absolute Windows path', re: /[A-Za-z]:[\\/][\w.-]/u },
    { name: 'absolute user home path', re: /(?:^|[^\w])\/(?:Users|home)\/[\w.-]+/u },
    { name: 'private agent settings path', re: /~\/\.(?:claude|config|codex)/u },
    { name: 'email address', re: /\b[\w.+-]+@[\w-]+\.[\w.-]+\b/u },
  ];
  text.split('\n').forEach((line, index) => {
    for (const rule of rules) {
      if (rule.re.test(line)) errors.push(`${file}:${index + 1}: contains an ${rule.name}`);
    }
  });
  return errors;
}

function checkSync(root, expected, listed) {
  const errors = [];
  for (const [path, content] of Object.entries(expected)) {
    const full = join(root, path);
    if (!existsSync(full)) {
      errors.push(`${path}: missing; run npm run agents:sync`);
    } else if (readFileSync(full, 'utf8') !== content) {
      errors.push(`${path}: out of sync with the canonical source; run npm run agents:sync`);
    }
  }
  for (const file of listed) {
    const strayAgent = (file.startsWith(`${CLAUDE_AGENTS}/`) || file.startsWith(`${OPENCODE_AGENTS}/`)) && !(file in expected);
    const straySkill = [`${CLAUDE_SKILLS}/`, `${OPENCODE_SKILLS}/`].some((dir) => file.startsWith(dir)) && !(file in expected);
    if (strayAgent) errors.push(`${file}: unexpected agent file not generated from ${SOURCE_ROLES}`);
    if (straySkill) errors.push(`${file}: unexpected skill file not generated from ${SOURCE_SKILLS}`);
  }
  return errors;
}

function managedTexts(root) {
  const errors = [];
  const managed = new Map();
  const candidates = [
    ...REQUIRED_ROLES.map((role) => `${SOURCE_ROLES}/${role}.md`),
    ...REQUIRED_SKILLS.map((id) => `${SOURCE_SKILLS}/${id}/SKILL.md`),
    GUIDE,
  ];
  for (const path of candidates) {
    if (existsSync(join(root, path))) managed.set(path, readFileSync(join(root, path), 'utf8'));
    else errors.push(`${path}: required file is missing`);
  }
  for (const dir of [SOURCE_ROLES, SOURCE_SKILLS]) {
    for (const full of walk(join(root, dir))) {
      const rel = relative(root, full).split(sep).join('/');
      if (!managed.has(rel)) managed.set(rel, readFileSync(full, 'utf8'));
    }
  }
  return { managed, errors };
}

function checkReferences(root, managed, listed) {
  const errors = [];
  const scripts = packageScripts(root);
  for (const [path, text] of managed) {
    errors.push(...referenceErrors(path, text, listed, scripts));
    errors.push(...privatePathErrors(path, text));
  }
  const guide = managed.get(GUIDE);
  if (guide && !(guide.startsWith('---\n') && /^title:/mu.test(guide) && /^description:/mu.test(guide))) {
    errors.push(`${GUIDE}: guide needs frontmatter with title and description`);
  }
  const astroPath = join(root, ASTRO_CONFIG);
  if (existsSync(astroPath) && !/slug:\s*['"]guides\/coding-agents['"]/u.test(readFileSync(astroPath, 'utf8'))) {
    errors.push(`${ASTRO_CONFIG}: sidebar entry for guides/coding-agents is missing`);
  }
  return errors;
}

/** Generates the expected files, compares them with disk and checks references and safety. */
export function checkCodingAgents({ root = ROOT, files } = {}) {
  const { expected, errors: sourceErrors } = buildExpected(root);
  const listed = files ?? repoFiles(root);
  const { managed, errors: managedErrors } = managedTexts(root);
  const errors = [
    ...sourceErrors,
    ...managedErrors,
    ...checkSync(root, expected, listed),
    ...checkReferences(root, managed, listed),
  ];
  return [...new Set(errors)];
}

function writeExpected(root = ROOT) {
  const { expected, errors } = buildExpected(root);
  if (errors.length > 0) return { expected, errors };
  for (const [path, content] of Object.entries(expected)) {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, 'utf8');
  }
  return { expected, errors: [] };
}

function main(argv) {
  if (argv.includes('--write')) {
    const { expected, errors } = writeExpected(ROOT);
    if (errors.length > 0) {
      console.error(errors.join('\n'));
      process.exit(1);
    }
    console.log(`coding agents: synced ${Object.keys(expected).length} files`);
    return;
  }
  const errors = checkCodingAgents();
  if (errors.length > 0) {
    console.error(errors.join('\n'));
    console.error(`\n${errors.length} coding-agent definition problem(s). Edit ${SOURCE_ROLES}/ or ${SOURCE_SKILLS}/, run npm run agents:sync, and fix the references.`);
    process.exit(1);
  }
  console.log(`coding agents: ok (${REQUIRED_ROLES.length} roles, ${REQUIRED_SKILLS.length} skills)`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
