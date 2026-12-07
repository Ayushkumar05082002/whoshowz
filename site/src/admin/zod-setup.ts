/**
 * hq's CSP (vercel.json) has no 'unsafe-eval'. zod v4 compiles fast object parsers with
 * `new Function`, and probes for it the first time a schema is built, which logs a CSP violation.
 * Jitless mode skips both. Must be main.tsx's first import: the contract schemas are built on import.
 */
import { z } from 'zod';

z.config({ jitless: true });
