const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const { plan, write, report } = require("../lib/core");
const { parseArgs } = require("../bin/cli");

// Inside the repo so that react and its types resolve.
function sandbox(t, files) {
  const dir = fs.mkdtempSync(path.join(__dirname, ".tmp-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), content);
  return dir;
}

/** Compile to CommonJS and render to HTML, to prove behaviour did not change. */
function render(dir, entry) {
  const out = fs.mkdtempSync(path.join(__dirname, ".tmp-out-"));
  try {
    (function compile(from, to) {
      fs.mkdirSync(to, { recursive: true });
      for (const name of fs.readdirSync(from)) {
        const file = path.join(from, name);
        if (fs.statSync(file).isDirectory()) compile(file, path.join(to, name));
        else {
          const js = ts.transpileModule(fs.readFileSync(file, "utf8"), { fileName: file, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText;
          fs.writeFileSync(path.join(to, name.replace(/\.\w+$/, ".js")), js);
        }
      }
    })(dir, out);
    const App = require(path.join(out, entry)).default;
    return require("react-dom/server").renderToStaticMarkup(require("react").createElement(App));
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
}

const APP = `'use client';
import React, { useState } from "react";
import Badge from "./Badge";

export const TITLE = "Orders";
const format = (n: number) => \`#\${n}\`;
type Order = { id: number; name: string };

export default function App() {
  const [active, setActive] = useState("all");
  const orders: Order[] = [{ id: 1, name: "A" }, { id: 2, name: "B" }];
  return (
    <div>
      {/* Toolbar */}
      <div className="flex gap-2">
        <h1>{TITLE}</h1>
        <Badge />
        <button onClick={() => setActive("new")}>{active}</button>
      </div>
      <ul>
        {orders.map(order => (
          <li key={order.id}>
            <b>{format(order.id)}</b>
            <span>{order.name}</span>
            <i>{active}</i>
          </li>
        ))}
      </ul>
    </div>
  );
}
`;
const BADGE = `export default function Badge() { return <em>new</em>; }\n`;

test("preview writes nothing", t => {
  const dir = sandbox(t, { "App.tsx": APP, "Badge.tsx": BADGE });
  const result = plan({ input: path.join(dir, "App.tsx"), threshold: 5 });
  assert.equal(result.components.length, 2);
  assert.equal(fs.existsSync(path.join(dir, "components")), false);
  assert.equal(fs.readFileSync(path.join(dir, "App.tsx"), "utf8"), APP);
});

test("TSX: imports, types, keys, directives and rendered output survive", t => {
  const dir = sandbox(t, { "App.tsx": APP, "Badge.tsx": BADGE });
  const before = render(dir, "App");
  write(plan({ input: path.join(dir, "App.tsx"), threshold: 5 }));
  assert.equal(render(dir, "App"), before);

  const toolbar = fs.readFileSync(path.join(dir, "components", "Toolbar.tsx"), "utf8");
  assert.match(toolbar, /^'use client';/);
  assert.match(toolbar, /import Badge from "\.\.\/Badge";/);
  assert.match(toolbar, /active: string;/);
  assert.doesNotMatch(toolbar, /Badge: /);

  const source = fs.readFileSync(path.join(dir, "App.tsx"), "utf8");
  assert.match(source, /^'use client';/);
  assert.match(source, /key=\{order\.id\}/);
  assert.match(source, /export \{ TITLE \} from/);
});

test("never overwrites an existing component file", t => {
  const dir = sandbox(t, { "App.tsx": APP, "Badge.tsx": BADGE });
  fs.mkdirSync(path.join(dir, "components"));
  fs.writeFileSync(path.join(dir, "components", "Toolbar.tsx"), "keep");
  write(plan({ input: path.join(dir, "App.tsx"), threshold: 5 }));
  assert.equal(fs.readFileSync(path.join(dir, "components", "Toolbar.tsx"), "utf8"), "keep");
  assert.ok(fs.existsSync(path.join(dir, "components", "Toolbar2.tsx")));
});

test("skips sections that would change behaviour", t => {
  const code = `export default function App() {
  let n = 0;
  return (
    <div>
      <p>
        {n++}
        a
        b
      </p>
    </div>
  );
}
`;
  const dir = sandbox(t, { "App.jsx": code });
  const result = plan({ input: path.join(dir, "App.jsx"), threshold: 5 });
  assert.equal(result.files.length, 0);
  assert.match(result.skipped[0].reason, /reassigns/);
});

test("extracts a selected range with a chosen name", t => {
  const dir = sandbox(t, { "App.tsx": APP, "Badge.tsx": BADGE });
  const start = APP.indexOf("<h1>");
  const result = plan({ input: path.join(dir, "App.tsx"), range: { start, end: start + 4 }, name: "Heading" });
  assert.equal(result.components[0].name, "Heading");
});

test("report lists large components", t => {
  const dir = sandbox(t, { "App.tsx": APP });
  const [item] = report(dir, 5);
  assert.equal(item.name, "App");
  assert.equal(item.suggestions.length, 2);
});

test("validates arguments", () => {
  assert.throws(() => parseArgs(["--threshold", "0"]), /positive integer/);
  assert.throws(() => parseArgs(["--nope"]), /Unknown argument/);
});

test("skips destructuring assignments to outer variables", t => {
  const code = `export default function A() {
  let x = 0;
  return (
    <div>
      <p>
        {([x] = [1]) && null}
        a
        b
      </p>
    </div>
  );
}
`;
  const dir = sandbox(t, { "A.jsx": code });
  assert.match(plan({ input: path.join(dir, "A.jsx"), threshold: 5 }).skipped[0].reason, /reassigns/);
});

test("comments follow moved constants, recursion keeps the component in place", t => {
  const code = `// menu items
const ITEMS = [1];
function Tree() {
  return (
    <div>
      <ul>
        {ITEMS}
        {false && <Tree />}
        <li>b</li>
      </ul>
    </div>
  );
}
export default Tree;
`;
  const dir = sandbox(t, { "Tree.jsx": code });
  const before = render(dir, "Tree");
  write(plan({ input: path.join(dir, "Tree.jsx"), threshold: 5 }));
  assert.equal(render(dir, "Tree"), before);
  assert.match(fs.readFileSync(path.join(dir, "components", "Tree.shared.js"), "utf8"), /\/\/ menu items\nexport const ITEMS/);
});

test("a failed write leaves nothing behind", t => {
  const dir = sandbox(t, { "App.tsx": APP, "Badge.tsx": BADGE });
  const result = plan({ input: path.join(dir, "App.tsx"), threshold: 5 });
  const [first, second] = result.files;
  fs.mkdirSync(path.dirname(second.path), { recursive: true });
  fs.writeFileSync(second.path, "keep");
  assert.throws(() => write(result), /Refusing to overwrite/);
  assert.equal(fs.existsSync(first.path), false);
  assert.equal(fs.readFileSync(path.join(dir, "App.tsx"), "utf8"), APP);
});

test("report ignores symlink loops", t => {
  const dir = sandbox(t, { "App.tsx": APP });
  fs.symlinkSync(dir, path.join(dir, "loop"));
  assert.equal(report(dir, 5).length, 1);
});
