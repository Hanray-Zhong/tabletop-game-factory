import fs from 'node:fs';

const BINARY_ASSET_RE = /\.(png|jpe?g|webp|gif|tiff?|pdf|glb|gltf|hdr|exr|mp3|wav|ogg|tgp|tgm)$/i;
const PROTECTED_TREE_RE = /(?:^|\/)(games|packages)\//i;
const SOURCE_DIR_RE = /(?:^|\/)(games|packages)\/.*\/src\//i;
const HANDWRITTEN_SOURCE_RE =
  /(?:^|\/)(?:packages\/[^/]+\/src\/|games\/[^/]+\/[^/]+\/src\/|pipeline\/cli\/src\/|scripts\/|\.agents\/hooks\/)/i;
const EXEMPT_FILE_RE = /(?:^|\/)tests\/|\.(?:test|spec)\.[^/]+$|\.(?:md|json|ya?ml)$/i;
const LOCKFILE_RE = /(?:^|\/)pnpm-lock\.yaml$/i;

const PRIVATE_REF_PATTERNS = [
  { label: 'inputs/', re: /(?:^|[^a-zA-Z0-9_-])inputs\// },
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

function countPhysicalLines(text) {
  if (!text) return 0;
  return text.replace(/\r?\n$/, '').split(/\r?\n/).length;
}

function isHandwrittenSource(normalizedPath) {
  if (EXEMPT_FILE_RE.test(normalizedPath) || LOCKFILE_RE.test(normalizedPath)) {
    return false;
  }
  return HANDWRITTEN_SOURCE_RE.test(normalizedPath);
}

function collectEdits(args) {
  if (Array.isArray(args.Edits)) {
    return args.Edits.map((item) => ({
      target: String(item?.Target ?? item?.target ?? ''),
      replacement: String(item?.Replacement ?? item?.replacement ?? ''),
    }));
  }
  if (args.Replacement !== undefined || args.replacement !== undefined) {
    return [
      {
        target: String(args.Target ?? args.target ?? ''),
        replacement: String(args.Replacement ?? args.replacement ?? ''),
      },
    ];
  }
  return [];
}

function computeEditTexts(rawPath, args) {
  const edits = collectEdits(args);
  const addedText = edits.map((e) => e.replacement).join('\n');

  let baseText = '';
  if (rawPath && fs.existsSync(rawPath)) {
    try {
      baseText = fs.readFileSync(rawPath, 'utf8');
    } catch {
      baseText = '';
    }
  }

  let resultingText = baseText;
  if (baseText) {
    for (const edit of edits) {
      // Intentionally replace every occurrence of non-empty edit.target to mirror
      // Antigravity edit_file semantics ("If a Target appears multiple times in the file,
      // every occurrence is replaced"). Skip empty or absent targets without splitting.
      if (edit.target.length > 0 && resultingText.includes(edit.target)) {
        resultingText = resultingText.split(edit.target).join(edit.replacement);
      }
    }
  } else {
    resultingText = addedText;
  }

  return { addedText, resultingText };
}

function main() {
  const payload = readStdinPayload();
  const toolCall = payload?.toolCall;
  const toolName = toolCall?.name;
  const args = toolCall?.args ?? {};

  if (toolName !== 'write_file' && toolName !== 'edit_file') {
    respond({ decision: 'allow' });
    return;
  }

  const rawPath = String(args.Path ?? args.path ?? '');
  const normalizedPath = rawPath.replace(/\\/g, '/');

  if (PROTECTED_TREE_RE.test(normalizedPath) && BINARY_ASSET_RE.test(normalizedPath)) {
    respond({
      decision: 'deny',
      reason: `Forbidden binary asset write in ${normalizedPath}: games/ and packages/ must stay free of static images, PDFs, and 3D assets.`,
    });
    return;
  }

  let scannedText = '';
  let resultingText = '';

  if (toolName === 'write_file') {
    scannedText = String(args.Content ?? args.content ?? '');
    resultingText = scannedText;
  } else {
    const computed = computeEditTexts(rawPath, args);
    scannedText = computed.addedText;
    resultingText = computed.resultingText;
  }

  if (SOURCE_DIR_RE.test(normalizedPath)) {
    const matched = PRIVATE_REF_PATTERNS.find((entry) => entry.re.test(scannedText));
    if (matched) {
      respond({
        decision: 'deny',
        reason: `Forbidden private reference (${matched.label}) in ${normalizedPath}: source files under games/ and packages/ must not reference inputs/, *.local.*, or *.sqlite.`,
      });
      return;
    }
  }

  if (isHandwrittenSource(normalizedPath)) {
    const lineCount = countPhysicalLines(resultingText);
    if (lineCount > 500) {
      respond({
        decision: 'deny',
        reason: `File ${normalizedPath} would have ${lineCount} physical lines, exceeding the 500-line limit for handwritten source files.`,
      });
      return;
    }
  }

  respond({ decision: 'allow' });
}

main();
