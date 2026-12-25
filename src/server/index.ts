import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createCleveMcpServer } from "./server.ts";

export interface CliConfig {
  dataDir: string;
  appHtmlPath: string;
}

export function parseCliArgs(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
  moduleUrl: string = import.meta.url,
): CliConfig {
  let dataDir = env.CLEVE_DATA_DIR || join(homedir(), ".gemini", "antigravity", "plugin_data", "cleve");
  let appHtmlPath = env.CLEVE_APP_HTML || "";

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--data-dir" || arg === "--data_dir") {
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        dataDir = next;
        i++;
      }
    } else if (arg.startsWith("--data-dir=") || arg.startsWith("--data_dir=")) {
      dataDir = arg.slice(arg.indexOf("=") + 1);
    } else if (arg === "--app-html" || arg === "--app_html") {
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        appHtmlPath = next;
        i++;
      }
    } else if (arg.startsWith("--app-html=") || arg.startsWith("--app_html=")) {
      appHtmlPath = arg.slice(arg.indexOf("=") + 1);
    }
  }

  if (!appHtmlPath) {
    const baseDir = dirname(fileURLToPath(moduleUrl));
    appHtmlPath = join(baseDir, "app.html");
  }

  return {
    dataDir: resolve(expandHome(dataDir)),
    appHtmlPath: resolve(expandHome(appHtmlPath)),
  };
}

function expandHome(p: string): string {
  if (p === "~") return homedir();
  if (p.startsWith("~/")) return join(homedir(), p.slice(2));
  return p;
}

async function main(): Promise<void> {
  // Guard stdout against any accidental console.log from dependencies.
  console.log = (...args: unknown[]) => {
    console.error(...args);
  };

  const config = parseCliArgs(process.argv.slice(2));
  const { server, dispose } = createCleveMcpServer({
    dataDir: config.dataDir,
    appHtmlPath: config.appHtmlPath,
  });

  const transport = new StdioServerTransport();

  const shutdown = async () => {
    try {
      await dispose();
      await server.close();
    } catch {
      // Ignore shutdown errors.
    }
  };

  process.once("SIGINT", () => {
    void shutdown().finally(() => process.exit(0));
  });
  process.once("SIGTERM", () => {
    void shutdown().finally(() => process.exit(0));
  });

  await server.connect(transport);
  console.error(
    `[cleve-ui] MCP App server ready (dataDir=${config.dataDir}, appHtml=${config.appHtmlPath})`,
  );
}

void main().catch((err) => {
  console.error("[cleve-ui] fatal startup error:", err);
  process.exit(1);
});
