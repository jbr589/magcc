#!/usr/bin/env node
// @jbr589/cli — process entry point (source and bundle).
import { runCli } from './run';

process.exitCode = await runCli(process.argv.slice(2));
