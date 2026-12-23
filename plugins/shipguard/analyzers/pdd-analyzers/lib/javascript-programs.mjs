const flag = /^(-[A-Za-z]*[cepE][\s\S]*|--(eval|print|command|execute)(=[\s\S]*)?|-)$/;
const databases = new Set(['exec', 'prepare', 'query', 'execute', 'executeSql', 'run', 'all', 'get', 'each', 'raw', 'unsafe']);
const pages = { evaluate: 0, evaluateHandle: 0, evaluateAll: 0, addInitScript: 0, waitForFunction: 0, executeScript: 0, $eval: 1, $$eval: 1 };
const contexts = new Set(['runInContext', 'runInNewContext', 'runInThisContext', 'compileFunction', 'Script']);
const launchers = new Set(['spawn', 'spawnSync', 'execFile', 'execFileSync', 'execa', 'execaSync']);
const same = new Set(['trim', 'trimStart', 'trimEnd', 'replace', 'replaceAll', 'toString', 'normalize']);

export function programs(ts, file, at) {
  const { text } = file;
  const scopes = [{ parent: null, names: {} }], attributes = {}, returns = {}, calls = {}, sinks = [];
  const own = (table, key) => (Object.hasOwn(table, key) ? table[key] : (table[key] = []));
  const known = new Set();
  const nameOf = node => (node.name && ts.isIdentifier(node.name) ? node.name.text
    : node.parent && ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name) ? node.parent.name.text : null);
  const find = node => { if (ts.isFunctionLike(node) && nameOf(node)) known.add(nameOf(node)); ts.forEachChild(node, find); };
  find(file);

  const literal = (node, value, start, end) => {
    const runs = [], points = [];
    let cursor = start, count = 0;
    const mark = () => { const { line, column } = at(cursor); runs.push([count, line, column, 1]); };
    mark();
    while (cursor < end) {
      const escape = text[cursor] === '\\' ? /^\\(\r\n|x[0-9A-Fa-f]{2}|u\{[0-9A-Fa-f]+\}|u[0-9A-Fa-f]{4}|[0-7]{1,3}|[\s\S])/.exec(text.slice(cursor, cursor + 14)) : null;
      const character = escape ? null : String.fromCodePoint(text.codePointAt(cursor));
      const gone = escape && /^\\[\r\n\u2028\u2029]/.test(escape[0]);
      points.push(...(gone ? [] : [character]));
      count += gone ? 0 : 1;
      cursor += escape ? escape[0].length : character.length;
      if (escape || character === '\n') mark();
    }
    const characters = [...value];
    const matches = characters.length === points.length && points.every((point, index) => point === null || point === characters[index]);
    const { line, column } = at(node.getStart(file));
    return { text: value, runs: matches ? runs : [[0, line, column, 0]] };
  };

  let scope = 0;
  const value = node => {
    if (!node) return null;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return literal(node, node.text, node.getStart(file) + 1, node.end - 1);
    if (ts.isTemplateExpression(node)) {
      return { cat: [node.head, ...node.templateSpans.flatMap(span => [span.expression, span.literal])].map(part => (
        ts.isTemplateHead(part) || ts.isTemplateMiddle(part) ? literal(part, part.text, part.getStart(file) + 1, part.end - 2)
          : ts.isTemplateTail(part) ? literal(part, part.text, part.getStart(file) + 1, part.end - 1) : value(part))) };
    }
    if (ts.isTaggedTemplateExpression(node)) return value(node.template);
    if (ts.isParenthesizedExpression(node) || ts.isAwaitExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node)) return value(node.expression);
    if (ts.isBinaryExpression(node)) {
      const kind = node.operatorToken.kind;
      if (kind === ts.SyntaxKind.PlusToken) return { cat: [value(node.left), value(node.right)] };
      if (kind === ts.SyntaxKind.BarBarToken || kind === ts.SyntaxKind.QuestionQuestionToken || kind === ts.SyntaxKind.AmpersandAmpersandToken) return { any: [value(node.left), value(node.right)] };
      return null;
    }
    if (ts.isConditionalExpression(node)) return { any: [value(node.whenTrue), value(node.whenFalse)] };
    if (ts.isIdentifier(node)) return { ref: node.text, scope };
    if (ts.isArrayLiteralExpression(node)) return { list: node.elements.map(value) };
    if (ts.isObjectLiteralExpression(node)) return { list: node.properties.map(item => (ts.isPropertyAssignment(item) ? value(item.initializer) : null)) };
    if (ts.isSpreadElement(node)) return { spread: value(node.expression) };
    if (ts.isElementAccessExpression(node)) return { item: value(node.expression) };
    if (ts.isPropertyAccessExpression(node)) {
      if (node.name.text === 'execPath' && node.expression.getText(file) === 'process') return { text: 'node', runs: [[0, 1, 1, 0]] };
      return { attr: node.name.text };
    }
    if (ts.isCallExpression(node)) {
      const method = ts.isPropertyAccessExpression(node.expression);
      const name = method ? node.expression.name.text : node.expression.text;
      if (method && name === 'join' && node.arguments.length < 2) return { join: node.arguments.length ? value(node.arguments[0]) : { text: ',', runs: [[0, 1, 1, 0]] }, of: value(node.expression.expression) };
      if (method && name === 'concat') return { cat: [node.expression.expression, ...node.arguments].map(value) };
      if (known.has(name)) return { call: name };
      if (method && same.has(name)) return value(node.expression.expression);
    }
    return null;
  };
  const bind = (target, bound, append = false) => {
    if (ts.isIdentifier(target)) {
      let id = scope;
      while (append && id !== null && !Object.hasOwn(scopes[id].names, target.text)) id = scopes[id].parent;
      const names = own(scopes[id ?? scope].names, target.text);
      if (append && names.length) names.push({ cat: [names.pop(), bound] }); else names.push(bound);
    } else if (ts.isPropertyAccessExpression(target)) own(attributes, target.name.text).push(bound);
    else if (ts.isArrayBindingPattern(target) || ts.isObjectBindingPattern(target)) {
      for (const item of target.elements) if (item.name) bind(item.name, { item: bound });
    }
  };
  const flagged = items => items.some(item => ts.isStringLiteralLike(item) && flag.test(item.text));
  const call = node => {
    const args = node.arguments ?? [];
    const method = ts.isPropertyAccessExpression(node.expression);
    const name = method ? node.expression.name.text : node.expression.text;
    if (known.has(name)) own(calls, name).push({ args: args.map(value), named: {} });
    if (!args.length) return;
    if (method && databases.has(name)) sinks.push({ language: 'sql', of: value(args[0]) });
    if (method && Object.hasOwn(pages, name) && args[pages[name]]) sinks.push({ language: 'javascript', of: value(args[pages[name]]) });
    if (contexts.has(name) || (!method && name === 'eval')) sinks.push({ language: 'javascript', of: value(args[0]) });
    if (!method && name === 'Function') sinks.push({ language: 'javascript', of: value(args.at(-1)) });
    if (name === 'execSync' || (!method && name === 'exec')) sinks.push({ language: 'shell', of: value(args[0]) });
    const lists = args.filter(item => ts.isArrayLiteralExpression(item));
    if (launchers.has(name) || flagged([...args, ...lists.flatMap(item => [...item.elements])])) {
      const options = args.find(item => ts.isObjectLiteralExpression(item));
      const input = options?.properties.find(item => ts.isPropertyAssignment(item) && item.name.getText(file) === 'input');
      sinks.push({ argv: args.filter(item => item !== options).map((item, k) => (k ? { spread: value(item) } : value(item))), input: input ? value(input.initializer) : null });
    }
  };
  const visit = node => {
    const outer = scope;
    if (ts.isFunctionLike(node)) {
      const name = nameOf(node);
      scopes.push({ parent: scope, names: {} });
      scope = scopes.length - 1;
      node.parameters?.forEach((item, index) => {
        if (!ts.isIdentifier(item.name)) return;
        const names = own(scopes[scope].names, item.name.text);
        names.push({ param: name, index, name: item.name.text });
        if (item.initializer) names.push(value(item.initializer));
      });
      if (name && node.body && !ts.isBlock(node.body)) own(returns, name).push(value(node.body));
    } else if (ts.isVariableDeclaration(node)) {
      const loop = ts.isForOfStatement(node.parent.parent) ? node.parent.parent.expression : null;
      if (loop) bind(node.name, { item: value(loop) });
      else if (node.initializer) bind(node.name, value(node.initializer));
      if (scope === 0 && node.initializer && ts.isStringLiteralLike(node.initializer)) sinks.push({ language: 'sql', of: value(node.initializer), unproven: true });
    } else if (ts.isBinaryExpression(node) && (node.operatorToken.kind === ts.SyntaxKind.EqualsToken || node.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken)) {
      bind(node.left, value(node.right), node.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken);
    } else if (ts.isReturnStatement(node) && node.expression) {
      let host = node.parent;
      while (host && !ts.isFunctionLike(host)) host = host.parent;
      if (host && nameOf(host)) own(returns, nameOf(host)).push(value(node.expression));
    } else if (ts.isCallExpression(node) || ts.isNewExpression(node)) call(node);
    else if (ts.isArrayLiteralExpression(node) && flagged([...node.elements])) sinks.push({ argv: node.elements.map(value), input: null });
    ts.forEachChild(node, visit);
    scope = outer;
  };
  visit(file);
  return sinks.length ? { scopes, attributes, returns, calls, sinks } : null;
}
