"use strict";
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const { internal } = require("./core");

function open(options) {
  const input = path.resolve(options.input);
  if (!fs.existsSync(input)) throw new Error(`Input file not found: ${input}`);
  const code = options.code ?? fs.readFileSync(input, "utf8");
  const ctx = internal.analyze(input, code);
  ctx.owners = new Set();
  return { input, code, ctx, source: ctx.source, isTs: /\.tsx?$/.test(input), dir: path.dirname(input) };
}

function freeName(source, folder, base) {
  const taken = new Set();
  (function visit(n) { if (ts.isIdentifier(n)) taken.add(n.text); ts.forEachChild(n, visit); })(source);
  let name = base;
  for (let i = 2; taken.has(name) || [".js", ".jsx", ".ts", ".tsx"].some(e => fs.existsSync(path.join(folder, name + e))); i++) name = base + i;
  return name;
}

// add lines after the last import
function withImports(source, edits, lines) {
  const imports = source.statements.filter(ts.isImportDeclaration);
  const first = source.statements[0];
  const directive = first && ts.isExpressionStatement(first) && ts.isStringLiteral(first.expression) ? first : null;
  const at = imports.length ? imports[imports.length - 1].end : directive ? directive.end : 0;
  edits.push({ start: at, end: at, text: at ? `\n${lines.join("\n")}` : `${lines.join("\n")}\n` });
  return directive ? directive.getText(source) : null;
}

module.exports = { open, freeName, withImports };
