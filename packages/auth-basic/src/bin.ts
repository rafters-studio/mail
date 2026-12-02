#!/usr/bin/env node
import { runEntryCommand } from "./generate.ts";

process.exitCode = await runEntryCommand(process.argv.slice(2), console.log, console.error);
