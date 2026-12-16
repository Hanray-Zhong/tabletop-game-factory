import fs from 'node:fs';

const GIT_ADD_SEGMENT_RE = /(?:^|\s)git(?:\s+-C\s+\S+|\s+--git-dir(?:=|\s+)\S+|\s+--work-tree(?:=|\s+)\S+)*\s+add\b/;
const FORBIDDEN_STAGE_PATTERNS = [
  { label: 'inputs/', re: /(?:^|[\s'"=/])inputs(?:\/|$)/ },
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
    if (!GIT_ADD_SEGMENT_RE.test(segment)) continue;
    const match = FORBIDDEN_STAGE_PATTERNS.find((entry) => entry.re.test(segment));
    if (match) {
      respond({
        decision: 'deny',
        reason: `Forbidden git add target (${match.label}): private inputs/, *.local.*, and *.sqlite files must never be staged.`,
      });
      return;
    }
  }

  respond({ decision: 'allow' });
}

main();
