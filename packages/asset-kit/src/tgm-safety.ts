const REGEX_PREFIX_KEYWORDS = new Set([
  'return',
  'case',
  'throw',
  'in',
  'of',
  'typeof',
  'void',
  'delete',
  'new',
  'yield',
  'await',
  'else',
  'do',
  'instanceof',
]);

const REGEX_PREFIX_PUNCT = new Set([
  '(',
  '[',
  '{',
  ',',
  ';',
  ':',
  '=',
  '!',
  '?',
  '&',
  '|',
  '^',
  '~',
  '+',
  '-',
  '*',
  '/',
  '%',
  '<',
  '>',
]);

function isIdentStart(ch: string): boolean {
  return /[A-Za-z_$]/.test(ch);
}

function isIdentPart(ch: string): boolean {
  return /[A-Za-z0-9_$]/.test(ch);
}

/**
 * Single-pass JS lexical normalizer that accurately recognizes:
 * - Single-line (`//`) and block (`/* ... *\/`) comments
 * - Single/double quoted strings (terminating on unescaped newlines to prevent desync)
 * - Template literals with nested `${ ... }` brace stacks
 * - Regex literals (`/pattern/flags` with `[...]` character classes) so `/'/` never starts a fake string!
 *
 * Returns both:
 * - `withoutComments`: executable code + original string/regex contents, comments stripped
 * - `codeOnly`: executable code with string/regex/template-text contents blanked out
 */
function lexJsForSafetyScan(source: string): { withoutComments: string; codeOnly: string } {
  let withoutComments = '';
  let codeOnly = '';
  let i = 0;
  const len = source.length;
  const templateBraceDepths: number[] = [];
  let inTemplateText = false;
  let canStartRegex = true;

  const appendBoth = (text: string): void => {
    withoutComments += text;
    codeOnly += text;
  };

  while (i < len) {
    if (inTemplateText) {
      const ch = source[i]!;
      if (ch === '\\' && i + 1 < len) {
        withoutComments += ch + source[i + 1]!;
        i += 2;
        continue;
      }
      if (ch === '`') {
        appendBoth('`');
        i += 1;
        inTemplateText = false;
        canStartRegex = false;
        continue;
      }
      if (ch === '$' && source[i + 1] === '{') {
        appendBoth('${');
        i += 2;
        templateBraceDepths.push(0);
        inTemplateText = false;
        canStartRegex = true;
        continue;
      }
      withoutComments += ch;
      i += 1;
      continue;
    }

    const ch = source[i]!;
    const next = source[i + 1];

    // Whitespace
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\v') {
      appendBoth(ch);
      i += 1;
      continue;
    }

    // Comments
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && source[i] !== '\n' && source[i] !== '\r') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i + 1 < len && !(source[i] === '*' && source[i + 1] === '/')) i += 1;
      i = Math.min(len, i + 2);
      appendBoth(' ');
      continue;
    }

    // Regex literal (when `/` starts an expression rather than division)
    if (ch === '/' && canStartRegex) {
      let j = i + 1;
      let inCharClass = false;
      let closed = false;
      while (j < len) {
        const cur = source[j]!;
        if (cur === '\n' || cur === '\r') break;
        if (cur === '\\' && j + 1 < len) {
          j += 2;
          continue;
        }
        if (cur === '[') {
          inCharClass = true;
          j += 1;
          continue;
        }
        if (cur === ']' && inCharClass) {
          inCharClass = false;
          j += 1;
          continue;
        }
        if (cur === '/' && !inCharClass) {
          j += 1;
          while (j < len && /[a-z]/i.test(source[j]!)) j += 1;
          closed = true;
          break;
        }
        j += 1;
      }
      if (closed) {
        withoutComments += source.slice(i, j);
        codeOnly += '/_/';
        i = j;
        canStartRegex = false;
        continue;
      }
    }

    // Single or double quoted strings (terminate on unescaped newline so malformed quotes cannot desync)
    if (ch === '"' || ch === "'") {
      const quote = ch;
      withoutComments += quote;
      codeOnly += quote;
      i += 1;
      while (i < len) {
        const cur = source[i]!;
        if (cur === '\n' || cur === '\r') break;
        if (cur === '\\' && i + 1 < len) {
          withoutComments += cur + source[i + 1]!;
          i += 2;
          continue;
        }
        withoutComments += cur;
        i += 1;
        if (cur === quote) break;
      }
      codeOnly += quote;
      canStartRegex = false;
      continue;
    }

    // Template literal start
    if (ch === '`') {
      appendBoth('`');
      i += 1;
      inTemplateText = true;
      continue;
    }

    // Identifiers and keywords
    if (isIdentStart(ch)) {
      let j = i + 1;
      while (j < len && isIdentPart(source[j]!)) j += 1;
      const ident = source.slice(i, j);
      appendBoth(ident);
      canStartRegex = REGEX_PREFIX_KEYWORDS.has(ident);
      i = j;
      continue;
    }

    // Numbers
    if (ch >= '0' && ch <= '9') {
      let j = i + 1;
      while (j < len && /[0-9A-Za-z._]/.test(source[j]!)) j += 1;
      appendBoth(source.slice(i, j));
      canStartRegex = false;
      i = j;
      continue;
    }

    // Template expression braces
    if (templateBraceDepths.length > 0) {
      if (ch === '{') {
        templateBraceDepths[templateBraceDepths.length - 1]! += 1;
      } else if (ch === '}') {
        const top = templateBraceDepths[templateBraceDepths.length - 1]!;
        if (top === 0) {
          templateBraceDepths.pop();
          appendBoth('}');
          i += 1;
          inTemplateText = true;
          continue;
        }
        templateBraceDepths[templateBraceDepths.length - 1]! -= 1;
      }
    }

    // Punctuation / operators
    if ((ch === '+' && next === '+') || (ch === '-' && next === '-')) {
      appendBoth(ch + next);
      i += 2;
      continue;
    }
    appendBoth(ch);
    canStartRegex = REGEX_PREFIX_PUNCT.has(ch);
    i += 1;
  }

  return { withoutComments, codeOnly };
}

/**
 * Strict static safety scanner for pre-bundled single-file `server/rules.mjs` ESM bundles.
 * Because `server/rules.mjs` MUST be fully self-contained pure deterministic JS:
 * - Rejects ALL static/re-export ESM imports (including whitespace-less, `export * as ns from`, and relative `./`/`../`)
 * - Rejects dynamic `import()`, `require()`, `createRequire`
 * - Rejects direct/indirect `eval`, `Function` constructor, and `.constructor`/`["constructor"]` escapes
 * - Rejects ALL `process` access (including bracket access `process["getBuiltinModule"]`) and `node:*` strings
 */
export function scanRulesModuleSafety(sourceCode: string): string[] {
  const { withoutComments, codeOnly } = lexJsForSafetyScan(sourceCode);
  const violations = new Set<string>();

  // 1. Reject ANY ESM static import or export-from (including ES2020 `export * as ns from "..."` and whitespace-less syntax).
  if (/(?:^|[;\r\n{}])\s*import\s*(?:[\s*{'"\w$])/.test(codeOnly)) {
    violations.add('Static import declarations are forbidden in self-contained rules.mjs');
  }
  if (
    /(?:^|[;\r\n{}])\s*export\s*(?:\*(?:\s+as\s+[\w$]+)?|\{[^}]*\})\s*from\s*['"]/.test(codeOnly) ||
    /\bfrom\s*['"]/.test(codeOnly)
  ) {
    violations.add('Re-export from external modules is forbidden in rules.mjs');
  }

  // 2. Reject dynamic import(), require(), createRequire, getBuiltinModule.
  if (/\bimport\s*\(/.test(codeOnly)) {
    violations.add('Dynamic import() is forbidden in rules.mjs');
  }
  if (/(?:^|[^.\w$])require\s*\(/.test(codeOnly) || /\bcreateRequire\b/.test(codeOnly)) {
    violations.add('CommonJS require/createRequire is forbidden in rules.mjs');
  }
  if (/\bgetBuiltinModule\b/.test(withoutComments)) {
    violations.add('getBuiltinModule is forbidden in rules.mjs');
  }

  // 3. Reject direct & indirect eval (`eval(`, `(0, eval)(`, `globalThis.eval`, `["eval"]`).
  if (/(?:^|[^.\w$])eval\b(?!\s*:)/.test(codeOnly) || /['"]eval['"]/.test(withoutComments)) {
    violations.add('eval is forbidden in rules.mjs');
  }

  // 4. Reject Function constructor (`new Function`, `Function(`, `globalThis.Function`, `["Function"]`).
  if (
    /(?:^|[^.\w$])Function\s*\(/.test(codeOnly) ||
    /\bnew\s+Function\b/.test(codeOnly) ||
    /\.\s*Function\b/.test(codeOnly) ||
    /['"]Function['"]/.test(withoutComments)
  ) {
    violations.add('Dynamic Function constructor is forbidden in rules.mjs');
  }

  // 5. Reject constructor-chain escapes like `(() => {}).constructor(...)` or `fn['constructor'](...)`.
  if (
    /\.\s*constructor\s*\(/.test(codeOnly) ||
    /\[\s*['"]constructor['"]\s*\]\s*\(/.test(withoutComments)
  ) {
    violations.add('Function constructor prototype escape is forbidden in rules.mjs');
  }

  // 6. Reject standalone `process` identifier and Node builtin string references.
  if (/(?:^|[^.\w$])process\b(?!\s*:)/.test(codeOnly)) {
    violations.add('Node process global access is forbidden in rules.mjs');
  }
  if (
    /['"](?:node:[a-z0-9_/-]+|child_process|fs\/promises|worker_threads)['"]/.test(withoutComments) ||
    /(?:globalThis|global|self)\s*\[\s*['"`][^'"`]*process/.test(withoutComments)
  ) {
    violations.add('Forbidden Node builtin reference in rules.mjs');
  }

  return Array.from(violations);
}
