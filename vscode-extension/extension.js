"use strict";
const path = require("node:path");
const fs = require("node:fs");
const vscode = require("vscode");
const { plan, report } = require("../lib/core");

async function extract() {
  const editor = vscode.window.activeTextEditor;
  if (!editor) return;
  const { document, selection } = editor;
  const name = await vscode.window.showInputBox({
    prompt: "Component name (leave empty to auto-name)",
    validateInput: v => !v || /^[A-Z][A-Za-z0-9]*$/.test(v) ? null : "Use PascalCase, e.g. UserCard"
  });
  if (name === undefined) return;
  try {
    const version = document.version;
    const result = plan({
      input: document.uri.fsPath,
      code: document.getText(),
      range: { start: document.offsetAt(selection.start), end: document.offsetAt(selection.end) },
      name
    });
    if (!result.files.length) {
      return vscode.window.showWarningMessage(`Cannot extract: ${result.skipped[0]?.reason || "nothing found"}.`);
    }
    if (document.version !== version) return vscode.window.showWarningMessage("The file changed. Please try again.");
    const edit = new vscode.WorkspaceEdit();
    for (const file of result.files) {
      const uri = vscode.Uri.file(file.path);
      if (file.isNew) {
        if (fs.existsSync(file.path)) throw new Error(`Refusing to overwrite ${path.basename(file.path)}`);
        edit.createFile(uri, { overwrite: false });
        edit.insert(uri, new vscode.Position(0, 0), file.content);
      } else {
        const end = document.positionAt(document.getText().length);
        edit.replace(document.uri, new vscode.Range(new vscode.Position(0, 0), end), file.content);
      }
    }
    await vscode.workspace.applyEdit(edit);
  } catch (error) {
    vscode.window.showErrorMessage(error.message);
  }
}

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
  vscode.commands.registerCommand("componentExtractor.report", showReport)
);
