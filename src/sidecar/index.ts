#!/usr/bin/env node
/**
 * Cleve Antigravity Sidecar Web UI Backend (`sidecar://cleve/viewer/`).
 *
 * Serves the exact same single-file Cleve UI (`dist/app.html`) in Antigravity's
 * right auxiliary pane when the user clicks `sidecar://cleve/viewer/?noteId=<id>`
 * or `?folderId=<id>` links in chat, and exposes the active conversation's Cleve
 * links (`app_chat_links`) while sharing `${PLUGIN_DATA}/oauth.json` with the
 * `cleve_ui` MCP App server (no second sign-in required).
 */

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
// @ts-ignore — sidecar_sdk is provided at runtime by Antigravity's sidecar host
import { SidecarApp } from "sidecar_sdk";
import { APP_TOOLS } from "../shared/protocol.ts";
import { createCleveMcpServer } from "../server/server.ts";
import { scanConversationCleveLinks } from "./chat-links.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const dataDir =
  process.env.PLUGIN_DATA ||
  join(homedir(), ".gemini", "antigravity", "plugin_data", "cleve");
const appHtmlPath =
  process.env.CLEVE_APP_HTML || resolve(__dirname, "app.html");

const cleveCore = createCleveMcpServer({
  dataDir,
  appHtmlPath,
});

const app = new SidecarApp();

function loadSidecarHtml(): string {
  if (!existsSync(appHtmlPath)) {
    return `<!doctype html><html><body style="font-family:system-ui;padding:24px"><h2>Cleve UI bundle missing</h2><p>Expected ${appHtmlPath}</p></body></html>`;
  }
  const baseHtml = readFileSync(appHtmlPath, "utf8");
  const bootstrapTags = `<script src="/preload.js"></script>\n  <script>window.__CLEVE_SIDECAR_MODE__=true;</script>`;
  if (baseHtml.includes("</head>")) {
    return baseHtml.replace("</head>", `  ${bootstrapTags}\n</head>`);
  }
  return `${bootstrapTags}\n${baseHtml}`;
}

app.page("/", () => loadSidecarHtml());

app.api(
  "/api/tool",
  async (data: Record<string, unknown>) => {
    const name = typeof data.name === "string" ? data.name : "";
    const args =
      data.args && typeof data.args === "object" && !Array.isArray(data.args)
        ? (data.args as Record<string, unknown>)
        : {};

    if (!name.startsWith("app_")) {
      return {
        ok: false,
        error: {
          code: "INVALID_ARGUMENT",
          message: `Tool "${name}" is not callable from the Cleve sidecar UI.`,
        },
      };
    }

    if (name === APP_TOOLS.CHAT_LINKS) {
      const convId =
        typeof args.conversationId === "string" && args.conversationId.trim().length > 0
          ? args.conversationId.trim()
          : app.config.conversationId || "";
      const links = convId ? scanConversationCleveLinks(convId) : [];
      return {
        ok: true,
        conversationId: convId || null,
        links,
      };
    }

    const res = await cleveCore.callTool(name, args);
    return (
      res.structuredContent ?? {
        ok: !res.isError,
        rawText: res.content?.[0]?.text ?? "",
      }
    );
  },
  "POST",
);

const shutdown = async () => {
  try {
    await cleveCore.dispose();
  } finally {
    process.exit(0);
  }
};
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

app.run();
