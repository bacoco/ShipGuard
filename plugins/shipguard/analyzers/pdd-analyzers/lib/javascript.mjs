import * as embedded from './embedded.mjs';
import { programs } from './javascript-programs.mjs';
import { locator, finding, literal, hasSpace, say, parameters } from './position.mjs';

const directives = new Set(parameters.javascript.directives);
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
  if (!ts) return { status: 'unavailable', reason: say('typescript-missing') };
  const file = ts.createSourceFile(`input${extension}`, text, ts.ScriptTarget.Latest, true, ts.ScriptKind[scriptKinds[extension]]);
  const at = locator(text);
  if (file.parseDiagnostics.length) {
    const first = file.parseDiagnostics[0];
    return { status: 'invalid', reason: say('js-syntax', { line: at(first.start).line, error: ts.flattenDiagnosticMessageText(first.messageText, ' ') }) };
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
      if (directives.has(statement.expression.text)) prologue.add(statement.expression);
    }
  };
  const isText = node => ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);
  const K = ts.SyntaxKind;
  const pure = item => {
    if (isText(item) || ts.isNumericLiteral(item) || ts.isBigIntLiteral(item) || ts.isRegularExpressionLiteral(item)) return true;
    if (item.kind === K.TrueKeyword || item.kind === K.FalseKeyword || item.kind === K.NullKeyword) return true;
    if (ts.isParenthesizedExpression(item) || ts.isVoidExpression(item) || ts.isTypeOfExpression(item)) return pure(item.expression);
    if (ts.isPrefixUnaryExpression(item)) return item.operator !== K.PlusPlusToken && item.operator !== K.MinusMinusToken && pure(item.operand);
    if (ts.isBinaryExpression(item)) return !(item.operatorToken.kind >= K.FirstAssignment && item.operatorToken.kind <= K.LastAssignment) && item.operatorToken.kind !== K.InKeyword && item.operatorToken.kind !== K.InstanceOfKeyword && pure(item.left) && pure(item.right);
    if (ts.isTemplateExpression(item)) return item.templateSpans.every(span => pure(span.expression));
    if (ts.isConditionalExpression(item)) return pure(item.condition) && pure(item.whenTrue) && pure(item.whenFalse);
    if (ts.isArrayLiteralExpression(item)) return item.elements.every(pure);
    return false;
  };
  const textual = item => isText(item) || ts.isTemplateExpression(item) || Boolean(item.forEachChild(textual));
  const left = [file];
  while (left.length) {
    const node = left.pop();
    if (isDoc(node)) continue;
    if (!jsxText.has(node.pos)) {
      for (const range of [...(ts.getLeadingCommentRanges(text, node.pos) ?? []), ...(ts.getTrailingCommentRanges(text, node.pos) ?? [])]) {
        if (seen.has(range.pos)) continue;
        seen.add(range.pos);
        findings.push(finding(at, 'comment', range.pos, range.end));
      }
    }
    if (ts.isSourceFile(node) || (ts.isBlock(node) && ts.isFunctionLike(node.parent))) markPrologue(node.statements);
    const said = ts.isExpressionStatement(node) ? ts.skipParentheses(node.expression) : null;
    if (said && pure(said) && textual(said) && !prologue.has(said)) {
      const mark = item => { inert.add(item); item.forEachChild(mark); };
      mark(said);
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
    const children = node.getChildren(file);
    for (let k = children.length - 1; k >= 0; k--) left.push(children[k]);
  }
  findings.sort((a, b) => a.line - b.line || a.column - b.column);
  let tables;
  try { tables = programs(ts, file, at); } catch { tables = { lost: true }; }
  return { status: findings.length ? 'violations' : 'clean', findings, inventory, programs: tables ? embedded.read(tables) : [] };
}

export async function program(text) {
  const ts = await load();
  if (!ts) return null;
  const file = ts.createSourceFile('probe.js', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  if (file.parseDiagnostics.length) return { program: false };
  const K = ts.SyntaxKind;
  const acting = new Set([K.CallExpression, K.NewExpression, K.VariableStatement, K.FunctionDeclaration, K.ClassDeclaration,
    K.ImportDeclaration, K.ExportDeclaration, K.ExportAssignment, K.ArrowFunction, K.FunctionExpression, K.ClassExpression,
    K.IfStatement, K.ForStatement, K.ForInStatement, K.ForOfStatement, K.WhileStatement, K.DoStatement, K.SwitchStatement,
    K.TryStatement, K.ThrowStatement, K.ReturnStatement, K.DeleteExpression, K.AwaitExpression, K.YieldExpression, K.ImportKeyword]);
  const acts = node => acting.has(node.kind) ||
    (ts.isBinaryExpression(node) && node.operatorToken.kind >= K.FirstAssignment && node.operatorToken.kind <= K.LastAssignment) ||
    ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken)) ||
    (ts.isTaggedTemplateExpression(node) && (ts.isIdentifier(node.tag) || ts.isPropertyAccessExpression(node.tag)) &&
      !(ts.isNoSubstitutionTemplateLiteral(node.template) && node.template.text === '')) ||
    Boolean(ts.forEachChild(node, acts));
  const loud = file.statements.find(acts);
  return loud ? { program: true, line: file.getLineAndCharacterOfPosition(loud.getStart(file)).line + 1 } : { program: false };
}
