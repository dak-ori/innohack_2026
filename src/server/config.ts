// Runtime configuration from the process environment and command-line flags.
// `.env` is loaded into process.env by main.ts before this runs; nothing here reads files.

export interface AppConfig {
  port: number;
  host: string;
  demoMode: boolean;
  /** `--dev`: serve the client through Vite middleware instead of dist/client. */
  dev: boolean;
  /** `--lan`: bind all interfaces and print the LAN addresses. */
  lan: boolean;
}

export const DEFAULT_PORT = 3000;
export const DEFAULT_HOST = 'localhost';

export function readConfig(env: NodeJS.ProcessEnv, argv: readonly string[]): AppConfig {
  const lan = argv.includes('--lan');
  return {
    port: parsePort(env.PORT),
    host: lan ? '0.0.0.0' : env.HOST || DEFAULT_HOST,
    demoMode: parseDemoMode(env.DEMO_MODE),
    dev: argv.includes('--dev'),
    lan,
  };
}

function parsePort(raw: string | undefined): number {
  if (raw === undefined || raw === '') return DEFAULT_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`PORT must be an integer between 1 and 65535, got "${raw}"`);
  }
  return port;
}

/** DEMO_MODE defaults to on; only an explicit off value disables it. */
export function parseDemoMode(raw: string | undefined): boolean {
  if (raw === undefined || raw === '') return true;
  const value = raw.trim().toLowerCase();
  if (['on', 'true', '1', 'yes'].includes(value)) return true;
  if (['off', 'false', '0', 'no'].includes(value)) return false;
  throw new Error(`DEMO_MODE must be on or off, got "${raw}"`);
}
