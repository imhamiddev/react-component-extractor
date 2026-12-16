"use strict";
const path = require("node:path");
const ts = require("typescript");
const { internal } = require("./core");
const { open, freeName, withImports } = require("./common");

const callName = node => ts.isCallExpression(node) ? node.expression.getText().replace(/^React\./, "") : "";

// const x = ..., function x() {}, or a bare useEffect
function isLogic(s) {
  if (ts.isFunctionDeclaration(s)) return true;
  if (ts.isExpressionStatement(s)) return /^use(Layout|Insertion)?Effect$/.test(callName(s.expression));
  return ts.isVariableStatement(s) && Boolean(s.declarationList.flags & ts.NodeFlags.Const);
}

function declared(statement) {
  const names = [];
  const add = n => ts.isIdentifier(n) ? names.push(n.text) : n.elements.forEach(e => e.name && add(e.name));
  if (ts.isFunctionDeclaration(statement)) names.push(statement.name.text);
  if (ts.isVariableStatement(statement)) statement.declarationList.declarations.forEach(d => add(d.name));
  return names;
}

const usesHook = s => {
  let found = false;
  (function visit(n) {
    if (/^use(State|Reducer|Ref|Effect|LayoutEffect)$/.test(callName(n))) found = true;
    ts.forEachChild(n, visit);
  })(s);
  return found;
};

function has(node, test) {
  return test(node) || Boolean(ts.forEachChild(node, child => has(child, test) || undefined));
}

// only contiguous blocks move, so hooks and effects keep their order
function findRun(body) {
  const runs = [[]];
  for (const s of body.statements) {
    if (isLogic(s) && !has(s, n => ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n))) runs[runs.length - 1].push(s);
    else runs.push([]);
  }
  return runs.map(run => {
    while (run.length && !usesHook(run[0])) run = run.slice(1);
    return run;
  }).filter(run => run.length > 1 && run.some(usesHook)).sort((a, b) => b.length - a.length)[0];
}

function components(source) {
  const found = [];
  (function visit(n) {
    if (ts.isFunctionLike(n) && n.body && ts.isBlock(n.body)) {
      const name = n.name?.getText() || (ts.isVariableDeclaration(n.parent) ? n.parent.name.getText() : "");
      if (/^[A-Z]/.test(name) || (!name && ts.isSourceFile(n.parent))) found.push({ name, body: n.body });
    }
    ts.forEachChild(n, visit);
  })(source);
  return found;
}

function planHook(options) {
  const { input, code, ctx, source, isTs, dir } = open(options);
  const target = components(source)
    .filter(c => !options.component || c.name === options.component)
    .map(c => ({ ...c, run: findRun(c.body) }))
    .find(c => c.run);
  if (!target) return { files: [], hooks: [], skipped: [{ reason: "no block of hook logic found" }] };
  const { run, body } = target;
  const skip = reason => ({ files: [], hooks: [], skipped: [{ line: internal.lineOf(source, run[0].getStart(source)), reason }] });

  const inside = n => run.some(s => n.pos >= s.pos && n.end <= s.end);
  const imports = new Set(), params = new Map();
  for (const statement of run) {
    const reason = internal.unsafeReason(ctx, statement);
    // hook calls are expected here, the other reasons are not
    if (reason && reason !== "it calls a hook") return skip(reason);
    for (const ref of internal.outsideReferences(ctx, statement)) {
      if (inside(ref.declaration)) continue;
      if (internal.importDeclarationOf(ref.declaration)) imports.add(ref.name);
      else if (ts.isTypeAliasDeclaration(ref.declaration) || ts.isInterfaceDeclaration(ref.declaration)) return skip(`it needs the local type ${ref.name}`);
      else params.set(ref.name, ref);
    }
    if (has(statement, n => ts.isPropertyAccessExpression(n) && n.expression.getText() === "React")) imports.add("React");
  }

  const names = run.flatMap(declared);
  // values that are passed in must exist already and never change later
  for (const [param, ref] of params) {
    const d = ref.declaration;
    const local = d.pos >= body.pos && d.end <= body.end;
    if (local && d.pos >= run[run.length - 1].end) return skip(`${param} is declared after the block`);
    if (ts.isVariableDeclaration(d) && !(d.parent.flags & ts.NodeFlags.Const)) return skip(`${param} can be reassigned`);
  }
  // hoisted functions may be called above the block
  let early = false;
  (function visit(n) {
    if (n.pos >= run[0].pos) return;
    if (ts.isIdentifier(n) && names.includes(n.text)) early = true;
    ts.forEachChild(n, visit);
  })(body);
  if (early) return skip("something from the block is used above it");
  const used = new Set();
  (function visit(n) {
    if (run.includes(n)) return;
    if (ts.isIdentifier(n) && names.includes(n.text)) used.add(n.text);
    ts.forEachChild(n, visit);
  })(body);
  const returned = names.filter(n => used.has(n));

  const folder = path.join(dir, "hooks");
  const base = options.name || `use${internal.pascal(names[0] || target.name)}`;
  if (!/^use[A-Z0-9]\w*$/.test(base)) throw new Error("Hook names look like useSomething.");
  const name = freeName(source, folder, base);
  const args = [...params.keys()].sort();
  const signature = args.map(a => {
    if (!isTs) return a;
    const shared = new Set(), types = new Set();
    const type = internal.propType(ctx, params.get(a), shared, types);
    return `${a}: ${shared.size || types.size ? "any" : type}`;
  }).join(", ");

  const start = run[0].getStart(source), end = run[run.length - 1].end;
  const indent = code.slice(code.lastIndexOf("\n", start) + 1, start);
  const block = code.slice(start, end).split("\n").map(line => line.startsWith(indent) ? line.slice(indent.length) : line)
    .map(line => line.trim() ? `  ${line}` : line).join("\n");
  const result = returned.length ? `\n\n  return { ${returned.join(", ")} };` : "";
  const call = `${returned.length ? `const { ${returned.join(", ")} } = ` : ""}${name}(${args.join(", ")});`;

  const edits = [{ start, end, text: call }];
  const directive = withImports(source, edits, [`import ${name} from "./hooks/${name}";`]);
  const head = [directive, ...internal.buildImports(source, imports, dir, folder)].filter(Boolean);
  const hook = `${head.length ? `${head.join("\n")}\n\n` : ""}export default function ${name}(${signature}) {\n${block}${result}\n}\n`;
  return {
    files: [
      { path: path.join(folder, name + (isTs ? ".ts" : ".js")), content: hook, isNew: true },
      { path: input, content: internal.applyEdits(code, edits), isNew: false }
    ],
    hooks: [{ name, params: args, returns: returned }],
    skipped: []
  };
}

module.exports = { planHook };
