#!/usr/bin/env node
"use strict";
const path = require("node:path");
const { plan, write, report, DEFAULT_THRESHOLD } = require("../lib/core");

const HELP = `react-component-extractor

  extract <file>        Preview the extraction (nothing is written)
  extract <file> --write   Apply it
  report [folder]       List oversized components

Options:
  -o, --output <dir>    Where new components go (default: ./components next to the file)
  -t, --threshold <n>   Minimum JSX lines to extract (default: ${DEFAULT_THRESHOLD})
  -w, --write           Write the changes
  -h, --help            Show this help`;

function parseArgs(argv) {
  const options = { command: "extract", threshold: DEFAULT_THRESHOLD, write: false };
  const rest = [...argv];
  if (rest[0] === "extract" || rest[0] === "report") options.command = rest.shift();
  const value = flag => {
    const next = rest.shift();
    if (!next || next.startsWith("-")) throw new Error(`${flag} needs a value.`);
    return next;
  };
  while (rest.length) {
    const arg = rest.shift();
    if (arg === "-h" || arg === "--help") options.help = true;
    else if (arg === "-w" || arg === "--write") options.write = true;
    else if (arg === "-o" || arg === "--output") options.output = value(arg);
    else if (arg === "-t" || arg === "--threshold") options.threshold = Number(value(arg));
    else if (!arg.startsWith("-") && !options.input) options.input = arg;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!Number.isInteger(options.threshold) || options.threshold < 1) throw new Error("Threshold must be a positive integer.");
  return options;
}

function main(argv) {
  const options = parseArgs(argv);
  const relative = file => path.relative(process.cwd(), file);
  if (options.help || (options.command === "extract" && !options.input)) return console.log(HELP);

  if (options.command === "report") {
    const found = report(options.input || ".", options.threshold);
    if (!found.length) return console.log("No oversized components found.");
    for (const item of found) {
      console.log(`${relative(item.file)}  ${item.name}  (${item.lines} lines)`);
      for (const s of item.suggestions) console.log(`    line ${s.line}: ${s.name} (${s.lines} lines)`);
    }
    return;
  }

  const result = plan(options);
  for (const s of result.skipped) console.log(`Skipped section at line ${s.line}: ${s.reason}.`);
  if (!result.components.length) return console.log("Nothing to extract. Try a lower --threshold.");
  for (const c of result.components) console.log(`${c.name}: line ${c.line}, ${c.lines} lines, props: ${c.props.join(", ") || "none"}`);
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
