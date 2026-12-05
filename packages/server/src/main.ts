/**
 * Run the coordination server.
 *
 *   node packages/server/src/main.ts [--host 127.0.0.1] [--port 8787] [--state FILE] [--static DIR]
 *
 * `--static simulator` also serves the interactive simulator at http://HOST:PORT/.
 */
import { resolve } from "node:path";
import { startServer } from "./server.ts";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const s = await startServer({
  host: arg("host") ?? "127.0.0.1",
  port: Number(arg("port") ?? 8787),
  ...(arg("state") ? { statePath: resolve(arg("state")!) } : {}),
  ...(arg("static") ? { staticDir: resolve(arg("static")!) } : {}),
  log: (line) => console.log(`${new Date().toISOString()} ${line}`),
});
const stop = () => void s.close().then(() => process.exit(0));
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
