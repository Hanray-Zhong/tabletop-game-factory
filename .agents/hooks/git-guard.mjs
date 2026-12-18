import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const FORBIDDEN_STAGE_PATTERNS = [
  { label: 'inputs/', re: /(?:^|[\s'"=/])inputs(?:\/|\s|['"]|$)/ },
  { label: 'data/', re: /(?:^|[\s'"=/])data(?:\/|\s|['"]|$)/ },
  { label: '.worktrees/', re: /(?:^|[\s'"=/])\.worktrees(?:\/|\s|['"]|$)/ },
  { label: '*.local.*', re: /[a-zA-Z0-9_.*-]*\.local\.[a-zA-Z0-9_-]+/ },
  { label: '*.sqlite', re: /\.sqlite\b/i },
  { label: '*.tgp', re: /\.tgp\b/i },
  { label: '*.tgm', re: /\.tgm\b/i },
];

const SHORT_FORCE_FLAG_RE = /^-[a-zA-Z]*f[a-zA-Z]*$/;
const PROTECTED_REF_RE =
  /^(?:refs\/heads\/)?(?:main|master)$|:(?:refs\/heads\/)?(?:main|master)$/;
const ENV_ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;

const GIT_GLOBAL_VALUE_FLAGS = new Set([
  '-C',
  '-c',
  '--git-dir',
  '--work-tree',
  '--namespace',
  '--exec-path',
  '--super-prefix',
  '--config-env',
  '--list-cmds',
]);

const GIT_PUSH_VALUE_FLAGS = new Set([
  '--repo',
  '-o',
  '--push-option',
  '--receive-pack',
  '--exec',
]);

function respond(payload) {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

function readStdinPayload() {
  try {
    const raw = fs.readFileSync(0, 'utf8').trim();
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/**
 * Parse a shell string into top-level command token arrays while also extracting
 * nested subshells `( ... )`, command substitutions `$( ... )`, and backticks `` `...` ``.
 */
function extractShellCommands(input) {
  const commands = [];
  let current = [];
  let token = '';
  let hasToken = false;
  let quote = null; // null | "'" | '"'

  const pushToken = () => {
    if (hasToken) {
      current.push(token);
      token = '';
      hasToken = false;
    }
  };

  const pushCommand = () => {
    pushToken();
    if (current.length > 0) {
      commands.push(current);
      current = [];
    }
  };

  let i = 0;
  while (i < input.length) {
    const ch = input[i];

    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        token += ch;
      }
      i += 1;
      continue;
    }

    if (quote === '"') {
      if (ch === '\\' && i + 1 < input.length) {
        token += input[i + 1];
        i += 2;
        continue;
      }
      if (ch === '"') {
        quote = null;
        i += 1;
        continue;
      }
      if (ch === '$' && input[i + 1] === '(') {
        const end = findMatchingParen(input, i + 2);
        const inner = input.slice(i + 2, end);
        commands.push(...extractShellCommands(inner));
        token += input.slice(i, end + 1);
        i = Math.min(end + 1, input.length);
        continue;
      }
      if (ch === '`') {
        const end = findClosingBacktick(input, i + 1);
        const inner = input.slice(i + 1, end);
        commands.push(...extractShellCommands(inner));
        token += input.slice(i, end + 1);
        i = Math.min(end + 1, input.length);
        continue;
      }
      token += ch;
      i += 1;
      continue;
    }

    // Unquoted mode
    if (ch === '\\' && i + 1 < input.length) {
      token += input[i + 1];
      hasToken = true;
      i += 2;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      hasToken = true;
      i += 1;
      continue;
    }
    if (ch === '$' && input[i + 1] === '(') {
      const end = findMatchingParen(input, i + 2);
      const inner = input.slice(i + 2, end);
      commands.push(...extractShellCommands(inner));
      token += input.slice(i, end + 1);
      hasToken = true;
      i = Math.min(end + 1, input.length);
      continue;
    }
    if (ch === '`') {
      const end = findClosingBacktick(input, i + 1);
      const inner = input.slice(i + 1, end);
      commands.push(...extractShellCommands(inner));
      token += input.slice(i, end + 1);
      hasToken = true;
      i = Math.min(end + 1, input.length);
      continue;
    }
    if (ch === '(') {
      pushCommand();
      const end = findMatchingParen(input, i + 1);
      const inner = input.slice(i + 1, end);
      commands.push(...extractShellCommands(inner));
      i = Math.min(end + 1, input.length);
      continue;
    }
    if (ch === ')' || ch === '{' || ch === '}') {
      pushCommand();
      i += 1;
      continue;
    }
    if (ch === ';' || ch === '\n' || ch === '\r') {
      pushCommand();
      i += 1;
      continue;
    }
    if (ch === '&' || ch === '|') {
      pushCommand();
      i += input[i + 1] === ch ? 2 : 1;
      continue;
    }
    if (/\s/.test(ch)) {
      pushToken();
      i += 1;
      continue;
    }

    token += ch;
    hasToken = true;
    i += 1;
  }

  pushCommand();
  return commands;
}

function findMatchingParen(str, startIdx) {
  let depth = 1;
  let q = null;
  for (let i = startIdx; i < str.length; i += 1) {
    const c = str[i];
    if (q === "'") {
      if (c === "'") q = null;
      continue;
    }
    if (q === '"') {
      if (c === '\\') {
        i += 1;
      } else if (c === '"') {
        q = null;
      }
      continue;
    }
    if (c === '\\') {
      i += 1;
      continue;
    }
    if (c === "'" || c === '"') {
      q = c;
      continue;
    }
    if (c === '(') depth += 1;
    else if (c === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return str.length;
}

function findClosingBacktick(str, startIdx) {
  for (let i = startIdx; i < str.length; i += 1) {
    if (str[i] === '\\') {
      i += 1;
      continue;
    }
    if (str[i] === '`') return i;
  }
  return str.length;
}

function resolveGitInvocation(argv) {
  let idx = 0;
  while (idx < argv.length) {
    const tok = argv[idx];
    if (ENV_ASSIGN_RE.test(tok) || tok === 'command' || tok === 'builtin') {
      idx += 1;
      continue;
    }
    if (tok === 'env') {
      idx += 1;
      while (idx < argv.length && (argv[idx].startsWith('-') || ENV_ASSIGN_RE.test(argv[idx]))) {
        idx += 1;
      }
      continue;
    }
    break;
  }

  if (idx >= argv.length || path.basename(argv[idx]) !== 'git') {
    return null;
  }
  idx += 1;

  // Skip all git global options preceding the subcommand.
  while (idx < argv.length) {
    const tok = argv[idx];
    if (tok === '--') {
      idx += 1;
      break;
    }
    if (!tok.startsWith('-')) break;
    if (GIT_GLOBAL_VALUE_FLAGS.has(tok)) {
      idx += 2;
      continue;
    }
    // Attached value forms like `-C/path`, `-cfoo=bar`, `--git-dir=/path`
    idx += 1;
  }

  if (idx >= argv.length) return null;
  return { subcommand: argv[idx], args: argv.slice(idx + 1) };
}

function evaluateGitCommand(subcommand, args) {
  if (subcommand === 'add') {
    for (const arg of args) {
      if (arg === '--' || arg.startsWith('-')) continue;
      const match = FORBIDDEN_STAGE_PATTERNS.find((entry) => entry.re.test(arg));
      if (match) {
        return {
          decision: 'deny',
          reason: `Forbidden git add target (${match.label}): private inputs/, data/, .worktrees/, *.local.*, *.sqlite, *.tgp, and *.tgm files must never be staged.`,
        };
      }
    }
    return null;
  }

  if (subcommand === 'push') {
    const positionals = [];
    let endOfFlags = false;
    for (let i = 0; i < args.length; i += 1) {
      const tok = args[i];
      if (!endOfFlags && tok === '--') {
        endOfFlags = true;
        continue;
      }
      if (!endOfFlags && tok.startsWith('-')) {
        if (
          tok === '--force' ||
          tok === '--force-with-lease' ||
          tok.startsWith('--force-with-lease=') ||
          tok === '--force-if-includes' ||
          tok === '--mirror' ||
          SHORT_FORCE_FLAG_RE.test(tok)
        ) {
          return {
            decision: 'deny',
            reason: `Forbidden destructive git push flag (${tok}): rewriting remote history or mirroring branches is prohibited.`,
          };
        }
        if (GIT_PUSH_VALUE_FLAGS.has(tok)) {
          i += 1;
        }
        continue;
      }
      positionals.push(tok);
    }

    const refspecs = positionals.length > 1 ? positionals.slice(1) : positionals;
    for (const ref of refspecs) {
      if (ref.startsWith('+')) {
        return {
          decision: 'deny',
          reason: `Forbidden force-push refspec (${ref}): leading '+' force-updates are strictly prohibited.`,
        };
      }
      if (PROTECTED_REF_RE.test(ref)) {
        return {
          decision: 'deny',
          reason: `Forbidden direct git push to protected branch (${ref}): push a non-main worktree branch and merge via PR.`,
        };
      }
    }
    return null;
  }

  if (subcommand === 'reset') {
    for (const tok of args) {
      if (tok === '--') break;
      if (tok === '--hard') {
        return {
          decision: 'deny',
          reason:
            'Forbidden destructive git reset --hard: destructive history/worktree resets require explicit human intervention.',
        };
      }
    }
    return null;
  }

  if (subcommand === 'clean') {
    for (const tok of args) {
      if (tok === '--') break;
      if (tok === '--force' || SHORT_FORCE_FLAG_RE.test(tok)) {
        return {
          decision: 'deny',
          reason:
            'Forbidden destructive git clean -f/--force: force-deleting untracked files is prohibited.',
        };
      }
    }
    return null;
  }

  return null;
}

export function evaluateGitGuardPayload(payload) {
  const toolCall = payload?.toolCall;
  const args = toolCall?.args ?? {};
  const cmd = String(args.CommandLine ?? args.commandLine ?? '');

  if (!cmd || (toolCall?.name && toolCall.name !== 'run_command')) {
    return { decision: 'allow' };
  }

  for (const argv of extractShellCommands(cmd)) {
    const gitInv = resolveGitInvocation(argv);
    if (!gitInv) continue;
    const denial = evaluateGitCommand(gitInv.subcommand, gitInv.args);
    if (denial) return denial;
  }

  return { decision: 'allow' };
}

function main() {
  const payload = readStdinPayload();
  respond(evaluateGitGuardPayload(payload));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
