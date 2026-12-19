// How to launch this app's own standalone MCP server entrypoint (PLAN.md
// "Agent access via MCP"), for Settings' "Agent access (MCP)" self-serve
// config snippets (milestone 18) — a single computation shared by that one
// route so the client never has to guess a command itself.
//
// Three shapes: the portable download (`JOTA_LAUNCHER` set by `bin/jota`:
// `jota mcp`, a path that survives updates inside the download), compiled
// JS (`node <path-to-mcp/index.js>`), or TypeScript source in dev
// (`npx tsx <path-to-mcp/index.ts>`).
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface McpLaunchInfo {
  /** The executable an MCP host should invoke. */
  command: string;
  /** Complete args for `command`, entrypoint included, so callers never
   * need to append anything else. */
  args: string[];
}

/**
 * Derives `McpLaunchInfo` from a module's own `import.meta.url` — taken as a
 * parameter (rather than read internally) so it's testable against
 * fabricated `.ts`/`.js` URLs. `env` is likewise injectable.
 */
export function getMcpLaunchInfo(callerModuleUrl: string, env: NodeJS.ProcessEnv = process.env): McpLaunchInfo {
  if (env.JOTA_LAUNCHER) return { command: env.JOTA_LAUNCHER, args: ['mcp'] };

  const callerDir = path.dirname(fileURLToPath(callerModuleUrl));
  const isCompiled = callerModuleUrl.endsWith('.js');
  const entryPath = path.resolve(callerDir, '..', 'mcp', isCompiled ? 'index.js' : 'index.ts');
  return isCompiled ? { command: 'node', args: [entryPath] } : { command: 'npx', args: ['tsx', entryPath] };
}
