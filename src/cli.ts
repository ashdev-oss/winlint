#!/usr/bin/env node
import { main } from './main.js';

// A reader such as `head` closing the pipe early is not an error. Left alone, it would end the run
// with exit code 1, which means "errors found", and print a stack trace.
process.stdout.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EPIPE') process.exit(0);
  throw error;
});

process.exitCode = await main(process.argv.slice(2));
