"use strict";
const path = require("node:path");
const fs = require("node:fs");
const vscode = require("vscode");
const { plan, report } = require("../lib/core");
const { planHook } = require("../lib/hooks");
const { planDedupe } = require("../lib/dedupe");

const previews = new Map();

// show diffs first, write only after OK
async function apply(document, version, result) {
  if (!result.files.length) {
    return vscode.window.showWarningMessage(`Nothing to change: ${result.skipped[0]?.reason || "nothing found"}.`);
  }
  previews.clear();
  for (const [i, file] of result.files.entries()) {
    const name = path.basename(file.path);
    const after = vscode.Uri.parse(`extractor:/${i}/after/${name}`);
    const before = file.isNew ? vscode.Uri.parse(`extractor:/${i}/before/${name}`) : document.uri;
    previews.set(after.toString(), file.content);
    if (file.isNew) previews.set(before.toString(), "");
    await vscode.commands.executeCommand("vscode.diff", before, after, `${name} (preview)`, { preview: false });
  }
  const answer = await vscode.window.showInformationMessage(`Apply changes to ${result.files.length} files?`, "Apply", "Cancel");
  if (answer !== "Apply") return;
  if (document.version !== version) return vscode.window.showWarningMessage("The file changed. Please try again.");

  const edit = new vscode.WorkspaceEdit();
  for (const file of result.files) {
    if (file.isNew) {
      if (fs.existsSync(file.path)) throw new Error(`Refusing to overwrite ${path.basename(file.path)}`);
      const uri = vscode.Uri.file(file.path);
      edit.createFile(uri, { overwrite: false });
      edit.insert(uri, new vscode.Position(0, 0), file.content);
    } else {
      const end = document.positionAt(document.getText().length);
      edit.replace(document.uri, new vscode.Range(new vscode.Position(0, 0), end), file.content);
    }
  }
  await vscode.workspace.applyEdit(edit);
}

async function run(build) {
  const editor = vscode.window.activeTextEditor;
  if (!editor) return;
  const { document, selection } = editor;
  try {
    const version = document.version;
    const result = await build({ input: document.uri.fsPath, code: document.getText() }, document, selection);
    if (result) await apply(document, version, result);
  } catch (error) {
    vscode.window.showErrorMessage(error.message);
  }
}

const extract = () => run(async (base, document, selection) => {
  const name = await vscode.window.showInputBox({
    prompt: "Component name (leave empty to auto-name)",
    validateInput: v => !v || /^[A-Z][A-Za-z0-9]*$/.test(v) ? null : "Use PascalCase, e.g. UserCard"
  });
  if (name === undefined) return null;
  const moveState = vscode.workspace.getConfiguration("componentExtractor").get("moveState");
  return plan({
    ...base,
    name: name || undefined,
    moveState: moveState || undefined,
    range: { start: document.offsetAt(selection.start), end: document.offsetAt(selection.end) }
  });
});

const hook = () => run(base => planHook(base));
const dedupe = () => run(base => planDedupe(base));

// the lightbulb
const actions = {
  provideCodeActions(document, range) {
    if (range.isEmpty || !document.getText(range).includes("<")) return [];
    const action = new vscode.CodeAction("Extract Component", vscode.CodeActionKind.RefactorExtract);
    action.command = { command: "componentExtractor.extract", title: action.title };
    return [action];
  }
};

async function showReport() {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) return vscode.window.showWarningMessage("Open a folder first.");
  const root = folder.uri.fsPath;
  const lines = report(root).flatMap(item => [
    `## ${item.name} (${item.lines} lines)`, path.relative(root, item.file), "",
    ...item.suggestions.map(s => `- line ${s.line}: ${s.name} (${s.lines} lines)`), ""
  ]);
  const content = lines.length ? lines.join("\n") : "No oversized components found.";
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ language: "markdown", content }));
}

exports.activate = context => context.subscriptions.push(
  vscode.commands.registerCommand("componentExtractor.extract", extract),
  vscode.commands.registerCommand("componentExtractor.hook", hook),
  vscode.commands.registerCommand("componentExtractor.dedupe", dedupe),
  vscode.commands.registerCommand("componentExtractor.report", showReport),
  vscode.workspace.registerTextDocumentContentProvider("extractor", { provideTextDocumentContent: uri => previews.get(uri.toString()) }),
  vscode.languages.registerCodeActionsProvider(
    [{ language: "javascriptreact", scheme: "file" }, { language: "typescriptreact", scheme: "file" }],
    actions, { providedCodeActionKinds: [vscode.CodeActionKind.RefactorExtract] })
);
