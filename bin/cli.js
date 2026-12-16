#!/usr/bin/env node
"use strict";
const path = require("node:path");
const { plan, write, report } = require("../lib/core");
const { planHook } = require("../lib/hooks");
const { planDedupe } = require("../lib/dedupe");

const HELP = `react-component-extractor

  extract <file>     Split large JSX into components
  hook <file>        Move hook logic into a custom hook
  dedupe <file>      Merge repeated JSX into one component
  report [folder]    List oversized components

Nothing is written without --write.

Options:
  -w, --write           Apply the changes
  -o, --output <dir>    Folder for new components (extract)
  -t, --threshold <n>   Minimum JSX lines (extract, report)
  -n, --name <name>     Name of the new hook / shared component
  -c, --component <c>   Which component to take the hook from
  --move-state          Move useState into the new component when safe
  --github              Report as GitHub warnings
  -h, --help            Show this help`;

const COMMANDS = ["extract", "hook", "dedupe", "report"];
const VALUES = { "-o": "output", "--output": "output", "-t": "threshold", "--threshold": "threshold", "-n": "name", "--name": "name", "-c": "component", "--component": "component" };
const FLAGS = { "-w": "write", "--write": "write", "-h": "help", "--help": "help", "--move-state": "moveState", "--github": "github" };

function parseArgs(argv) {
  const rest = [...argv];
  const options = { command: COMMANDS.includes(rest[0]) ? rest.shift() : "extract" };
  while (rest.length) {
    const arg = rest.shift();
    if (FLAGS[arg]) options[FLAGS[arg]] = true;
    else if (VALUES[arg]) {
      const value = rest.shift();
      if (!value || value.startsWith("-")) throw new Error(`${arg} needs a value.`);
      options[VALUES[arg]] = value;
    } else if (!arg.startsWith("-") && !options.input) options.input = arg;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (options.threshold !== undefined) {
    options.threshold = Number(options.threshold);
    if (!Number.isInteger(options.threshold) || options.threshold < 1) throw new Error("Threshold must be a positive integer.");
  }
  return options;
}

const relative = file => path.relative(process.cwd(), file);
// keep file names from breaking the annotation syntax
const escape = text => text.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A").replace(/:/g, "%3A").replace(/,/g, "%2C");

function main(argv) {
  const options = parseArgs(argv);
  if (options.help || (options.command !== "report" && !options.input)) return console.log(HELP);

  if (options.command === "report") {
    const found = report(options.input || ".", options.threshold);
    if (!found.length) return console.log("No oversized components found.");
    for (const item of found) {
      if (options.github) {
        console.log(`::warning file=${escape(relative(item.file))}::${item.name} is ${item.lines} lines long`);
        continue;
      }
      console.log(`${relative(item.file)}  ${item.name}  (${item.lines} lines)`);
      for (const s of item.suggestions) console.log(`    line ${s.line}: ${s.name} (${s.lines} lines)`);
    }
    return found.length;
  }

  const result = { extract: plan, hook: planHook, dedupe: planDedupe }[options.command](options);
  for (const s of result.skipped) console.log(`Skipped${s.line ? ` line ${s.line}` : ""}: ${s.reason}.`);
  if (!result.files.length) return console.log("Nothing to change.");
  for (const c of result.components || []) console.log(`${c.name}: line ${c.line}, ${c.lines} lines, props: ${c.props.join(", ") || "none"}`);
  for (const h of result.hooks || []) console.log(`${h.name}(${h.params.join(", ")}) returns: ${h.returns.join(", ") || "nothing"}`);
  for (const m of result.merged || []) console.log(`${m.name}: ${m.copies} copies merged, props: ${m.props.join(", ") || "none"}`);
  for (const file of result.files) console.log(`  ${file.isNew ? "create" : "update"} ${relative(file.path)}`);
  if (!options.write) return console.log("\nPreview only. Run again with --write to apply.");
  write(result);
  console.log("\nDone.");
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`Error: ${error.message}`);
    process.exitCode = 1;
  }
}
module.exports = { parseArgs, main };
