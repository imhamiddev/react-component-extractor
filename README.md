<img src="assets/icon.svg" width="96" alt="React Component Extractor icon">

# React Component Extractor

Split oversized React components (JSX and TSX) into smaller ones, predictably and offline.

## Use it

```bash
# see what would change (writes nothing)
npx github:imhamiddev/react-component-extractor extract src/App.tsx

# apply it
npx github:imhamiddev/react-component-extractor extract src/App.tsx --write

# find the components that are too big
npx github:imhamiddev/react-component-extractor report src
```

| Option | Meaning | Default |
|---|---|---|
| `-o, --output <dir>` | folder for new components | `components/` next to the file |
| `-t, --threshold <n>` | minimum JSX lines to extract | `30` |
| `-w, --write` | write the changes | off |

## What it handles

- Imports move with the code, with relative paths fixed.
- TSX: prop types are inferred. Types that cannot be referenced safely become `any`.
- `key` stays at the call site; `"use client"` is copied.
- Top-level constants, helpers and types move to `<File>.shared`.
- Existing files are never overwritten.
- Sections using `this`, `await`, hooks or reassigning outer variables are skipped.

`report` lists components at least three times the threshold (90 lines by default).

## More commands

```bash
# move hook logic into hooks/useSomething
npx github:imhamiddev/react-component-extractor hook src/App.tsx

# turn repeated JSX into one component
npx github:imhamiddev/react-component-extractor dedupe src/App.tsx

# also move private useState into the new component
npx github:imhamiddev/react-component-extractor extract src/App.tsx --move-state
```

`-n` names the hook or component, `-c` picks the component for `hook`. Add `--write` to apply.

## Config

`.extractorrc.json` (command line options win):

```json
{ "output": "src/components", "threshold": 40, "reportLines": 150, "suffix": "View" }
```

## GitHub Action

```yaml
- uses: actions/checkout@v4
- uses: imhamiddev/react-component-extractor@main
  with:
    path: src
```

Always review the diff before committing.

## VS Code extension

```bash
npm install
cd vscode-extension && npm install && npm run package
code --install-extension react-component-extractor-vscode-0.2.0.vsix
```

Select JSX, then right-click or use the lightbulb: **Extract Component**. Hook and duplicate commands are in the same menu. You see a diff before anything changes.

## Development

`npm install && npm test`
