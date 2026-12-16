import fs from 'node:fs';

const GIT_PRE_FLAG_RE =
  '(?:\\s+(?:-C\\s+\\S+|-c\\s+(?:"[^"]*"|\'[^\']*\'|\\S+)|--no-pager|--paginate|-p|--bare|--git-dir(?:=|\\s+)\\S+|--work-tree(?:=|\\s+)\\S+))';
const GIT_ADD_SEGMENT_RE = new RegExp(
  `(?:^|\\s)(?:\\S*\\/)?git${GIT_PRE_FLAG_RE}*\\s+add\\b`,
);
const FORBIDDEN_STAGE_PATTERNS = [
  { label: 'inputs/', re: /(?:^|[\s'"=/])inputs(?:\/|\s|['"]|$)/ },
  { label: 'data/', re: /(?:^|[\s'"=/])data(?:\/|\s|['"]|$)/ },
  { label: '.worktrees/', re: /(?:^|[\s'"=/])\.worktrees(?:\/|\s|['"]|$)/ },
  { label: '*.local.*', re: /[a-zA-Z0-9_.*-]*\.local\.[a-zA-Z0-9_-]+/ },
  { label: '*.sqlite', re: /\.sqlite\b/i },
];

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

function main() {
  const payload = readStdinPayload();
  const toolCall = payload?.toolCall;
  const args = toolCall?.args ?? {};
  const cmd = String(args.CommandLine ?? args.commandLine ?? '');

  if (!cmd || (toolCall?.name && toolCall.name !== 'run_command')) {
    respond({ decision: 'allow' });
    return;
  }

  const segments = cmd.split(/&&|\|\||[;\n|]/);
  for (const segment of segments) {
    const addMatch = GIT_ADD_SEGMENT_RE.exec(segment);
    if (!addMatch) continue;
    const addArgs = segment.slice(addMatch.index + addMatch[0].length);
    const match = FORBIDDEN_STAGE_PATTERNS.find((entry) => entry.re.test(addArgs));
    if (match) {
      respond({
        decision: 'deny',
        reason: `Forbidden git add target (${match.label}): private inputs/, data/, .worktrees/, *.local.*, and *.sqlite files must never be staged.`,
      });
      return;
    }
  }

  respond({ decision: 'allow' });
}

main();
