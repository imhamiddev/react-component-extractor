const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

// inside repo so react resolves
function sandbox(t, files) {
  const dir = fs.mkdtempSync(path.join(__dirname, ".tmp-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), content);
  return dir;
}

// render to html to compare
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

module.exports = { sandbox, render };
