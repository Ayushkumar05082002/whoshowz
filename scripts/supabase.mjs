#!/usr/bin/env node
/**
 * Runs the project-local Supabase CLI with .env.local loaded (via `node --env-file-if-exists`),
 * so SUPABASE_ACCESS_TOKEN / SUPABASE_DB_PASSWORD never have to be typed or exported.
 *
 *   npm run sb -- link --project-ref <ref>
 *   npm run db:push
 *   npm run fn:deploy
 *
 * Hosted changes still need an explicit --yes on the command line (the CLI ignores env files
 * for that on purpose).
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const pkg = require.resolve('supabase/package.json');
const bin = join(dirname(pkg), require(pkg).bin.supabase);

const args = process.argv.slice(2);
// `--password` is how v3 takes the DB password for --remote; read it from the env when set.
if (args.includes('--remote') && process.env.SUPABASE_DB_PASSWORD && !args.some((a) => a.startsWith('--password'))) {
  args.push('--password', process.env.SUPABASE_DB_PASSWORD);
}

const child = spawn(process.execPath, [bin, ...args], { stdio: 'inherit', env: process.env });
child.on('exit', (code) => process.exit(code ?? 1));
