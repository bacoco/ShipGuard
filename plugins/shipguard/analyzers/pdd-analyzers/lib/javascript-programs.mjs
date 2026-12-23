const flag = /^(-[A-Za-z]*[cepE][\s\S]*|--(eval|print|command|execute)(=[\s\S]*)?|-)$/;
const sign = /--|\/\*|\*\/|\/\/|#|\n/;
const sure = new Set(['prepare', 'query', 'execute', 'executeSql', 'raw', 'unsafe']);
const vague = new Set(['exec', 'run', 'all', 'get', 'each']);
const pages = { evaluate: 0, evaluateHandle: 0, evaluateAll: 0, addInitScript: 0, waitForFunction: 0, executeScript: 0, $eval: 1, $$eval: 1 };
const shared = new Set(['evaluate', 'executeScript']);
const paged = new Set(['page', 'frame', 'tab', 'browser', 'locator', 'driver']);
const databases = new Set(['db', 'database', 'conn', 'connection', 'con', 'pool', 'sql', 'sqlite', 'knex', 'pg', 'mysql', 'transaction', 'trx', 'tx', 'cursor', 'cur', 'prisma']);
const contexts = new Set(['runInContext', 'runInNewContext', 'runInThisContext', 'compileFunction', 'Script']);
const launchers = new Set(['spawn', 'spawnSync', 'execFile', 'execFileSync', 'execa', 'execaSync']);
const changing = new Set(['pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill', 'copyWithin']);
const same = new Set(['trim', 'trimStart', 'trimEnd', 'toString', 'normalize']);

const merged = (...states) => {
  const live = states.filter(Boolean);
  if (!live.length) return null;
  const result = new Map(live[0]);
  for (const state of live.slice(1)) {
    for (const [key, held] of state) {
      const known = result.get(key);
      if (known !== held) result.set(key, known ? [...new Set([...known, ...held])] : held);
    }
  }
  return result;
};

export function programs(ts, file, at) {
  const { text } = file, K = ts.SyntaxKind;
  const scopes = [], vars = [], defs = [], classes = [], bases = [], loose = new Set(), returns = [], calls = [], sinks = [], names = new Set(), modules = new Set();
  const shells = /child_process/.test(text);
  let scope = null, state = new Map(), frames = [], current = null, owner = null, label = null;
  const own = (table, key) => (Object.hasOwn(table, key) ? table[key] : (table[key] = []));
  const moduleish = /\brequire\(|\bimport\(|promisify|child_process|\bcp\b|execa|\bvm\b/;
  const isText = node => ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);
  const functional = node => node && (ts.isArrowFunction(node) || ts.isFunctionExpression(node));
  const each = (root, see) => {
    const left = [root];
    while (left.length) {
      const node = left.pop(), held = [];
      if (see(node) === false) continue;
      ts.forEachChild(node, item => { held.push(item); });
      while (held.length) left.push(held.pop());
    }
  };
  const collect = node => {
    if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) && node.name) names.add(node.name.getText(file));
    if ((ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node) || ts.isPropertyAssignment(node)) && functional(node.initializer)) names.add(node.name.getText(file));
  };
  each(file, collect);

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

  const find = name => {
    for (let id = scope; id !== null; id = scopes[id].parent) {
      if (scopes[id].names.has(name)) return { key: scopes[id].names.get(name), inside: scopes[id].host === scopes[scope].host };
    }
    return null;
  };
  const reference = name => {
    const found = find(name);
    if (!found) return { any: [], name };
    return found.inside ? { var: found.key, defs: state?.get(found.key) ?? [], name } : { var: found.key, name };
  };
  const define = bound => { defs.push(bound); return defs.length - 1; };
  const assign = (name, bound) => {
    const found = find(name);
    if (!found) return;
    const id = define(bound);
    vars[found.key].defs.push(id);
    if (!found.inside) vars[found.key].shared = true;
    else state?.set(found.key, [id]);
  };
  const enter = (list, fresh) => {
    const outer = scope;
    scopes.push({ parent: outer, host: fresh ? scopes.length : scopes[outer].host, names: new Map() });
    scope = scopes.length - 1;
    for (const name of list) {
      vars.push({ defs: [], shared: false });
      scopes[scope].names.set(name, vars.length - 1);
    }
    return outer;
  };
  const bound = (target, found = []) => {
    if (ts.isIdentifier(target)) found.push(target.text);
    else target.elements?.forEach(item => { if (item.name) bound(item.name, found); });
    return found;
  };
  const hoisted = (root, found = []) => {
    each(root, node => {
      if (node !== root && (ts.isFunctionLike(node) || ts.isClassLike(node))) return false;
      if (ts.isVariableDeclarationList(node) && !(node.flags & ts.NodeFlags.BlockScoped)) node.declarations.forEach(item => bound(item.name, found));
    });
    return found;
  };
  const direct = statements => (statements ?? []).flatMap(node => {
    if (ts.isVariableStatement(node) && node.declarationList.flags & ts.NodeFlags.BlockScoped) return node.declarationList.declarations.flatMap(item => bound(item.name));
    if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) || ts.isEnumDeclaration(node)) && node.name) return [node.name.text];
    if (ts.isImportDeclaration(node) && node.importClause) {
      const { name, namedBindings: held } = node.importClause;
      return [name, ...(held ? (ts.isNamespaceImport(held) ? [held.name] : held.elements.map(item => item.name)) : [])].filter(Boolean).map(item => item.text);
    }
    return [];
  });
  const written = node => {
    const found = new Set();
    const target = item => { if (ts.isIdentifier(item)) found.add(item.text); else ts.forEachChild(item, target); };
    each(node, item => {
      if (ts.isFunctionLike(item)) return false;
      if (ts.isVariableDeclaration(item)) bound(item.name).forEach(name => found.add(name));
      if (ts.isBinaryExpression(item) && item.operatorToken.kind >= K.FirstAssignment && item.operatorToken.kind <= K.LastAssignment) target(item.left);
      if (ts.isForOfStatement(item) || ts.isForInStatement(item)) target(item.initializer);
      if (ts.isCallExpression(item) && ts.isPropertyAccessExpression(item.expression) && (item.expression.name.text === 'push' || changing.has(item.expression.name.text))) target(item.expression.expression);
      if (ts.isCallExpression(item) && item.expression.getText(file) === 'Object.assign' && item.arguments[0]) target(item.arguments[0]);
    });
    return found;
  };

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
    if (ts.isConditionalExpression(node)) {
      const choices = [];
      let left = node;
      for (; ts.isConditionalExpression(left); left = left.whenFalse) choices.push(value(left.whenTrue));
      return { any: [...choices, value(left)] };
    }
    if (ts.isNumericLiteral(node)) return { number: Math.min(Number(node.text), 1) };
    if (ts.isNewExpression(node)) return ts.isIdentifier(node.expression) && find(node.expression.text) ? { call: value(node.expression) } : null;
    if (ts.isIdentifier(node)) return reference(node.text);
    if (functional(node)) return { function: keyOf(node) };
    if (ts.isArrayLiteralExpression(node)) return { list: node.elements.map(value) };
    if (ts.isObjectLiteralExpression(node)) {
      return {
        list: node.properties.map(item => (ts.isPropertyAssignment(item) ? value(item.initializer) : ts.isShorthandPropertyAssignment(item) ? value(item.name) : ts.isMethodDeclaration(item) ? { function: keyOf(item) } : null)),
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
      if (method && name === 'repeat' && first) return { times: [value(node.expression.expression), value(first)] };
      if (method && same.has(name)) return value(node.expression.expression);
      if (!method && name && find(name)) return { call: value(node.expression) };
      if (method && /^replace(All)?$/.test(name)) return first && isText(first) && !sign.test(first.text) ? value(node.expression.expression) : { maybe: value(node.expression.expression) };
    }
    return null;
  };

  const keys = new Map();
  const keyOf = node => {
    if (!keys.has(node)) { keys.set(node, returns.length); returns.push([]); }
    return keys.get(node);
  };
  const bind = (target, held) => {
    if (ts.isIdentifier(target)) assign(target.text, held);
    else if (ts.isPropertyAccessExpression(target) && target.expression.kind === K.ThisKeyword && owner !== null) own(classes[owner], target.name.text).push(held);
    else if (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) {
      if (ts.isPropertyAccessExpression(target)) loose.add(target.name.text);
      if (ts.isIdentifier(target.expression)) assign(target.expression.text, { maybe: reference(target.expression.text) });
    } else if (ts.isArrayBindingPattern(target) || ts.isObjectBindingPattern(target)) {
      target.elements.forEach((item, index) => {
        if (!item.name) return;
        const key = ts.isArrayBindingPattern(target) ? index : named(item.propertyName ?? item.name);
        bind(item.name, held && !item.dotDotDotToken && key !== null ? { any: [{ item: held, key }, ...(item.initializer ? [value(item.initializer)] : [])] } : null);
      });
    } else ts.forEachChild(target, item => { if (ts.isIdentifier(item)) assign(item.text, null); });
  };
  const runner = node => {
    const called = node.expression;
    const held = !called ? null : ts.isIdentifier(called) ? called : ts.isPropertyAccessExpression(called) && ts.isIdentifier(called.expression) && /^(cp|child_?process|vm)$/i.test(called.expression.text) ? called.expression : null;
    const found = held && find(held.text);
    return { key: found?.key, own: found?.inside, reached: state?.get(found?.key) ?? [], now: Boolean(found?.inside && (state?.get(found.key) ?? []).some(id => !modules.has(id))) };
  };
  const flagged = items => items.some(item => ts.isStringLiteralLike(item) && flag.test(item.text));
  const sink = (node, entry) => { const { line, column } = at(node.getStart(file)); const on = entry.language && node.expression && ts.isPropertyAccessExpression(node.expression) ? { on: value(node.expression.expression), method: node.expression.name.text } : {}; sinks.push({ ...entry, ...on, runner: runner(node), at: [line, column] }); };
  const list = (node, items) => { if (flagged(items)) sink(node, { argv: items.map(value), input: null, unproven: true }); };
  const call = node => {
    const args = node.arguments ?? [];
    const method = ts.isPropertyAccessExpression(node.expression);
    const name = method ? node.expression.name.text : node.expression.text;
    const local = names.has(name);
    if (local || (!method && name && find(name))) calls.push({ callee: value(node.expression), args: args.map(value), named: {} });
    let held = method ? node.expression.expression : null;
    const changed = held && changing.has(name) ? held : held?.getText(file) === 'Object' && name === 'assign' ? args[0] : null;
    if (changed && ts.isIdentifier(changed)) assign(changed.text, { maybe: reference(changed.text) });
    if (name === 'exit' && held?.getText(file) === 'process') state = null;
    if (!args.length) return;
    if (held && name === 'push' && ts.isIdentifier(held)) assign(held.text, { list: [{ spread: reference(held.text) }, ...args.map(value)] });
    if (held && ts.isRegularExpressionLiteral(held)) return;
    const required = held && ts.isCallExpression(held) && /^require\(['"](node:)?child_process['"]\)$/.test(held.getText(file));
    if (held && ts.isCallExpression(held)) held = held.expression;
    const receiver = held ? (ts.isPropertyAccessExpression(held) ? held.name.text : ts.isIdentifier(held) ? held.text : '') : '';
    const words = (receiver.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+/g) ?? []).map(word => word.toLowerCase());
    const based = words.some(word => databases.has(word));
    const process = required || !method || /^(cp|child_?process)$/i.test(receiver);
    if (method && !process && (sure.has(name) || vague.has(name))) sink(node, { language: 'sql', of: value(args[0]), strict: !based, certain: based && !vague.has(name), unproven: vague.has(name) && !based });
    if (method && Object.hasOwn(pages, name) && args[pages[name]]) sink(node, { language: 'javascript', of: value(args[pages[name]]), unproven: shared.has(name) && !words.some(word => paged.has(word)) });
    if (contexts.has(name) || (!method && name === 'eval')) sink(node, { language: 'javascript', of: value(args[0]), certain: true });
    if (!method && name === 'Function') sink(node, { language: 'javascript', of: value(args.at(-1)), certain: true });
    if (shells && process && (name === 'execSync' || name === 'exec')) sink(node, { language: 'shell', of: value(args[0]) });
    if (launchers.has(name) && process) {
      const options = args.find(item => ts.isObjectLiteralExpression(item));
      const input = options?.properties.find(item => ts.isPropertyAssignment(item) && item.name.getText(file) === 'input');
      sink(node, { argv: args.slice(0, 2).filter(item => item !== options).map((item, k) => (k ? { spread: value(item) } : value(item))), input: input ? value(input.initializer) : null });
    } else if (ts.isStringLiteralLike(args[0]) && args[1] && ts.isArrayLiteralExpression(args[1]) && flagged([...args[1].elements])) {
      sink(node, { argv: [value(args[0]), { spread: value(args[1]) }], input: null, unproven: true });
    } else list(node, [...args]);
  };

  const branch = (from, run) => {
    state = from && new Map(from);
    run();
    return state;
  };
  const block = (statements, run) => {
    const outer = enter(direct(statements));
    hoist(statements);
    run();
    scope = outer;
  };
  const hoist = statements => {
    for (const item of statements ?? []) if (ts.isFunctionDeclaration(item) && item.name) assign(item.name.text, { function: keyOf(item) });
  };
  const visitAll = items => { for (const item of items ?? []) if (state || ts.isFunctionDeclaration(item)) visit(item); };
  const perform = node => {
    const key = keyOf(node), saved = [state, frames, current, owner, label];
    if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)) owner = null;
    const inner = node.body && ts.isBlock(node.body) ? node.body.statements : null;
    const outer = enter([...(node.parameters ?? []).flatMap(item => bound(item.name)), ...(node.body ? hoisted(node.body) : []), ...direct(inner)], true);
    [state, frames, current, label] = [new Map(), [], key, null];
    node.parameters?.forEach((item, index) => {
      if (item.initializer) visit(item.initializer);
      const received = item.dotDotDotToken ? null : { param: key, index, name: ts.isIdentifier(item.name) ? item.name.text : String(index) };
      bind(item.name, received && item.initializer ? { any: [received, value(item.initializer)] } : received);
    });
    if (inner) { hoist(inner); visitAll(inner); } else if (node.body) {
      visit(node.body);
      returns[key].push(value(node.body));
    }
    scope = outer;
    [state, frames, current, owner, label] = saved;
  };
  const loop = node => {
    const mark = label;
    label = null;
    const { initializer } = node;
    const outer = enter(initializer && ts.isVariableDeclarationList(initializer) && initializer.flags & ts.NodeFlags.BlockScoped ? initializer.declarations.flatMap(item => bound(item.name)) : []);
    const each = ts.isForOfStatement(node) || ts.isForInStatement(node);
    if (each) visit(node.expression);
    else if (ts.isForStatement(node) && initializer) visit(initializer);
    const around = [];
    for (const name of written(node)) {
      const found = find(name);
      if (!found?.inside || !state) continue;
      const phi = { any: [{ var: found.key, defs: state.get(found.key) ?? [] }] };
      const id = define(phi);
      vars[found.key].defs.push(id);
      state.set(found.key, [id]);
      around.push([found.key, id, phi]);
    }
    const test = ts.isForStatement(node) ? node.condition : each ? null : node.expression;
    const endless = ts.isForStatement(node) ? !test : test?.kind === K.TrueKeyword;
    if (test && !ts.isDoStatement(node)) visit(test);
    const before = state && new Map(state);
    const frame = { label: mark, loop: true, breaks: [], continues: [] };
    frames.push(frame);
    if (each) {
      const target = ts.isVariableDeclarationList(initializer) ? initializer.declarations[0].name : initializer;
      bind(target, ts.isForOfStatement(node) ? { item: value(node.expression), each: true } : null);
    }
    visit(node.statement);
    frames.pop();
    state = merged(state, ...frame.continues);
    if (ts.isDoStatement(node)) visit(test);
    if (node.incrementor) visit(node.incrementor);
    for (const [key, id, phi] of state ? around : []) phi.any.push({ var: key, defs: (state.get(key) ?? []).filter(item => item !== id) });
    state = merged(endless ? null : ts.isDoStatement(node) ? state : before, ...frame.breaks);
    scope = outer;
  };
  const jump = (node, kind) => {
    const frame = frames.findLast(item => (node.label ? item.label === node.label.text : item.loop || (kind === 'breaks' && item.cases)));
    frame?.[kind].push(state);
    state = null;
  };
  function visit(node) {
    if (ts.isClassLike(node)) {
      const outer = owner;
      node.heritageClauses?.forEach(visit);
      classes.push({});
      bases.push((node.heritageClauses ?? []).filter(item => item.token === K.ExtendsKeyword).flatMap(item => item.types.map(type => value(type.expression))));
      const id = classes.length - 1;
      if (node.name) assign(node.name.text, { owner: id });
      owner = id;
      for (const item of node.members) {
        const key = item.name ? named(item.name) : null;
        if (key && ts.isMethodDeclaration(item)) own(classes[id], key).push({ function: keyOf(item) });
        if (key && ts.isPropertyDeclaration(item) && item.initializer) own(classes[id], key).push(value(item.initializer));
      }
      node.members.forEach(visit);
      owner = outer;
    } else if (ts.isFunctionLike(node)) perform(node);
    else if (ts.isIfStatement(node)) {
      visit(node.expression);
      const from = state;
      state = merged(branch(from, () => visit(node.thenStatement)), branch(from, () => { if (node.elseStatement) visit(node.elseStatement); }));
    } else if (ts.isBlock(node) || ts.isModuleBlock(node)) block(node.statements, () => visitAll(node.statements));
    else if (ts.isIterationStatement(node, false)) loop(node);
    else if (ts.isLabeledStatement(node)) {
      label = node.label.text;
      const frame = { label, breaks: [], continues: [] };
      if (!ts.isIterationStatement(node.statement, false)) { frames.push(frame); label = null; }
      visit(node.statement);
      if (frames.at(-1) === frame) frames.pop();
      state = merged(state, ...frame.breaks);
    } else if (ts.isSwitchStatement(node)) {
      visit(node.expression);
      const from = state, frame = { label: null, cases: true, breaks: [], continues: [] };
      frames.push(frame);
      block(node.caseBlock.clauses.flatMap(item => [...item.statements]), () => {
        const start = state;
        for (const clause of node.caseBlock.clauses) {
          state = merged(start, state);
          if (clause.expression) visit(clause.expression);
          visitAll(clause.statements);
        }
      });
      frames.pop();
      state = merged(state, node.caseBlock.clauses.some(ts.isDefaultClause) ? null : from, ...frame.breaks);
    } else if (ts.isTryStatement(node)) {
      const from = state, mark = defs.length;
      const body = branch(from, () => visit(node.tryBlock));
      const within = from && new Map(from);
      for (const name of from ? written(node.tryBlock) : []) {
        const found = find(name);
        if (found?.inside) within.set(found.key, [...new Set([...(from.get(found.key) ?? []), ...vars[found.key].defs.filter(id => id >= mark)])]);
      }
      const caught = node.catchClause ? branch(within, () => {
        const target = node.catchClause.variableDeclaration?.name;
        const outer = enter(target ? bound(target) : []);
        visit(node.catchClause.block);
        scope = outer;
      }) : null;
      state = merged(body, caught);
      if (node.finallyBlock) {
        const alive = state;
        state = merged(alive, within);
        visit(node.finallyBlock);
        const ended = state;
        state = ended && alive;
        for (const name of state ? written(node.finallyBlock) : []) {
          const found = find(name);
          if (found?.inside && ended.has(found.key)) state.set(found.key, ended.get(found.key));
        }
      }
    } else if (ts.isBreakStatement(node)) jump(node, 'breaks');
    else if (ts.isContinueStatement(node)) jump(node, 'continues');
    else if (ts.isThrowStatement(node)) { visit(node.expression); state = null; } else if (ts.isReturnStatement(node)) {
      if (node.expression) {
        visit(node.expression);
        if (current !== null && state) returns[current].push(value(node.expression));
      }
      state = null;
    } else if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.PlusToken) {
      const parts = [];
      let left = node;
      for (; ts.isBinaryExpression(left) && left.operatorToken.kind === K.PlusToken; left = left.left) parts.push(left.right);
      visit(left);
      visitAll(parts.reverse());
    } else {
      ts.forEachChild(node, visit);
      after(node);
    }
  }
  const after = node => {
    if (ts.isVariableDeclaration(node)) {
      const mark = defs.length;
      if (node.initializer) bind(node.name, value(node.initializer));
      if (node.initializer && moduleish.test(node.initializer.getText(file).slice(0, 300))) for (let id = mark; id < defs.length; id++) modules.add(id);
      if (scopes[scope].parent === null && node.initializer && ts.isStringLiteralLike(node.initializer)) sink(node, { language: 'sql', of: value(node.initializer), unproven: true });
    } else if (ts.isBinaryExpression(node) && node.operatorToken.kind >= K.FirstAssignment && node.operatorToken.kind <= K.LastAssignment) {
      const kind = node.operatorToken.kind;
      bind(node.left, kind === K.EqualsToken ? value(node.right) : kind === K.PlusEqualsToken ? { cat: [value(node.left), value(node.right)] } : null);
    } else if (ts.isCallExpression(node) || ts.isNewExpression(node)) call(node);
    else if (ts.isArrayLiteralExpression(node)) list(node, [...node.elements]);
  };
  enter([...hoisted(file), ...direct(file.statements)], true);
  hoist(file.statements);
  visitAll(file.statements);
  const kept = sinks.filter(item => {
    const { key, own: near, reached, now } = item.runner;
    const moved = key !== undefined && (near ? vars[key].shared : vars[key].defs.some(id => !modules.has(id)));
    if (now || moved) {
      const held = key === undefined ? [] : (near ? reached : vars[key].defs).map(id => defs[id]);
      if (held.length && held.every(value => value?.function !== undefined)) return false;
      item.unproven = true;
    }
    delete item.runner;
    return true;
  });
  return kept.length ? { vars, defs, classes, bases, loose: [...loose], returns, calls, sinks: kept } : null;
}
