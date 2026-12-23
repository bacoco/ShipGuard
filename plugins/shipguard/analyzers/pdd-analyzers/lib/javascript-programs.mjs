const flag = /^(-[A-Za-z]*[cepE][\s\S]*|--(eval|print|command|execute)(=[\s\S]*)?|-)$/;
const sign = /--|\/\*|\*\/|\/\/|#|\n/;
const databases = new Set(['exec', 'prepare', 'query', 'execute', 'executeSql', 'run', 'all', 'get', 'each', 'raw', 'unsafe']);
const pages = { evaluate: 0, evaluateHandle: 0, evaluateAll: 0, addInitScript: 0, waitForFunction: 0, executeScript: 0, $eval: 1, $$eval: 1 };
const paged = /page|frame|tab|browser|locator|driver|element|handle|worker/i;
const contexts = new Set(['runInContext', 'runInNewContext', 'runInThisContext', 'compileFunction', 'Script']);
const launchers = new Set(['spawn', 'spawnSync', 'execFile', 'execFileSync', 'execa', 'execaSync']);
const same = new Set(['trim', 'trimStart', 'trimEnd', 'toString', 'normalize']);

export function programs(ts, file, at) {
  const { text } = file, K = ts.SyntaxKind;
  const scopes = [{ parent: null, host: 0, class: null, names: {} }], blocks = [[null, null, 0, false]];
  const classes = [], returns = [], calls = [], sinks = [], names = new Set();
  const shells = /child_process/.test(text);
  let scope = 0, block = 0, clock = 0, current = null, owner = null;
  const own = (table, key) => (Object.hasOwn(table, key) ? table[key] : (table[key] = []));
  const isText = node => ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);
  const functional = node => node && (ts.isArrowFunction(node) || ts.isFunctionExpression(node));
  const collect = node => {
    if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) && node.name) names.add(node.name.getText(file));
    if ((ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node) || ts.isPropertyAssignment(node)) && functional(node.initializer)) names.add(node.name.getText(file));
    ts.forEachChild(node, collect);
  };
  collect(file);

  const literal = (node, start, end) => {
    const runs = [], points = [], template = text[start - 1] !== '"' && text[start - 1] !== "'";
    let cursor = start, count = 0;
    const mark = () => { const { line, column } = at(cursor); runs.push([count, line, column, 1]); };
    mark();
    while (cursor < end) {
      const escape = text[cursor] === '\\' ? /^\\(\r\n|x[0-9A-Fa-f]{2}|u\{[0-9A-Fa-f]+\}|u[0-9A-Fa-f]{4}|[0-7]{1,3}|[\s\S])/u.exec(text.slice(cursor, cursor + 14)) : null;
      const line = template && !escape && text[cursor] === '\r';
      const character = escape ? null : line ? '\n' : String.fromCodePoint(text.codePointAt(cursor));
      const gone = escape && /^\\[\r\n\u2028\u2029]/.test(escape[0]);
      if (!gone) { points.push(character); count++; }
      cursor += escape ? escape[0].length : line && text[cursor + 1] === '\n' ? 2 : character.length;
      if (escape || character === '\n') mark();
    }
    const characters = [...node.text];
    const matches = characters.length === points.length && points.every((point, index) => point === null || point === characters[index]);
    const { line, column } = at(node.getStart(file));
    return { text: node.text, runs: matches ? runs : [[0, line, column, 0]] };
  };
  const named = node => (ts.isIdentifier(node) || ts.isStringLiteral(node) || ts.isNumericLiteral(node) || ts.isPrivateIdentifier(node) ? node.text : null);

  const value = node => {
    if (!node) return null;
    if (isText(node)) return literal(node, node.getStart(file) + 1, node.end - 1);
    if (ts.isTemplateExpression(node)) {
      return { cat: [node.head, ...node.templateSpans.flatMap(span => [span.expression, span.literal])].map(part => (
        ts.isTemplateHead(part) || ts.isTemplateMiddle(part) ? literal(part, part.getStart(file) + 1, part.end - 2)
          : ts.isTemplateTail(part) ? literal(part, part.getStart(file) + 1, part.end - 1) : value(part))) };
    }
    if (ts.isTaggedTemplateExpression(node)) return /^(sql|dedent|String\.raw|outdent)$/i.test(node.tag.getText(file)) ? value(node.template) : null;
    if (ts.isParenthesizedExpression(node) || ts.isAwaitExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node)) return value(node.expression);
    if (ts.isBinaryExpression(node)) {
      const kind = node.operatorToken.kind;
      if (kind === K.PlusToken) {
        const parts = [];
        let left = node;
        for (; ts.isBinaryExpression(left) && left.operatorToken.kind === K.PlusToken; left = left.left) parts.unshift(left.right);
        return { cat: [left, ...parts].map(value) };
      }
      return kind === K.BarBarToken || kind === K.QuestionQuestionToken || kind === K.AmpersandAmpersandToken ? { any: [value(node.left), value(node.right)] } : null;
    }
    if (ts.isConditionalExpression(node)) return { any: [value(node.whenTrue), value(node.whenFalse)] };
    if (ts.isIdentifier(node)) return { ref: node.text, scope, pos: ++clock, block };
    if (functional(node)) return { function: define(node) };
    if (ts.isArrayLiteralExpression(node)) return { list: node.elements.map(value) };
    if (ts.isObjectLiteralExpression(node)) {
      return {
        list: node.properties.map(item => (ts.isPropertyAssignment(item) ? value(item.initializer) : ts.isShorthandPropertyAssignment(item) ? value(item.name) : ts.isMethodDeclaration(item) ? { function: define(item) } : null)),
        keys: node.properties.map(item => (item.name ? named(item.name) : null)),
      };
    }
    if (ts.isSpreadElement(node)) return { spread: value(node.expression) };
    if (ts.isElementAccessExpression(node)) {
      const key = node.argumentExpression;
      return { item: value(node.expression), key: ts.isNumericLiteral(key) ? Number(key.text) : isText(key) ? key.text : null };
    }
    if (ts.isPropertyAccessExpression(node)) {
      if (node.name.text === 'execPath' && node.expression.getText(file) === 'process') return { text: 'node', runs: [[0, 1, 1, 0]] };
      if (node.expression.kind === K.ThisKeyword) return owner === null ? null : { attr: node.name.text, class: owner };
      return { item: value(node.expression), key: node.name.text };
    }
    if (ts.isCallExpression(node)) {
      const method = ts.isPropertyAccessExpression(node.expression);
      const name = method ? node.expression.name.text : node.expression.text;
      const [first] = node.arguments;
      if (method && name === 'join' && node.arguments.length < 2) return { join: first ? value(first) : { text: ',', runs: [[0, 1, 1, 0]] }, of: value(node.expression.expression) };
      if (method && name === 'concat') return { cat: [node.expression.expression, ...node.arguments].map(value) };
      if (names.has(name)) return { call: value(node.expression) };
      if (method && (same.has(name) || (/^replace(All)?$/.test(name) && first && isText(first) && !sign.test(first.text)))) return value(node.expression.expression);
    }
    return null;
  };

  const defined = new Map();
  const define = node => {
    if (!defined.has(node)) {
      defined.set(node, returns.length);
      returns.push([]);
    }
    return defined.get(node);
  };
  const declare = (name, bound, variable = false) => {
    let id = scope;
    while (variable && scopes[id].inner) id = scopes[id].parent;
    own(scopes[id].names, name).push([++clock, block, bound]);
  };
  const assign = (name, bound) => {
    let id = scope;
    while (id !== null && !Object.hasOwn(scopes[id].names, name)) id = scopes[id].parent;
    const place = scopes[id ?? 0];
    own(place.names, name).push([++clock, place.host === scopes[scope].host ? block : 0, bound]);
  };
  const bind = (target, bound, put) => {
    if (ts.isIdentifier(target)) put(target.text, bound);
    else if (ts.isPropertyAccessExpression(target) && target.expression.kind === K.ThisKeyword && owner !== null) own(classes[owner], target.name.text).push(bound);
    else if (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) {
      if (ts.isIdentifier(target.expression)) assign(target.expression.text, null);
    } else if (ts.isArrayBindingPattern(target) || ts.isObjectBindingPattern(target)) {
      target.elements.forEach((item, index) => {
        if (!item.name) return;
        const key = ts.isArrayBindingPattern(target) ? index : named(item.propertyName ?? item.name);
        bind(item.name, bound && !item.dotDotDotToken && key !== null ? { any: [{ item: bound, key }, ...(item.initializer ? [value(item.initializer)] : [])] } : null, put);
      });
    } else ts.forEachChild(target, item => { if (ts.isIdentifier(item)) put(item.text, null); });
  };
  const flagged = items => items.some(item => ts.isSpreadElement(item) || (ts.isStringLiteralLike(item) && flag.test(item.text)));
  const sink = (node, entry) => { const { line, column } = at(node.getStart(file)); sinks.push({ ...entry, at: [line, column] }); };
  const call = node => {
    const args = node.arguments ?? [];
    const method = ts.isPropertyAccessExpression(node.expression);
    const name = method ? node.expression.name.text : node.expression.text;
    const local = names.has(name);
    if (local) calls.push({ callee: value(node.expression), args: args.map(value), named: {} });
    if (!args.length) return;
    const receiver = method ? node.expression.expression.getText(file).slice(-60) : '';
    if (method && databases.has(name)) sink(node, { language: 'sql', of: value(args[0]) });
    if (method && Object.hasOwn(pages, name) && args[pages[name]] && (name !== 'evaluate' || paged.test(receiver))) sink(node, { language: 'javascript', of: value(args[pages[name]]) });
    if ((contexts.has(name) && (method || !local)) || (!method && !local && name === 'eval')) sink(node, { language: 'javascript', of: value(args[0]) });
    if (!method && name === 'Function') sink(node, { language: 'javascript', of: value(args.at(-1)) });
    if (shells && !local && (name === 'execSync' || (!method && name === 'exec'))) sink(node, { language: 'shell', of: value(args[0]) });
    const lists = args.filter(item => ts.isArrayLiteralExpression(item));
    if (launchers.has(name) || flagged([...args, ...lists.flatMap(item => [...item.elements])])) {
      const options = args.find(item => ts.isObjectLiteralExpression(item));
      const input = options?.properties.find(item => ts.isPropertyAssignment(item) && item.name.getText(file) === 'input');
      sink(node, { argv: args.filter(item => item !== options).map((item, k) => (k ? { spread: value(item) } : value(item))), input: input ? value(input.initializer) : null });
    }
  };

  const nested = (node, statement, branch, exclusive = false) => {
    if (!node) return;
    const outer = block;
    blocks.push([outer, statement.pos, branch, exclusive]);
    block = blocks.length - 1;
    visit(node);
    block = outer;
  };
  const within = (extra, run) => {
    const outer = scope;
    scopes.push({ parent: outer, host: scopes[outer].host, class: null, names: {}, ...extra });
    scope = scopes.length - 1;
    run();
    scope = outer;
  };
  const hoist = statements => {
    for (const item of statements ?? []) if (ts.isFunctionDeclaration(item) && item.name) own(scopes[scope].names, item.name.text).push([0, block, { function: define(item) }]);
  };
  const enter = node => {
    const key = define(node), saved = [block, current, owner];
    if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)) owner = null;
    within({ host: scopes.length }, () => {
      blocks.push([null, null, 0, false]);
      block = blocks.length - 1;
      current = key;
      node.parameters?.forEach((item, index) => {
        if (item.initializer) visit(item.initializer);
        if (!ts.isIdentifier(item.name) || item.dotDotDotToken) {
          bind(item.name, item.dotDotDotToken ? null : { param: key, index, name: String(index) }, declare);
          return;
        }
        const received = { param: key, index, name: item.name.text };
        declare(item.name.text, item.initializer ? { any: [received, value(item.initializer)] } : received);
      });
      if (node.body && ts.isBlock(node.body)) {
        hoist(node.body.statements);
        node.body.statements.forEach(visit);
      } else if (node.body) {
        visit(node.body);
        returns[key].push(value(node.body));
      }
    });
    [block, current, owner] = saved;
  };
  function visit(node) {
    if (ts.isClassLike(node)) {
      const outer = owner;
      classes.push({});
      const id = classes.length - 1;
      if (node.name) declare(node.name.text, { owner: id });
      owner = id;
      for (const item of node.members) {
        const key = item.name ? named(item.name) : null;
        if (key && ts.isMethodDeclaration(item)) own(classes[id], key).push({ function: define(item) });
        if (key && ts.isPropertyDeclaration(item) && item.initializer) own(classes[id], key).push(value(item.initializer));
      }
      node.members.forEach(visit);
      owner = outer;
      return;
    }
    if (ts.isFunctionLike(node)) { enter(node); return; }
    if (ts.isIfStatement(node)) {
      visit(node.expression);
      nested(node.thenStatement, node, 0, true);
      nested(node.elseStatement, node, 1, true);
      return;
    }
    if (ts.isBlock(node) || ts.isCaseBlock(node) || ts.isModuleBlock(node)) {
      within({ inner: true }, () => { hoist(node.statements); ts.forEachChild(node, visit); });
      return;
    }
    if (ts.isIterationStatement(node, false)) {
      within({ inner: true }, () => {
        if (ts.isForOfStatement(node) || ts.isForInStatement(node)) {
          visit(node.expression);
          const target = ts.isVariableDeclarationList(node.initializer) ? node.initializer.declarations[0].name : node.initializer;
          bind(target, ts.isForOfStatement(node) ? { item: value(node.expression), each: true } : null, ts.isVariableDeclarationList(node.initializer) ? declare : assign);
        } else ts.forEachChild(node, item => { if (item !== node.statement) visit(item); });
        nested(node.statement, node, 0);
      });
      return;
    }
    if (ts.isTryStatement(node)) {
      nested(node.tryBlock, node, 0);
      if (node.catchClause) {
        within({ inner: true }, () => {
          if (node.catchClause.variableDeclaration) bind(node.catchClause.variableDeclaration.name, null, declare);
          nested(node.catchClause.block, node, 1);
        });
      }
      if (node.finallyBlock) visit(node.finallyBlock);
      return;
    }
    ts.forEachChild(node, visit);
    if (ts.isVariableDeclaration(node)) {
      if (node.initializer) bind(node.name, value(node.initializer), (name, bound) => declare(name, bound, !(node.parent.flags & ts.NodeFlags.BlockScoped)));
      else if (ts.isIdentifier(node.name)) own(scopes[scope].names, node.name.text);
      if (scope === 0 && node.initializer && ts.isStringLiteralLike(node.initializer)) sink(node, { language: 'sql', of: value(node.initializer), unproven: true });
    } else if (ts.isImportClause(node) || ts.isImportSpecifier(node) || ts.isNamespaceImport(node)) {
      if (node.name) declare(node.name.text, null);
    } else if (ts.isBinaryExpression(node) && node.operatorToken.kind >= K.FirstAssignment && node.operatorToken.kind <= K.LastAssignment) {
      const kind = node.operatorToken.kind;
      bind(node.left, kind === K.EqualsToken ? value(node.right) : kind === K.PlusEqualsToken ? { cat: [value(node.left), value(node.right)] } : null, assign);
    } else if (ts.isReturnStatement(node) && node.expression && current !== null) returns[current].push(value(node.expression));
    else if (ts.isCallExpression(node) || ts.isNewExpression(node)) call(node);
    else if (ts.isArrayLiteralExpression(node) && flagged([...node.elements])) sink(node, { argv: node.elements.map(value), input: null });
  }
  hoist(file.statements);
  ts.forEachChild(file, visit);
  return sinks.length ? { scopes, blocks, classes, returns, calls, sinks } : null;
}
