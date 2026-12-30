import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DEFAULT_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const PNPM_BUILTINS = new Set([
  'install',
  'i',
  'add',
  'remove',
  'rm',
  'update',
  'up',
  'exec',
  'dlx',
  'run',
  'create',
  'init',
  'publish',
  'pack',
  'prune',
  'store',
  'env',
  'config',
  'why',
  'list',
  'ls',
  'outdated',
  'audit',
  'licenses',
  'patch',
  'setup',
  'self-update',
]);

function readUtf8(repoRoot, relPath) {
  return fs.readFileSync(path.join(repoRoot, relPath), 'utf8');
}

function physicalLineCount(text) {
  return text.replace(/\r?\n$/, '').split(/\r?\n/).length;
}

function stripFencedCodeBlocks(markdown) {
  return markdown.replace(/^```[\s\S]*?^```/gm, '');
}

function listMarkdownFilesInDir(repoRoot, relDir) {
  const fullDir = path.join(repoRoot, relDir);
  if (!fs.existsSync(fullDir)) return [];
  return fs
    .readdirSync(fullDir)
    .filter((name) => name.endsWith('.md'))
    .sort()
    .map((name) => path.posix.join(relDir, name));
}

function collectSubDomainAgents(repoRoot) {
  const out = [];
  for (const rel of ['games/AGENTS.md', 'pipeline/AGENTS.md']) {
    if (fs.existsSync(path.join(repoRoot, rel))) out.push(rel);
  }
  const pkgsDir = path.join(repoRoot, 'packages');
  if (fs.existsSync(pkgsDir)) {
    for (const entry of fs.readdirSync(pkgsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const candidate = path.posix.join('packages', entry.name, 'AGENTS.md');
      if (fs.existsSync(path.join(repoRoot, candidate))) out.push(candidate);
    }
  }
  return out.sort();
}

function extractFrontmatterDescription(frontmatter) {
  const block = frontmatter.match(/^description:\s*[>|]-?\r?\n((?:[ \t]+.+\r?\n?)+)/m);
  if (block) return block[1].replace(/^[ \t]+/gm, '').replace(/\r?\n/g, ' ').trim();
  const single = frontmatter.match(/^description:\s*(.+)$/m);
  return single ? single[1].trim() : '';
}

function checkSkillsAlignment(repoRoot, errors) {
  const skillsRoot = path.join(repoRoot, '.agents', 'skills');
  if (!fs.existsSync(skillsRoot)) {
    errors.push('Missing .agents/skills directory');
    return { autoSkills: [], explicitSkills: [], domainSkills: [] };
  }

  const skillDirs = fs
    .readdirSync(skillsRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  const autoSkills = [];
  const explicitSkills = [];
  const domainSkills = [];

  for (const name of skillDirs) {
    const relSkill = path.posix.join('.agents/skills', name, 'SKILL.md');
    const fullSkill = path.join(repoRoot, relSkill);
    if (!fs.existsSync(fullSkill)) {
      errors.push(`Skill directory .agents/skills/${name} is missing SKILL.md`);
      continue;
    }
    const text = fs.readFileSync(fullSkill, 'utf8');
    const lines = physicalLineCount(text);
    const fmMatch = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (!fmMatch) {
      errors.push(`${relSkill} is missing YAML frontmatter`);
      continue;
    }
    const frontmatter = fmMatch[1];
    const isDomain = /^\s*tier:\s*workspace-domain\s*$/m.test(frontmatter);
    if (isDomain) {
      const bodyBytes = Buffer.byteLength(text.slice(fmMatch[0].length), 'utf8');
      const desc = extractFrontmatterDescription(frontmatter);
      if (!new RegExp(`^name:\\s*${name}\\s*$`, 'm').test(frontmatter)) {
        errors.push(`${relSkill} frontmatter name does not match folder "${name}"`);
      }
      if (!/^license:\s*Apache-2\.0\s*$/m.test(frontmatter)) {
        errors.push(`${relSkill} domain skill must declare license: Apache-2.0`);
      }
      if (!desc || desc.length > 1024) {
        errors.push(`${relSkill} description must be 1..1024 chars (got ${desc.length})`);
      }
      if (lines > 500) errors.push(`${relSkill} exceeds 500 physical lines (${lines})`);
      if (bodyBytes > 24000) errors.push(`${relSkill} body exceeds 24000 bytes (${bodyBytes})`);
      domainSkills.push(name);
      continue;
    }
    if (lines > 180) {
      errors.push(`${relSkill} exceeds 180 physical lines (${lines})`);
    }
    const isAuto = /(?<!禁止|不)自动启用/.test(frontmatter);
    const isExplicit =
      /显式.*授权|明确.*授权|默认禁用/.test(frontmatter) ||
      (!isAuto && /本\s*Skill\s*\*?\*?默认禁用/.test(text));
    if (isExplicit && isAuto) {
      errors.push(`${relSkill} frontmatter ambiguously declares both 自动启用 and 显式授权/默认禁用`);
    } else if (isExplicit) {
      explicitSkills.push(name);
    } else if (isAuto) {
      autoSkills.push(name);
    } else {
      errors.push(`${relSkill} frontmatter must explicitly declare 自动启用 or 显式授权/默认禁用`);
    }
  }

  const workflowSpec = readUtf8(repoRoot, 'docs/standards/ai-workflow-spec.md');
  const agentsMd = readUtf8(repoRoot, 'AGENTS.md');
  const readmeMd = readUtf8(repoRoot, 'README.md');

  for (const name of [...autoSkills, ...explicitSkills, ...domainSkills]) {
    if (!workflowSpec.includes(name)) {
      errors.push(`docs/standards/ai-workflow-spec.md is missing skill "${name}"`);
    }
  }

  const specAutoMatch = workflowSpec.match(/(\d+)\s*个本仓流水线内部\s*Skill/);
  if (!specAutoMatch) {
    errors.push('docs/standards/ai-workflow-spec.md must state "<N> 个本仓流水线内部 Skill"');
  } else if (Number(specAutoMatch[1]) !== autoSkills.length) {
    errors.push(
      `docs/standards/ai-workflow-spec.md declares ${specAutoMatch[1]} auto skills, but disk has ${autoSkills.length} (${autoSkills.join(', ')})`,
    );
  }
  const specDomainMatch = workflowSpec.match(/(\d+)\s*个工作区\s*Web\/桌游领域\s*Skill/);
  if (!specDomainMatch || Number(specDomainMatch[1]) !== domainSkills.length) {
    errors.push(
      `docs/standards/ai-workflow-spec.md domain skills count mismatch (declared ${specDomainMatch?.[1] ?? 'none'}, disk ${domainSkills.length})`,
    );
  }

  const agentsAutoMatch = agentsMd.match(/(\d+)\s*个自动启用流水线\s*Skill/);
  if (!agentsAutoMatch) {
    errors.push('AGENTS.md must state "<N> 个自动启用流水线 Skill"');
  } else if (Number(agentsAutoMatch[1]) !== autoSkills.length) {
    errors.push(
      `AGENTS.md declares ${agentsAutoMatch[1]} auto skills, but disk has ${autoSkills.length}`,
    );
  }
  const agentsDomainMatch = agentsMd.match(/(\d+)\s*个工作区\s*Web\/桌游领域\s*Skill/);
  if (!agentsDomainMatch || Number(agentsDomainMatch[1]) !== domainSkills.length) {
    errors.push(
      `AGENTS.md domain skills count mismatch (declared ${agentsDomainMatch?.[1] ?? 'none'}, disk ${domainSkills.length})`,
    );
  }
  for (const requiredToken of ['tabletop-game-orchestrator', 'browser-playtest']) {
    if (!agentsMd.includes(requiredToken)) {
      errors.push(`AGENTS.md must reference "${requiredToken}"`);
    }
  }

  const readmeAutoMatch = readmeMd.match(/(\d+)\s*个自动启用流水线\s*Skills?/);
  if (!readmeAutoMatch) {
    errors.push('README.md must state "<N> 个自动启用流水线 Skills"');
  } else if (Number(readmeAutoMatch[1]) !== autoSkills.length) {
    errors.push(
      `README.md declares ${readmeAutoMatch[1]} auto skills, but disk has ${autoSkills.length}`,
    );
  }
  const readmeExplicitMatch = readmeMd.match(/(\d+)\s*个显式授权[^。\n]*Skill/);
  if (!readmeExplicitMatch) {
    errors.push('README.md must state "<N> 个显式授权 ... Skill"');
  } else if (Number(readmeExplicitMatch[1]) !== explicitSkills.length) {
    errors.push(
      `README.md declares ${readmeExplicitMatch[1]} explicit skills, but disk has ${explicitSkills.length}`,
    );
  }
  const readmeDomainMatch = readmeMd.match(/(\d+)\s*个工作区\s*Web\/桌游领域\s*Skills?/);
  if (!readmeDomainMatch || Number(readmeDomainMatch[1]) !== domainSkills.length) {
    errors.push(
      `README.md domain skills count mismatch (declared ${readmeDomainMatch?.[1] ?? 'none'}, disk ${domainSkills.length})`,
    );
  }
  if (domainSkills.length > 0) {
    for (const reqFile of [
      'THIRD_PARTY_NOTICES.md',
      'docs/third-party/awesome-gamedev-agent-skills/LICENSE',
      'docs/third-party/awesome-gamedev-agent-skills/NOTICE',
    ]) {
      if (!fs.existsSync(path.join(repoRoot, reqFile))) {
        errors.push(`Missing required Apache-2.0 attribution file "${reqFile}"`);
      }
    }
  }

  const stalePatterns = [
    { label: '按需显式授权领域 Skills', re: /按需显式授权领域\s*Skills/ },
    { label: '显式授权 rulebook-to-spec', re: /显式授权\s*`?rulebook-to-spec`?/ },
    { label: 'M2.2 待启动', re: /M2\.2[^\n|]*\|[^\n|]*\|[^\n|]*待启动/ },
  ];
  for (const { label, re } of stalePatterns) {
    if (re.test(readmeMd)) {
      errors.push(`README.md contains stale/contradictory claim matching "${label}"`);
    }
  }

  return { autoSkills, explicitSkills, domainSkills };
}

function checkHooksAlignment(repoRoot, errors) {
  const hooksCfg = JSON.parse(readUtf8(repoRoot, '.agents/hooks.json'));
  const registered = Object.keys(hooksCfg).sort();
  const diskHooks = fs
    .readdirSync(path.join(repoRoot, '.agents', 'hooks'))
    .filter((f) => f.endsWith('.mjs'))
    .map((f) => f.replace(/\.mjs$/, ''))
    .sort();

  if (JSON.stringify(registered) !== JSON.stringify(diskHooks)) {
    errors.push(
      `.agents/hooks.json keys (${registered.join(', ')}) do not match .agents/hooks/*.mjs (${diskHooks.join(', ')})`,
    );
  }

  const agentsMd = readUtf8(repoRoot, 'AGENTS.md');
  const readmeMd = readUtf8(repoRoot, 'README.md');
  for (const hookName of registered) {
    if (!agentsMd.includes(hookName)) {
      errors.push(`AGENTS.md is missing hook "${hookName}"`);
    }
    if (!readmeMd.includes(hookName)) {
      errors.push(`README.md is missing hook "${hookName}"`);
    }
  }
  return registered;
}

function checkWorkflowsAlignment(repoRoot, errors) {
  const wfDir = path.join(repoRoot, 'pipeline', 'antigravity', 'workflows');
  if (!fs.existsSync(wfDir)) {
    errors.push('Missing pipeline/antigravity/workflows directory');
    return [];
  }
  const pyFiles = fs
    .readdirSync(wfDir)
    .filter((f) => f.endsWith('.py'))
    .sort();
  const wfReadme = readUtf8(repoRoot, 'pipeline/antigravity/workflows/README.md');
  const workflowSpec = readUtf8(repoRoot, 'docs/standards/ai-workflow-spec.md');
  const pipelineAgents = readUtf8(repoRoot, 'pipeline/AGENTS.md');

  for (const file of pyFiles) {
    if (!wfReadme.includes(file)) {
      errors.push(`pipeline/antigravity/workflows/README.md is missing "${file}"`);
    }
    if (file === 'repo_discovery.py') continue;
    if (!workflowSpec.includes(file)) {
      errors.push(`docs/standards/ai-workflow-spec.md is missing workflow "${file}"`);
    }
    if (!pipelineAgents.includes(file)) {
      errors.push(`pipeline/AGENTS.md is missing workflow "${file}"`);
    }
  }
  return pyFiles;
}

function checkPackageScriptsAndLocalScripts(repoRoot, errors) {
  const pkg = JSON.parse(readUtf8(repoRoot, 'package.json'));
  const declaredScripts = new Set(Object.keys(pkg.scripts ?? {}));
  const pnpmCmdRe = /\bpnpm\s+(?:run\s+)?([a-z0-9:_-]+)/g;
  const localScriptRe = /(?<![/\w.-])scripts\/([a-z0-9._-]+\.mjs)\b/g;

  const targetDocs = [
    'README.md',
    'AGENTS.md',
    'pipeline/AGENTS.md',
    '.github/pull_request_template.md',
    ...listMarkdownFilesInDir(repoRoot, 'docs/guides'),
    ...listMarkdownFilesInDir(repoRoot, 'docs/standards'),
  ].filter((rel) => fs.existsSync(path.join(repoRoot, rel)));

  for (const docPath of targetDocs) {
    const content = readUtf8(repoRoot, docPath);
    let m;
    while ((m = pnpmCmdRe.exec(content)) !== null) {
      const cmd = m[1];
      if (!cmd || cmd.startsWith('-') || PNPM_BUILTINS.has(cmd)) continue;
      if (!declaredScripts.has(cmd)) {
        errors.push(`${docPath} references "pnpm ${cmd}", which is not defined in package.json scripts`);
      }
    }
    while ((m = localScriptRe.exec(content)) !== null) {
      const scriptFile = path.posix.join('scripts', m[1]);
      if (!fs.existsSync(path.join(repoRoot, scriptFile))) {
        errors.push(`${docPath} references missing script "${scriptFile}"`);
      }
    }
  }
  return [...declaredScripts].sort();
}

function checkRelativeLinks(repoRoot, subDomainAgents, errors) {
  const skillsRoot = path.join(repoRoot, '.agents', 'skills');
  const skillMdFiles = fs.existsSync(skillsRoot)
    ? fs
        .readdirSync(skillsRoot, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .flatMap((d) => {
          const base = path.posix.join('.agents/skills', d.name);
          return [path.posix.join(base, 'SKILL.md'), ...listMarkdownFilesInDir(repoRoot, `${base}/references`)];
        })
    : [];

  const markdownFiles = [
    'README.md',
    'AGENTS.md',
    'CONTRIBUTING.md',
    'SECURITY.md',
    'CODE_OF_CONDUCT.md',
    'THIRD_PARTY_NOTICES.md',
    ...subDomainAgents,
    ...listMarkdownFilesInDir(repoRoot, 'docs/guides'),
    ...listMarkdownFilesInDir(repoRoot, 'docs/standards'),
    ...skillMdFiles,
    'pipeline/antigravity/workflows/README.md',
  ].filter((rel) => fs.existsSync(path.join(repoRoot, rel)));

  const linkRe = /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  let checkedLinks = 0;

  for (const relFile of markdownFiles) {
    const clean = stripFencedCodeBlocks(readUtf8(repoRoot, relFile));
    let m;
    while ((m = linkRe.exec(clean)) !== null) {
      const target = m[1];
      if (!target || /^(?:https?:|mailto:|#)/i.test(target)) continue;
      const cleanTarget = target.split('#')[0];
      if (!cleanTarget) continue;
      checkedLinks += 1;
      const resolved = path.resolve(path.dirname(path.join(repoRoot, relFile)), cleanTarget);
      if (!fs.existsSync(resolved)) {
        errors.push(`${relFile} has broken relative link "${target}"`);
      }
    }
  }
  return { files: markdownFiles.length, links: checkedLinks };
}

function checkGuidesMatrixAndBudgets(repoRoot, subDomainAgents, errors) {
  const quickstartRel = 'docs/guides/quickstart-dialogue.md';
  if (!fs.existsSync(path.join(repoRoot, quickstartRel))) {
    errors.push(`Missing required guide ${quickstartRel}`);
  } else {
    const readmeMd = readUtf8(repoRoot, 'README.md');
    const orchSkill = readUtf8(repoRoot, '.agents/skills/tabletop-game-orchestrator/SKILL.md');
    if (!readmeMd.includes('docs/guides/quickstart-dialogue.md')) {
      errors.push('README.md must link to docs/guides/quickstart-dialogue.md');
    }
    if (!orchSkill.includes('quickstart-dialogue.md')) {
      errors.push('tabletop-game-orchestrator/SKILL.md must link to quickstart-dialogue.md');
    }
  }

  const gitSpec = readUtf8(repoRoot, 'docs/standards/git-and-issue-workflow.md');
  if (!gitSpec.includes('变更—文档同步矩阵')) {
    errors.push('docs/standards/git-and-issue-workflow.md must define "变更—文档同步矩阵"');
  }
  const prTemplate = readUtf8(repoRoot, '.github/pull_request_template.md');
  if (!prTemplate.includes('check:docs')) {
    errors.push('.github/pull_request_template.md must include a check:docs verification checkbox');
  }

  const agentsMd = readUtf8(repoRoot, 'AGENTS.md');
  const agentsBytes = Buffer.byteLength(agentsMd, 'utf8');
  const agentsLines = physicalLineCount(agentsMd);
  if (agentsBytes >= 6000) {
    errors.push(`AGENTS.md exceeds 6000 UTF-8 bytes (${agentsBytes})`);
  }
  if (agentsLines > 150) {
    errors.push(`AGENTS.md exceeds 150 physical lines (${agentsLines})`);
  }

  for (const subPath of subDomainAgents) {
    const lines = physicalLineCount(readUtf8(repoRoot, subPath));
    if (lines > 80) {
      errors.push(`${subPath} exceeds 80 physical lines (${lines})`);
    }
  }

  return { agentsBytes, agentsLines };
}

export function runDocSyncChecks(repoRoot = DEFAULT_REPO_ROOT) {
  const resolvedRoot = path.resolve(repoRoot);
  const errors = [];
  const subDomainAgents = collectSubDomainAgents(resolvedRoot);

  const skills = checkSkillsAlignment(resolvedRoot, errors);
  const hooks = checkHooksAlignment(resolvedRoot, errors);
  const workflows = checkWorkflowsAlignment(resolvedRoot, errors);
  const scripts = checkPackageScriptsAndLocalScripts(resolvedRoot, errors);
  const links = checkRelativeLinks(resolvedRoot, subDomainAgents, errors);
  const budgets = checkGuidesMatrixAndBudgets(resolvedRoot, subDomainAgents, errors);

  return {
    passed: errors.length === 0,
    errors,
    checks: {
      autoSkills: skills.autoSkills,
      explicitSkills: skills.explicitSkills,
      domainSkills: skills.domainSkills,
      hooks,
      workflows,
      packageScriptsCount: scripts.length,
      checkedMarkdownFiles: links.files,
      checkedRelativeLinks: links.links,
      ...budgets,
    },
  };
}

function isDirectExecution() {
  if (!process.argv[1]) return false;
  if (import.meta.url === pathToFileURL(process.argv[1]).href) return true;
  try {
    return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
}

if (isDirectExecution()) {
  const asJson = process.argv.includes('--json');
  const result = runDocSyncChecks(DEFAULT_REPO_ROOT);
  if (asJson) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else if (result.passed) {
    console.log(
      `[check:docs] PASS — skills=${result.checks.autoSkills.length} auto + ${result.checks.explicitSkills.length} explicit + ${result.checks.domainSkills.length} domain, ` +
        `hooks=${result.checks.hooks.length}, workflows=${result.checks.workflows.length}, ` +
        `links=${result.checks.checkedRelativeLinks} across ${result.checks.checkedMarkdownFiles} files, ` +
        `AGENTS.md=${result.checks.agentsBytes}B/${result.checks.agentsLines}L`,
    );
  } else {
    console.error(`[check:docs] FAIL — ${result.errors.length} drift issue(s):`);
    for (const err of result.errors) {
      console.error(`  - ${err}`);
    }
  }
  process.exit(result.passed ? 0 : 1);
}
