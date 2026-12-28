import { parse } from '@babel/parser';

const SKIP = new Set(['loc', 'start', 'end', 'extra', 'errors', 'comments', 'tokens', 'leadingComments', 'trailingComments', 'innerComments']);

function pluginSets(file) {
  const common = ['decorators-legacy', 'decoratorAutoAccessors', 'explicitResourceManagement'];
  if (/\.tsx$/.test(file)) return [['typescript', 'jsx', ...common]];
  if (/\.[mc]?ts$/.test(file)) return [['typescript', ...common]];
  return [['jsx', ...common], ['jsx', 'flow', ...common], ['typescript', ...common]];
}

function parseCode(code, file) {
  let failure;
  for (const plugins of pluginSets(file)) {
    try {
      return parse(code, {
        sourceType: 'unambiguous',
        allowReturnOutsideFunction: true,
        allowAwaitOutsideFunction: true,
        allowUndeclaredExports: true,
        allowSuperOutsideMethod: true,
        plugins,
      });
    } catch (e) {
      failure ??= e;
    }
  }
  throw failure;
}

/** The value of a string that is fully written in the code, or null. */
function constant(n, known = new Map()) {
  if (!n) return null;
  if (n.type === 'Identifier') return known.get(n.name) ?? null;
  if (n.type === 'StringLiteral') return n.value;
  if (n.type === 'TemplateLiteral' && n.expressions.length === 0) return n.quasis[0].value.cooked ?? null;
  if (n.type === 'TaggedTemplateExpression' && n.quasi.expressions.length === 0 && n.tag.type === 'MemberExpression' && n.tag.object.name === 'String' && n.tag.property.name === 'raw') {
    return n.quasi.quasis[0].value.raw;
  }
  if (n.type === 'BinaryExpression' && n.operator === '+') {
    const l = constant(n.left, known);
    const r = constant(n.right, known);
    return l === null || r === null ? null : l + r;
  }
  return null;
}

function nameOf(n) {
  const key = n.type === 'AssignmentExpression' ? (n.left.property ?? n.left) : (n.id ?? n.key);
  if (!key || (!/Declarat|Method|Property|Function|Class/.test(n.type) && n.type !== 'AssignmentExpression')) return null;
  return key.name ?? key.id?.name ?? (key.value === undefined ? null : String(key.value));
}

/** Top-level `const NAME = "text"` strings, so `RegExp(NAME)` can be read too. */
function constants(program) {
  const known = new Map();
  for (const s of program.body) {
    const d = s.type === 'ExportNamedDeclaration' ? s.declaration : s;
    if (d?.type !== 'VariableDeclaration' || d.kind !== 'const') continue;
    for (const v of d.declarations) {
      const value = v.id.type === 'Identifier' ? constant(v.init, known) : null;
      if (value !== null) known.set(v.id.name, value);
    }
  }
  // A name bound a second time anywhere (a parameter, another variable) may not mean this constant.
  const bound = new Map();
  if (known.size > 0) for (const name of boundNames(program)) bound.set(name, (bound.get(name) ?? 0) + 1);
  for (const name of [...known.keys()]) if (bound.get(name) !== 1) known.delete(name);
  return known;
}

const childrenOf = (n) => Object.entries(n).flatMap(([k, v]) => (SKIP.has(k) || v === null || typeof v !== 'object' ? [] : (Array.isArray(v) ? v : [v]).filter((c) => typeof c?.type === 'string')));

/** Every name that some declaration or parameter introduces. */
function* boundNames(program) {
  const stack = [program];
  while (stack.length > 0) {
    const n = stack.pop();
    const patterns = [...(n.params ?? []), n.param, /^(?:VariableDeclarator|(?:Function|Class)(?:Declaration|Expression))$/.test(n.type) ? n.id : null];
    while (patterns.length > 0) {
      const p = patterns.pop();
      if (p?.type === 'Identifier') yield p.name;
      else if (p) patterns.push(...(p.properties ?? []).map((x) => x.value ?? x), ...(p.elements ?? []), p.argument, p.left, p.parameter);
    }
    for (const c of childrenOf(n)) stack.push(c);
  }
}

/** Finds every regex in a JavaScript or TypeScript file. */
export function extractJs(code, file) {
  let ast;
  try {
    ast = parseCode(code, file);
  } catch (e) {
    return { regexes: [], dynamic: [], error: String(e.message).split('\n')[0].slice(0, 160) };
  }
  const known = constants(ast.program);
  const regexes = [];
  const dynamic = [];
  const push = (n, source, flags, path) => {
    regexes.push({ lang: 'js', source, flags, method: 'search', line: n.loc.start.line, col: n.loc.start.column + 1, context: path.join('/') });
  };
  // An explicit stack: generated files can nest deeper than the call stack allows.
  const stack = [[ast.program, []]];
  while (stack.length > 0) {
    const [n, path] = stack.pop();
    if (n.type === 'RegExpLiteral') {
      push(n, n.pattern, n.flags, path);
    } else if ((n.type === 'NewExpression' || n.type === 'CallExpression') && n.callee.type === 'Identifier' && n.callee.name === 'RegExp' && n.arguments.length > 0) {
      const [p, f] = n.arguments;
      const source = constant(p, known);
      const flags = f ? constant(f, known) : '';
      if (source !== null && flags !== null) push(n, source, flags, path);
      else if (p.type !== 'RegExpLiteral' || f) dynamic.push({ line: n.loc.start.line, text: code.slice(n.start, n.end), context: path.join('/') });
    }
    const name = nameOf(n);
    const inner = name ? [...path, name] : path;
    for (const c of childrenOf(n)) stack.push([c, inner]);
  }
  const byPlace = (a, b) => a.line - b.line || (a.col ?? 0) - (b.col ?? 0);
  return { regexes: regexes.sort(byPlace), dynamic: dynamic.sort(byPlace) };
}
