import fs from 'node:fs';
import path from 'node:path';

const TEST_FILE_RE = /\.(ts|tsx|mjs)$/i;
const CLAUSE_TAG_RE = /\[([A-Za-z0-9._-]+)\]/g;

function walkTestFiles(dirPath) {
  if (!fs.existsSync(dirPath)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkTestFiles(fullPath));
    } else if (entry.isFile() && TEST_FILE_RE.test(entry.name)) {
      results.push(fullPath);
    }
  }
  return results;
}

function extractStringLiterals(source) {
  const literals = [];
  let i = 0;
  const len = source.length;
  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && source[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      i += 1;
      let buf = '';
      while (i < len) {
        const cur = source[i];
        if (cur === '\\') {
          buf += source.slice(i, i + 2);
          i += 2;
          continue;
        }
        if (cur === quote) {
          i += 1;
          break;
        }
        buf += cur;
        i += 1;
      }
      literals.push(buf);
      continue;
    }
    i += 1;
  }
  return literals;
}

function collectTaggedClauses(testFiles) {
  const coverage = new Map();
  for (const filePath of testFiles) {
    const content = fs.readFileSync(filePath, 'utf8');
    const relPath = path.relative(process.cwd(), filePath);
    for (const literal of extractStringLiterals(content)) {
      for (const tagMatch of literal.matchAll(CLAUSE_TAG_RE)) {
        const clauseId = tagMatch[1];
        if (!clauseId) continue;
        const files = coverage.get(clauseId) ?? new Set();
        files.add(relPath);
        coverage.set(clauseId, files);
      }
    }
  }
  return coverage;
}

function checkGameCoverage(gameId) {
  const gameRulesDir = path.resolve(process.cwd(), 'games', gameId, 'rules');
  const clausesPath = path.join(gameRulesDir, 'kb', 'clauses.json');
  if (!fs.existsSync(clausesPath)) {
    console.error(`[clause-coverage] Missing clauses.json for "${gameId}": ${clausesPath}`);
    return false;
  }

  const raw = JSON.parse(fs.readFileSync(clausesPath, 'utf8'));
  const clauses = Array.isArray(raw.clauses) ? raw.clauses : [];
  const testable = clauses.filter(
    (entry) => entry && entry.testable !== false && typeof entry.clauseId === 'string',
  );

  const testDir = path.join(gameRulesDir, 'tests');
  const testFiles = walkTestFiles(testDir);
  const tagged = collectTaggedClauses(testFiles);

  const uncovered = testable.filter((entry) => !tagged.has(entry.clauseId));
  const coveredCount = testable.length - uncovered.length;

  console.log(
    `[clause-coverage] ${gameId}: ${coveredCount}/${testable.length} testable clauses covered across ${testFiles.length} test file(s).`,
  );

  if (uncovered.length > 0) {
    console.error(
      `[clause-coverage] Uncovered clauses for "${gameId}": ${uncovered.map((c) => c.clauseId).join(', ')}`,
    );
    return false;
  }
  return true;
}

function discoverGameIds() {
  const gamesDir = path.resolve(process.cwd(), 'games');
  if (!fs.existsSync(gamesDir)) return [];
  return fs
    .readdirSync(gamesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((name) => fs.existsSync(path.join(gamesDir, name, 'rules', 'kb', 'clauses.json')));
}

function main() {
  const args = process.argv.slice(2).filter((arg) => arg !== '--all');
  const gameIds = args.length > 0 ? args : discoverGameIds();
  if (gameIds.length === 0) {
    console.error('[clause-coverage] No games with rules/kb/clauses.json found.');
    process.exit(1);
  }

  let allOk = true;
  for (const gameId of gameIds) {
    if (!checkGameCoverage(gameId)) {
      allOk = false;
    }
  }
  process.exit(allOk ? 0 : 1);
}

main();
