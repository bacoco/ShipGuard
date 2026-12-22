import { locator, finding, literal, hasSpace } from './position.mjs';

const scriptKinds = { '.js': 'JS', '.mjs': 'JS', '.cjs': 'JS', '.jsx': 'JSX', '.ts': 'TS', '.mts': 'TS', '.cts': 'TS', '.tsx': 'TSX' };
export const extensions = Object.keys(scriptKinds);

let compiler;
async function load() {
  if (compiler === undefined) {
    try { compiler = (await import('typescript')).default; } catch { compiler = null; }
  }
  return compiler;
}

export async function analyze(text, extension) {
  const ts = await load();
  if (!ts) return { status: 'unavailable', reason: 'the typescript dependency of pdd-analyzers is not installed' };
  const file = ts.createSourceFile(`input${extension}`, text, ts.ScriptTarget.Latest, true, ts.ScriptKind[scriptKinds[extension]]);
  const at = locator(text);
  if (file.parseDiagnostics.length) {
    const first = file.parseDiagnostics[0];
    return { status: 'invalid', reason: `syntax at ${at(first.start).line}: ${ts.flattenDiagnosticMessageText(first.messageText, ' ')}` };
  }
  const findings = [], inventory = [];
  const shebang = ts.getShebang(text);
  if (shebang) findings.push(finding(at, 'shebang', 0, shebang.length));
  const jsxText = new Set(), prologue = new Set(), inert = new Set(), seen = new Set();
  const isDoc = node => node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode;
  const collect = node => {
    if (isDoc(node)) return;
    if (node.kind === ts.SyntaxKind.JsxText) jsxText.add(node.pos);
    node.getChildren(file).forEach(collect);
  };
  collect(file);
  const markPrologue = statements => {
    for (const statement of statements) {
      if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression)) break;
      prologue.add(statement.expression);
    }
  };
  const isText = node => ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);
  const visit = node => {
    if (isDoc(node)) return;
    if (!jsxText.has(node.pos)) {
      for (const range of [...(ts.getLeadingCommentRanges(text, node.pos) ?? []), ...(ts.getTrailingCommentRanges(text, node.pos) ?? [])]) {
        if (seen.has(range.pos)) continue;
        seen.add(range.pos);
        findings.push(finding(at, 'comment', range.pos, range.end));
      }
    }
    if (ts.isSourceFile(node) || (ts.isBlock(node) && ts.isFunctionLike(node.parent))) markPrologue(node.statements);
    if (ts.isExpressionStatement(node) && isText(node.expression) && !prologue.has(node.expression)) {
      inert.add(node.expression);
      findings.push(finding(at, 'inert-string', node.getStart(file), node.end));
    } else if (prologue.has(node)) {
      inventory.push(literal(at, node.getStart(file), node.end, 'directive'));
    } else if (isText(node) && !inert.has(node) && hasSpace(node.text)) {
      inventory.push(literal(at, node.getStart(file), node.end));
    } else if (ts.isTemplateExpression(node) && [node.head, ...node.templateSpans.map(span => span.literal)].some(part => hasSpace(part.text))) {
      inventory.push(literal(at, node.getStart(file), node.end));
    } else if (node.kind === ts.SyntaxKind.JsxText && !node.containsOnlyTriviaWhiteSpaces && hasSpace(node.text.trim())) {
      inventory.push(literal(at, node.pos, node.end));
    }
    node.getChildren(file).forEach(visit);
  };
  visit(file);
  findings.sort((a, b) => a.line - b.line || a.column - b.column);
  return { status: findings.length ? 'violations' : 'clean', findings, inventory };
}
