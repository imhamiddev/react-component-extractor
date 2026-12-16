const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const { plan, write } = require("../lib/core");
const { planHook } = require("../lib/hooks");
const { planDedupe } = require("../lib/dedupe");
const { sandbox, render } = require("./helpers");

const read = (dir, file) => fs.readFileSync(path.join(dir, file), "utf8");

test("moves hook logic into a custom hook", t => {
  const dir = sandbox(t, { "App.tsx": `import { useState, useEffect } from "react";
const START = 2;

export default function App() {
  const [count, setCount] = useState(START);
  const double = count * 2;
  useEffect(() => {}, [double]);
  const add = () => setCount(count + 1);
  return <button onClick={add}>{count} {double}</button>;
}
` });
  const before = render(dir, "App");
  write(planHook({ input: path.join(dir, "App.tsx") }));
  assert.equal(render(dir, "App"), before);
  assert.match(read(dir, "hooks/useCount.ts"), /useCount\(START: number\)/);
  assert.match(read(dir, "App.tsx"), /const \{ count, double, add \} = useCount\(START\);/);
});

test("merges repeated JSX", t => {
  const dir = sandbox(t, { "App.jsx": `export default function App() {
  const total = 3;
  return (
    <div>
      <div className="card" title="a">
        <h2>Users</h2>
        <p>{total}</p>
      </div>
      <div className="card" title="b">
        <h2>Orders  today</h2>
        <p>{total + 1}</p>
      </div>
    </div>
  );
}
` });
  const before = render(dir, "App");
  const result = planDedupe({ input: path.join(dir, "App.jsx") });
  assert.equal(result.merged[0].copies, 2);
  write(result);
  assert.equal(render(dir, "App"), before);
});

const COUNTER = `import { useState } from "react";

export default function App() {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <section>
        <button onClick={() => setOpen(!open)}>x</button>
        {open ? "yes" : "no"}
        <p>a</p>
      </section>
    </div>
  );
}
`;

test("--move-state moves private state down", t => {
  const dir = sandbox(t, { "App.jsx": COUNTER });
  const before = render(dir, "App");
  write(plan({ input: path.join(dir, "App.jsx"), threshold: 4, moveState: true }));
  assert.equal(render(dir, "App"), before);
  assert.match(read(dir, "components/Section.jsx"), /useState\(false\)/);
  assert.doesNotMatch(read(dir, "App.jsx"), /setOpen/);
});

test("state stays put when the section is conditional", t => {
  const code = COUNTER.replace("<section>", "{window.x && <section>").replace("</section>", "</section>}");
  const dir = sandbox(t, { "App.jsx": code });
  const result = plan({ input: path.join(dir, "App.jsx"), threshold: 4, moveState: true });
  assert.deepEqual(result.components[0].props, ["open", "setOpen"]);
});

test("reads .extractorrc.json", t => {
  const dir = sandbox(t, { "App.jsx": COUNTER, ".extractorrc.json": '{"threshold":4,"suffix":"View","output":"ui"}' });
  const result = plan({ input: path.join(dir, "App.jsx") });
  assert.equal(result.components[0].name, "SectionView");
  assert.equal(result.files[0].path, path.join(dir, "ui", "SectionView.jsx"));
});

test("hook: skips blocks that depend on later values", t => {
  const dir = sandbox(t, { "App.jsx": `import { useState } from "react";
export default function App() {
  const [n] = useState(1);
  const show = () => later + n;
  return <p>{show()}</p>;
  var x;
  const later = 2;
}
` });
  assert.match(planHook({ input: path.join(dir, "App.jsx") }).skipped[0].reason, /declared after/);
});
