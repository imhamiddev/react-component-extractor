"use strict";
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const DEFAULT_THRESHOLD = 30;
const SEMANTIC = { aside: "Sidebar", header: "Header", footer: "Footer", nav: "Navigation", form: "Form", table: "Table", main: "MainContent", section: "Section", ul: "List", ol: "List", dialog: "Dialog", article: "Article" };
const UTILITY_CLASS = /^(flex|grid|block|inline|hidden|relative|absolute|fixed|sticky|container|row|col|[mp][trblxy]?-|[wh]-|min-|max-|text-|bg-|border|rounded|shadow|gap-|space-|items-|justify-|font-|sm:|md:|lg:|xl:|d-)/;

const isJsx = node => ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node);
const opening = node => ts.isJsxElement(node) ? node.openingElement : node;
const contains = (outer, inner) => inner.pos >= outer.pos && inner.end <= outer.end;
const pascal = text => (text.match(/[A-Za-z0-9]+/g) || []).map(w => w[0].toUpperCase() + w.slice(1)).join("");

function loadCompilerOptions(file) {
  const config = ts.findConfigFile(path.dirname(file), ts.sys.fileExists);
  let options = {};
  if (config) {
    const parsed = ts.parseJsonConfigFileContent(ts.readConfigFile(config, ts.sys.readFile).config || {}, ts.sys, path.dirname(config));
    options = parsed.options;
  }
  return { strict: true, target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, ...options, jsx: ts.JsxEmit.Preserve, allowJs: true, noEmit: true, skipLibCheck: true };
}

/** Parse one file (optionally with unsaved editor text) and give access to the type checker. */
function analyze(file, code) {
  const options = loadCompilerOptions(file);
  const host = ts.createCompilerHost(options, true);
  const read = host.getSourceFile.bind(host);
  host.getSourceFile = (name, version, ...rest) => path.resolve(name) === file
    ? ts.createSourceFile(name, code, version, true)
    : read(name, version, ...rest);
  const program = ts.createProgram([file], options, host);
  const source = program.getSourceFile(file);
  if (!source) throw new Error(`Unsupported file: ${file}`);
  const errors = program.getSyntacticDiagnostics(source);
  if (errors.length) throw new Error(`Syntax error in ${file}: ${ts.flattenDiagnosticMessageText(errors[0].messageText, " ")}`);
  return { source, checker: program.getTypeChecker() };
}

const lineOf = (source, position) => source.getLineAndCharacterOfPosition(position).line + 1;
const lineCount = (source, node) => lineOf(source, node.end) - lineOf(source, node.getStart(source)) + 1;

/** The top-level statement that owns a node, plus the component name it declares. */
function topStatement(node) {
  while (node.parent && !ts.isSourceFile(node.parent)) node = node.parent;
  return node;
}
function statementName(statement) {
  if (statement.name && ts.isIdentifier(statement.name)) return statement.name.text;
  if (ts.isVariableStatement(statement)) return statement.declarationList.declarations[0].name.getText();
  return "Component";
}

function jsxElements(source) {
  const found = [];
  (function visit(node) {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) found.push(node);
    ts.forEachChild(node, visit);
  })(source);
  return found;
}

/** An element can be extracted only if it sits inside another element (never the returned root). */
function isNested(node) {
  for (let p = node.parent; p; p = p.parent) if (isJsx(p)) return true;
  return false;
}

function pickSections(source, threshold) {
  const big = jsxElements(source).filter(n => isNested(n) && lineCount(source, n) >= threshold);
  return big.filter(n => !big.some(other => other !== n && contains(n, other)));
}

function pickByRange(source, start, end) {
  const code = source.text;
  while (start < end && /\s/.test(code[start])) start++;
  while (end > start && /\s/.test(code[end - 1])) end--;
  const around = jsxElements(source)
    .filter(n => n.getStart(source) <= start && n.end >= end)
    .sort((a, b) => (a.end - a.pos) - (b.end - b.pos));
  if (!around.length) throw new Error("The selection is not inside a JSX element.");
  return around[0];
}

function attributeText(node, name) {
  const attr = opening(node).attributes.properties.find(a => ts.isJsxAttribute(a) && a.name.getText() === name);
  return attr && attr.initializer && ts.isStringLiteral(attr.initializer) ? attr.initializer.text : "";
}

function suggestName(source, node) {
  const tag = opening(node).tagName.getText(source);
  const before = source.text.slice(Math.max(0, node.pos - 200), node.getStart(source));
  const comment = before.match(/\{\/\*\s*([A-Za-z][A-Za-z0-9 _-]{1,30}?)\s*\*\/\}\s*$/);
  if (comment) return pascal(comment[1]);
  const id = attributeText(node, "id");
  if (id) return pascal(id);
  const token = attributeText(node, "className").split(/\s+/).find(t => t && !UTILITY_CLASS.test(t));
  if (token) return pascal(token.split("--")[0]);
  if (SEMANTIC[tag]) return SEMANTIC[tag];
  return `${pascal(statementName(topStatement(node)))}Section`;
}

function declarationsOf(symbol) {
  return (symbol && symbol.declarations) || [];
}

/** Every identifier in `root` that points to something declared in this file but outside `root`. */
function outsideReferences(ctx, root) {
  const { source, checker } = ctx;
  const found = new Map();
  (function visit(node) {
    if (ts.isIdentifier(node)) {
      const parent = node.parent;
      let symbol = ts.isShorthandPropertyAssignment(parent) && parent.name === node
        ? checker.getShorthandAssignmentValueSymbol(parent)
        : checker.getSymbolAtLocation(node);
      const declaration = declarationsOf(symbol).find(d => d.getSourceFile() === source);
      if (declaration && !contains(root, declaration) &&
          !ts.isPropertyAssignment(declaration) && !ts.isPropertySignature(declaration) && !ts.isJsxAttribute(declaration)) {
        if (!found.has(node.text)) found.set(node.text, { name: node.text, symbol, declaration, node });
      }
    }
    ts.forEachChild(node, visit);
  })(root);
  return [...found.values()];
}

function importDeclarationOf(node) {
  while (node && !ts.isSourceFile(node)) {
    if (ts.isImportDeclaration(node)) return node;
    node = node.parent;
  }
  return null;
}

/** Top-level const / function / type that may move into the shared file. */
function movableStatement(declaration) {
  if (ts.isVariableDeclaration(declaration)) {
    const list = declaration.parent;
    const statement = list.parent;
    if (ts.isVariableStatement(statement) && ts.isSourceFile(statement.parent) &&
        list.flags & ts.NodeFlags.Const && list.declarations.length === 1 && ts.isIdentifier(declaration.name)) return statement;
    return null;
  }
  const kinds = ts.isFunctionDeclaration(declaration) || ts.isInterfaceDeclaration(declaration) ||
    ts.isTypeAliasDeclaration(declaration) || ts.isEnumDeclaration(declaration);
  if (!kinds || !ts.isSourceFile(declaration.parent)) return null;
  const isDefault = (ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Default) !== 0;
  return isDefault ? null : declaration;
}

/** Returns the statements to move (including their dependencies) or null if not safely movable. */
function movableClosure(ctx, declaration, seen = new Set()) {
  const statement = movableStatement(declaration);
  if (!statement || ctx.owners.has(statement)) return null;
  if (seen.has(statement)) return seen;
  seen.add(statement);
  for (const ref of outsideReferences(ctx, statement)) {
    if (importDeclarationOf(ref.declaration)) continue;
    if (!movableClosure(ctx, ref.declaration, seen)) return null;
  }
  return seen;
}

/** Variables written by an assignment target, including destructuring patterns. */
function assignedIdentifiers(target) {
  if (ts.isIdentifier(target)) return [target];
  if (ts.isParenthesizedExpression(target) || ts.isNonNullExpression(target) || ts.isAsExpression(target)) return assignedIdentifiers(target.expression);
  if (ts.isArrayLiteralExpression(target)) return target.elements.flatMap(assignedIdentifiers);
  if (ts.isSpreadElement(target) || ts.isSpreadAssignment(target)) return assignedIdentifiers(target.expression);
  if (ts.isObjectLiteralExpression(target)) return target.properties.flatMap(p =>
    ts.isShorthandPropertyAssignment(p) ? [p.name] : assignedIdentifiers(ts.isPropertyAssignment(p) ? p.initializer : p));
  if (ts.isBinaryExpression(target)) return assignedIdentifiers(target.left);
  return []; // property access mutates an object, which props share by reference
}

/** Why a section cannot be moved without changing behaviour, or null. */
function unsafeReason(ctx, section) {
  let reason = null;
  (function visit(node) {
    if (node.kind === ts.SyntaxKind.ThisKeyword) reason = "it uses `this`";
    if (ts.isAwaitExpression(node) || ts.isYieldExpression(node)) reason = "it uses await/yield";
    if (ts.isCallExpression(node) && /^use[A-Z]/.test(node.expression.getText())) reason = "it calls a hook";
    const target = ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment ? node.left
      : (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
        [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(node.operator) ? node.operand
      : (ts.isForOfStatement(node) || ts.isForInStatement(node)) && !ts.isVariableDeclarationList(node.initializer) ? node.initializer : null;
    for (const id of target ? assignedIdentifiers(target) : []) {
      const symbol = ts.isShorthandPropertyAssignment(id.parent)
        ? ctx.checker.getShorthandAssignmentValueSymbol(id.parent)
        : ctx.checker.getSymbolAtLocation(id);
      const declaration = declarationsOf(symbol)[0];
      if (declaration && !contains(section, declaration)) reason = `it reassigns \`${id.text}\``;
    }
    ts.forEachChild(node, visit);
  })(section);
  return reason;
}

function propType(ctx, ref, sharedNames, typeImports) {
  const { checker, source } = ctx;
  const type = checker.getTypeOfSymbolAtLocation(ref.symbol, ref.node);
  const node = checker.typeToTypeNode(type, ref.node, ts.NodeBuilderFlags.NoTruncation);
  if (!node) return "any";
  const names = [];
  let portable = true;
  (function visit(n) {
    if (ts.isImportTypeNode(n)) portable = false;
    if (ts.isTypeReferenceNode(n)) {
      let entity = n.typeName;
      while (ts.isQualifiedName(entity)) entity = entity.left;
      names.push(entity.text);
    }
    ts.forEachChild(n, visit);
  })(node);
  const visible = new Map(checker.getSymbolsInScope(source, ts.SymbolFlags.Type | ts.SymbolFlags.Alias | ts.SymbolFlags.Namespace).map(s => [s.name, s]));
  for (const name of names) {
    const declaration = declarationsOf(visible.get(name))[0];
    if (!declaration) portable = false;
    else if (declaration.getSourceFile() !== source) {
      if (/node_modules[\\/]@types[\\/]react[\\/]/.test(declaration.getSourceFile().fileName) && name !== "React") portable = false;
    } else if (importDeclarationOf(declaration)) typeImports.add(name);
    else if (movableStatement(declaration)) sharedNames.add(name);
    else portable = false;
  }
  return portable ? ts.createPrinter().printNode(ts.EmitHint.Unspecified, node, source).replace(/\s*\n\s*/g, " ") : "any";
}

function rebase(specifier, fromDir, toDir) {
  if (!specifier.startsWith(".")) return specifier;
  let result = path.relative(toDir, path.resolve(fromDir, specifier)).replace(/\\/g, "/") || ".";
  return result.startsWith(".") ? result : `./${result}`;
}

/** Re-create only the imported bindings that are actually used, with paths fixed for the new folder. */
function buildImports(source, names, fromDir, toDir) {
  const lines = [];
  for (const statement of source.statements.filter(ts.isImportDeclaration)) {
    const clause = statement.importClause;
    if (!clause) continue;
    const specifier = JSON.stringify(rebase(statement.moduleSpecifier.text, fromDir, toDir));
    const type = clause.isTypeOnly ? "type " : "";
    const parts = [];
    if (clause.name && names.has(clause.name.text)) parts.push(clause.name.text);
    const bindings = clause.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings) && names.has(bindings.name.text)) parts.push(`* as ${bindings.name.text}`);
    if (bindings && ts.isNamedImports(bindings)) {
      const used = bindings.elements.filter(e => names.has(e.name.text)).map(e => e.getText(source));
      if (used.length) parts.push(`{ ${used.join(", ")} }`);
    }
    if (parts.length) lines.push(`import ${type}${parts.join(", ")} from ${specifier};`);
  }
  return lines;
}

/** Move JSX to a new indentation level without touching the content of multi-line strings. */
function reindent(source, node, indent) {
  const start = node.getStart(source);
  const lineStart = source.text.lastIndexOf("\n", start) + 1;
  const base = source.text.slice(lineStart, start).match(/^[ \t]*/)[0];
  const literals = [];
  (function visit(n) {
    if (ts.isStringLiteralLike(n) || ts.isTemplateExpression(n)) literals.push([n.getStart(source), n.end]);
    ts.forEachChild(n, visit);
  })(node);
  let offset = start;
  return source.text.slice(start, node.end).split("\n").map((line, i) => {
    const at = offset;
    offset += line.length + 1;
    if (i === 0) return indent + line;
    if (literals.some(([a, b]) => at > a && at < b)) return line;
    return line.startsWith(base) ? indent + line.slice(base.length) : line;
  }).join("\n");
}

function applyEdits(text, edits) {
  return edits.sort((a, b) => b.start - a.start || b.end - a.end)
    .reduce((out, e) => out.slice(0, e.start) + e.text + out.slice(e.end), text);
}

/**
 * Plan an extraction. Nothing is written to disk.
 * Returns { files: [{ path, content, isNew }], components: [...], skipped: [...] }.
 */
function plan(options) {
  const input = path.resolve(options.input);
  if (!fs.existsSync(input)) throw new Error(`Input file not found: ${input}`);
  const code = options.code ?? fs.readFileSync(input, "utf8");
  const ctx = analyze(input, code);
  const { source } = ctx;
  const isTs = /\.tsx?$/.test(input);
  const ext = isTs ? ".tsx" : ".jsx";
  const inputDir = path.dirname(input);
  const output = path.resolve(options.output || path.join(inputDir, "components"));
  const eol = code.includes("\r\n") ? "\r\n" : "\n";
  const directive = source.statements[0] && ts.isExpressionStatement(source.statements[0]) &&
    ts.isStringLiteral(source.statements[0].expression) ? source.statements[0] : null;

  const sections = options.range
    ? [pickByRange(source, options.range.start, options.range.end)]
    : pickSections(source, options.threshold || DEFAULT_THRESHOLD);

  const taken = new Set(ctx.checker.getSymbolsInScope(source, ts.SymbolFlags.Value | ts.SymbolFlags.Alias).map(s => s.name));
  (function visit(n) { if (ts.isIdentifier(n)) taken.add(n.text); ts.forEachChild(n, visit); })(source);
  const exists = name => [".js", ".jsx", ".ts", ".tsx"].some(e => fs.existsSync(path.join(output, name + e)));
  const unique = base => {
    let name = /^[A-Z]/.test(base) ? base : `Section${base}`;
    for (let i = 2; taken.has(name) || exists(name); i++) name = `${base}${i}`;
    taken.add(name);
    return name;
  };

  let sharedBase = `${path.basename(input).replace(/\.\w+$/, "")}.shared`;
  for (let i = 2; exists(sharedBase); i++) sharedBase = `${sharedBase.replace(/\d+$/, "")}${i}`;

  const moved = new Set();
  const movedImports = new Set();
  const prepared = [];
  const skipped = [];
  ctx.owners = new Set(sections.map(topStatement));

  for (const section of sections) {
    const line = lineOf(source, section.getStart(source));
    const refs = outsideReferences(ctx, section);
    let reason = unsafeReason(ctx, section);
    const props = [], imports = new Set(), shared = new Set();
    const closure = new Set();
    for (const ref of refs) {
      if (importDeclarationOf(ref.declaration)) { imports.add(ref.name); continue; }
      const statements = movableClosure(ctx, ref.declaration);
      if (statements) { shared.add(ref.name); statements.forEach(s => closure.add(s)); continue; }
      if (ref.declaration.kind === ts.SyntaxKind.TypeParameter || ts.isTypeAliasDeclaration(ref.declaration) || ts.isInterfaceDeclaration(ref.declaration)) {
        reason = reason || `it needs the local type \`${ref.name}\``;
        continue;
      }
      if (ref.name === "key" || ref.name === "ref") reason = reason || `\`${ref.name}\` cannot be passed as a prop`;
      props.push(ref);
    }
    if (reason) { skipped.push({ line, reason }); continue; }
    closure.forEach(s => moved.add(s));
    prepared.push({ section, line, props, imports, shared, name: unique(pascal(options.name && options.range ? options.name : suggestName(source, section))) });
  }

  const files = [], edits = [], components = [], sourceImports = [];

  for (const item of prepared) {
    const { section, name, imports, shared } = item;
    const typeImports = new Set();
    const typeShared = new Set();
    const props = item.props.sort((a, b) => a.name.localeCompare(b.name));
    let typeBlock = "", signature = props.length ? `{ ${props.map(p => p.name).join(", ")} }` : "";
    if (isTs && props.length) {
      const fields = props.map(p => `  ${p.name}: ${propType(ctx, p, typeShared, typeImports)};`);
      typeBlock = `type ${name}Props = {\n${fields.join("\n")}\n};\n\n`;
      signature += `: ${name}Props`;
      for (const typeName of typeShared) {
        const declaration = ctx.checker.getSymbolsInScope(source, ts.SymbolFlags.Type).find(s => s.name === typeName).declarations[0];
        const statements = movableClosure(ctx, declaration);
        if (statements) { statements.forEach(s => moved.add(s)); shared.add(typeName); }
      }
    }

    const keyAttr = opening(section).attributes.properties.find(a => ts.isJsxAttribute(a) && a.name.getText(source) === "key");
    let body = reindent(source, section, "    ");
    if (keyAttr) body = body.replace(new RegExp(`\\s+${keyAttr.getText(source).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`), "");

    const used = new Set([...imports, ...typeImports]);
    const head = [];
    if (directive) head.push(directive.getText(source));
    if (imports.has("React") === false && source.text.match(/import\s+React\b/)) used.add("React");
    head.push(...buildImports(source, used, inputDir, output));
    if (shared.size) head.push(`import { ${[...shared].sort().join(", ")} } from "./${sharedBase}";`);

    const content = `${head.length ? `${head.join("\n")}\n\n` : ""}${typeBlock}export default function ${name}(${signature}) {\n  return (\n${body}\n  );\n}\n`;
    files.push({ path: path.join(output, name + ext), content: content.replace(/\r?\n/g, eol), isNew: true });
    components.push({ name, line: item.line, lines: lineCount(source, section), props: props.map(p => p.name) });

    // Keys on the original element must stay at the call site.
    const attributes = [keyAttr && keyAttr.getText(source), ...props.map(p => `${p.name}={${p.name}}`)].filter(Boolean);
    edits.push({ start: section.getStart(source), end: section.end, text: `<${[name, ...attributes].join(" ")} />` });
    sourceImports.push(`import ${name} from "${rebase(`./${name}`, output, inputDir)}";`);
  }

  if (!prepared.length) return { files: [], components, skipped };

  if (moved.size) {
    const statements = [...moved].sort((a, b) => a.pos - b.pos);
    const movedNames = new Map(statements.map(s => [statementName(s), s]));
    const needed = new Set();
    for (const statement of statements) {
      for (const ref of outsideReferences(ctx, statement)) if (importDeclarationOf(ref.declaration)) needed.add(ref.name);
    }
    const sharedExt = statements.some(s => /<[A-Za-z>]/.test(s.getText(source)) && /\/>|<\//.test(s.getText(source))) ? ext : isTs ? ".ts" : ".js";
    const commentStart = s => (ts.getLeadingCommentRanges(code, s.pos) || [])[0]?.pos ?? s.getStart(source);
    const blocks = statements.map(s => {
      const comments = code.slice(commentStart(s), s.getStart(source));
      const text = s.getText(source);
      const exported = ts.getCombinedModifierFlags(ts.isVariableStatement(s) ? s.declarationList.declarations[0] : s) & ts.ModifierFlags.Export;
      return comments + (exported ? text : `export ${text}`);
    });
    const head = [directive && directive.getText(source), ...buildImports(source, needed, inputDir, output)].filter(Boolean);
    files.push({ path: path.join(output, sharedBase + sharedExt), content: `${head.length ? `${head.join("\n")}\n\n` : ""}${blocks.join("\n\n")}\n`.replace(/\r?\n/g, eol), isNew: true });

    for (const statement of statements) edits.push({ start: commentStart(statement), end: statement.end, text: "" });

    // Import back what the source still uses, and keep its public exports intact.
    const stillUsed = new Set(), reexport = [];
    (function visit(n) {
      if (moved.has(n) || prepared.some(p => p.section === n) || ts.isImportDeclaration(n)) return;
      if (ts.isIdentifier(n) && movedNames.has(n.text)) stillUsed.add(n.text);
      ts.forEachChild(n, visit);
    })(source);
    for (const item of prepared) item.props.forEach(p => { if (movedNames.has(p.name)) stillUsed.add(p.name); });
    const specifier = rebase(`./${sharedBase}`, output, inputDir);
    if (stillUsed.size) sourceImports.push(`import { ${[...stillUsed].sort().join(", ")} } from "${specifier}";`);
    for (const [name, s] of movedNames) {
      const flags = ts.getCombinedModifierFlags(ts.isVariableStatement(s) ? s.declarationList.declarations[0] : s);
      if (flags & ts.ModifierFlags.Export) reexport.push(ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s) ? `type ${name}` : name);
    }
    if (reexport.length) sourceImports.push(`export { ${reexport.join(", ")} } from "${specifier}";`);
  }

  const imports = source.statements.filter(ts.isImportDeclaration);
  const at = imports.length ? imports[imports.length - 1].end : directive ? directive.end : 0;
  const block = sourceImports.join(eol);
  edits.push({ start: at, end: at, text: at ? `${eol}${block}` : `${block}${eol}` });
  files.push({ path: input, content: applyEdits(code, edits), isNew: false });

  // Never hand back code that does not parse.
  for (const file of files) {
    const result = ts.transpileModule(file.content, { fileName: file.path, reportDiagnostics: true, compilerOptions: { jsx: ts.JsxEmit.Preserve, target: ts.ScriptTarget.ESNext, allowJs: true } });
    if (result.diagnostics.length) throw new Error(`Refusing to continue: generated ${path.basename(file.path)} would not parse. Nothing was written.`);
  }
  return { files, components, skipped };
}

/** All or nothing: if any file fails, the ones already created are removed. */
function write(result) {
  const created = [];
  try {
    // New files first, so the source is only touched once everything it imports exists.
    for (const file of [...result.files].sort((a, b) => b.isNew - a.isNew)) {
      fs.mkdirSync(path.dirname(file.path), { recursive: true });
      fs.writeFileSync(file.path, file.content, { flag: file.isNew ? "wx" : "w" });
      if (file.isNew) created.push(file.path);
    }
  } catch (error) {
    created.forEach(file => fs.rmSync(file, { force: true }));
    throw error.code === "EEXIST" ? new Error(`Refusing to overwrite ${error.path}`) : error;
  }
}

/** List oversized components under a folder or file. */
function report(root, threshold = DEFAULT_THRESHOLD) {
  const results = [];
  const scan = target => {
    if (fs.statSync(target).isDirectory()) {
      for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
        // Symlinks are not followed: they can loop or leave the project.
        if (!entry.isSymbolicLink() && !/^(node_modules|dist|build|coverage|\..+)$/.test(entry.name)) scan(path.join(target, entry.name));
      }
      return;
    }
    if (!/\.(jsx|tsx|js)$/.test(target)) return;
    const source = ts.createSourceFile(target, fs.readFileSync(target, "utf8"), ts.ScriptTarget.Latest, true);
    const owners = new Map();
    for (const element of jsxElements(source)) {
      const owner = topStatement(element);
      owners.set(owner, lineCount(source, owner));
    }
    const sections = pickSections(source, threshold);
    for (const [owner, lines] of owners) {
      if (lines < threshold * 3) continue;
      results.push({
        file: target, name: statementName(owner), lines,
        suggestions: sections.filter(s => topStatement(s) === owner).map(s => ({ name: suggestName(source, s), line: lineOf(source, s.getStart(source)), lines: lineCount(source, s) }))
      });
    }
  };
  scan(path.resolve(root));
  return results.sort((a, b) => b.lines - a.lines);
}

module.exports = { plan, write, report, DEFAULT_THRESHOLD };
