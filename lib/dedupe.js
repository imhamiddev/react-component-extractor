"use strict";
const path = require("node:path");
const ts = require("typescript");
const { internal } = require("./core");
const { open, freeName, withImports } = require("./common");

const isElement = n => ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n);

// same rules React uses for whitespace in JSX text
function cleanText(raw) {
  const lines = raw.split(/\r\n|\n|\r/);
  return lines.map((line, i) => {
    let out = line.replace(/\t/g, " ");
    if (i > 0) out = out.replace(/^ +/, "");
    if (i < lines.length - 1) out = out.replace(/ +$/, "");
    return out;
  }).filter(Boolean).join(" ");
}

// structure of an element, plus the "holes" that may differ
function shape(source, root) {
  const holes = [];
  const hole = (kind, node, value) => { holes.push({ kind, node, value }); return `{${kind}}`; };
  function walk(node) {
    if (ts.isJsxText(node)) {
      const text = cleanText(node.text);
      return text ? hole("text", node, text) : "";
    }
    if (ts.isJsxExpression(node)) return node.expression && !node.dotDotDotToken ? hole("child", node, node.expression.getText(source)) : node.getText(source);
    if (ts.isJsxFragment(node)) return `<>${node.children.map(walk).join("")}</>`;
    const open = ts.isJsxElement(node) ? node.openingElement : node;
    const attrs = open.attributes.properties.map(a => {
      if (!ts.isJsxAttribute(a)) return a.getText(source);
      const name = a.name.getText(source), value = a.initializer;
      if (node === root && name === "key") return "";
      if (!value) return name;
      if (name === "className" && ts.isStringLiteral(value)) return `${name}=${value.text}`;
      return `${name}=${hole("attr", a, value.getText(source))}`;
    });
    return `<${open.tagName.getText(source)} ${attrs.join(" ")}>${(node.children || []).map(walk).join("")}>`;
  }
  return { key: walk(root), holes };
}

function duplicates(source, minLines) {
  const groups = new Map();
  for (const node of internal.jsxElements(source)) {
    if (internal.lineCount(source, node) < minLines) continue;
    const info = shape(source, node);
    if (!groups.has(info.key)) groups.set(info.key, []);
    groups.get(info.key).push({ node, holes: info.holes });
  }
  return [...groups.values()].filter(g => g.length > 1).sort((a, b) => b[0].node.getWidth() - a[0].node.getWidth());
}

function holeName(h, used) {
  const base = h.kind === "attr" ? h.node.name.getText().replace(/[^A-Za-z0-9]+(\w)/g, (_, c) => c.toUpperCase()) : h.kind === "text" ? "label" : "value";
  const safe = ["key", "ref", "class", "for", "default"].includes(base) ? `${base}Value` : base;
  let name = safe;
  for (let i = 2; used.has(name); i++) name = safe + i;
  used.add(name);
  return name;
}

function planDedupe(options) {
  const { input, code, ctx, source, isTs, dir } = open(options);
  const skipped = [];
  for (const group of duplicates(source, options.minLines || 4)) {
    const line = internal.lineOf(source, group[0].node.getStart(source));
    const reason = group.map(g => internal.unsafeReason(ctx, g.node)).find(Boolean);
    if (reason) { skipped.push({ line, reason }); continue; }

    // a hole stays inline only if it's identical and needs nothing local
    const used = new Set(), holes = [];
    let problem = null;
    group[0].holes.forEach((first, i) => {
      const all = group.map(g => g.holes[i]);
      const refs = all.map(h => internal.outsideReferences(ctx, h.node));
      const local = refs.some(list => list.some(r => !internal.importDeclarationOf(r.declaration)));
      if (!local && all.every(h => h.value === first.value)) return;
      // variables created inside the block can't be passed from outside
      refs.forEach((list, at) => list.forEach(r => {
        const root = group[at].node;
        if (r.declaration.pos >= root.pos && r.declaration.end <= root.end) problem = `${r.name} is created inside the block`;
      }));
      if (first.kind === "text" && all.some(h => h.node.text.includes("&"))) problem = "HTML entities differ";
      holes.push({ index: i, kind: first.kind, name: holeName(first, used) });
    });
    if (problem) { skipped.push({ line, reason: problem }); continue; }

    const folder = path.join(dir, "components");
    const name = freeName(source, folder, options.name || "SharedBlock");
    const template = group[0].node;
    const base = template.getStart(source);
    const imports = new Set(internal.outsideReferences(ctx, template).filter(r => internal.importDeclarationOf(r.declaration)).map(r => r.name));

    const inner = holes.map(hole => {
      const h = group[0].holes[hole.index];
      const node = h.kind === "attr" ? h.node.initializer : h.node;
      const start = h.kind === "text" ? node.pos : node.getStart(source);
      return { start: start - base, end: node.end - base, text: `{${hole.name}}` };
    });
    const rootKey = (ts.isJsxElement(template) ? template.openingElement : template).attributes.properties
      .find(a => ts.isJsxAttribute(a) && a.name.getText(source) === "key");
    if (rootKey) inner.push({ start: rootKey.pos - base, end: rootKey.end - base, text: "" });
    const body = internal.applyEdits(template.getText(source), inner);

    const typeOf = hole => {
      if (hole.kind === "text") return "string";
      const types = new Set(group.map(g => {
        const h = g.holes[hole.index];
        const value = h.kind === "attr" ? h.node.initializer : h.node;
        const expression = ts.isJsxExpression(value) ? value.expression : value;
        return ctx.checker.typeToString(ctx.checker.getBaseTypeOfLiteralType(ctx.checker.getTypeAtLocation(expression)));
      }));
      return types.size === 1 && /^(string|number|boolean)$/.test([...types][0]) ? [...types][0] : "any";
    };
    const signature = holes.length
      ? `{ ${holes.map(h => h.name).join(", ")} }${isTs ? `: { ${holes.map(h => `${h.name}: ${typeOf(h)}`).join("; ")} }` : ""}`
      : "";

    const edits = group.map(g => {
      const attrs = holes.map(hole => {
        const h = g.holes[hole.index];
        if (h.kind === "text") return `${hole.name}={${JSON.stringify(h.value)}}`;
        if (h.kind === "child") return `${hole.name}={${h.value}}`;
        return `${hole.name}=${h.value}`;
      });
      const open = ts.isJsxElement(g.node) ? g.node.openingElement : g.node;
      const key = open.attributes.properties.find(a => ts.isJsxAttribute(a) && a.name.getText(source) === "key");
      return { start: g.node.getStart(source), end: g.node.end, text: `<${[name, key?.getText(source), ...attrs].filter(Boolean).join(" ")} />` };
    });
    const directive = withImports(source, edits, [`import ${name} from "./components/${name}";`]);
    const head = [directive, ...internal.buildImports(source, imports, dir, folder)].filter(Boolean);
    const content = `${head.length ? `${head.join("\n")}\n\n` : ""}export default function ${name}(${signature}) {\n  return (\n    ${body}\n  );\n}\n`;
    return {
      files: [
        { path: path.join(folder, name + (isTs ? ".tsx" : ".jsx")), content, isNew: true },
        { path: input, content: internal.applyEdits(code, edits), isNew: false }
      ],
      merged: [{ name, copies: group.length, props: holes.map(h => h.name) }],
      skipped
    };
  }
  return { files: [], merged: [], skipped };
}

module.exports = { planDedupe };
