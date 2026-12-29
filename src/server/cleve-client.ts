import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { CLEVE_MCP_URL, CleveAuthError, type CleveAuthManager } from "./auth.ts";
import { extractCleveResult, type ExtractedCleveResult } from "./normalize.ts";
import type { CleveErrorCode } from "../shared/protocol.ts";

export class CleveUpstreamError extends Error {
  readonly code: CleveErrorCode;
  readonly details?: string;

  constructor(code: CleveErrorCode, message: string, details?: string) {
    super(message);
    this.name = "CleveUpstreamError";
    this.code = code;
    this.details = details;
  }
}

export interface CleveClientOptions {
  auth: CleveAuthManager;
  mcpUrl?: string;
}

export class CleveUpstreamClient {
  private readonly auth: CleveAuthManager;
  private readonly mcpUrl: string;

  private client: Client | null = null;
  private transport: StreamableHTTPClientTransport | null = null;
  private activeToken: string | null = null;
  private connectInFlight: Promise<Client> | null = null;

  constructor(options: CleveClientOptions) {
    this.auth = options.auth;
    this.mcpUrl = options.mcpUrl ?? CLEVE_MCP_URL;
  }

  async reset(): Promise<void> {
    const t = this.transport;
    const c = this.client;
    this.transport = null;
    this.client = null;
    this.activeToken = null;
    this.connectInFlight = null;
    try {
      await c?.close();
    } catch {
      // Ignore close errors.
    }
    try {
      await t?.close();
    } catch {
      // Ignore close errors.
    }
  }

  private async ensureConnected(token: string): Promise<Client> {
    if (this.client && this.activeToken === token) {
      return this.client;
    }

    if (this.connectInFlight) {
      return this.connectInFlight;
    }

    this.connectInFlight = (async () => {
      await this.reset();

      const transport = new StreamableHTTPClientTransport(new URL(this.mcpUrl), {
        requestInit: {
          headers: {
            Authorization: `Bearer ${token}`,
          },
        },
      });

      const client = new Client(
        { name: "cleve-antigravity-plugin", version: "1.0.0" },
        { capabilities: {} },
      );

      transport.onerror = (err) => {
        console.error("[cleve-ui] upstream transport error:", err?.message ?? err);
      };
      transport.onclose = () => {
        if (this.transport === transport) {
          this.transport = null;
          this.client = null;
          this.activeToken = null;
        }
      };

      await client.connect(transport);
      this.transport = transport;
      this.client = client;
      this.activeToken = token;
      return client;
    })().finally(() => {
      this.connectInFlight = null;
    });

    return this.connectInFlight;
  }

  async callCleve(
    toolName: string,
    args: Record<string, unknown> = {},
  ): Promise<ExtractedCleveResult> {
    const cleanArgs = stripUndefined(args);
    let token: string;
    try {
      token = await this.auth.getValidAccessToken(false);
    } catch (err) {
      throw mapToUpstreamError(err);
    }

    try {
      return await this.invokeOnce(toolName, cleanArgs, token);
    } catch (err) {
      if (isUnauthorizedError(err)) {
        // Refresh token once (or adopt a token freshly rotated by a sibling process) and reconnect.
        await this.reset();
        let refreshedToken: string;
        try {
          refreshedToken = await this.auth.getValidAccessToken(true, token);
        } catch (refreshErr) {
          throw mapToUpstreamError(refreshErr);
        }
        try {
          return await this.invokeOnce(toolName, cleanArgs, refreshedToken);
        } catch (retryErr) {
          if (isUnauthorizedError(retryErr)) {
            throw new CleveUpstreamError(
              "NOT_AUTHENTICATED",
              "Cleve rejected the access token. Please reconnect your Cleve account.",
            );
          }
          throw mapToUpstreamError(retryErr);
        }
      }

      if (isTransientTransportError(err)) {
        await this.reset();
        try {
          return await this.invokeOnce(toolName, cleanArgs, token);
        } catch (retryErr) {
          throw mapToUpstreamError(retryErr);
        }
      }

      throw mapToUpstreamError(err);
    }
  }

  private async invokeOnce(
    toolName: string,
    args: Record<string, unknown>,
    token: string,
  ): Promise<ExtractedCleveResult> {
    const client = await this.ensureConnected(token);
    const raw = await client.callTool({
      name: toolName,
      arguments: args,
    });
    const extracted = extractCleveResult(raw);
    if (extracted.isError) {
      throw new CleveUpstreamError(
        "UPSTREAM_ERROR",
        extracted.text || `Cleve tool ${toolName} returned an error.`,
      );
    }
    return extracted;
  }
}

function stripUndefined(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

function isUnauthorizedError(err: unknown): boolean {
  if (err instanceof StreamableHTTPError && err.code === 401) return true;
  if (err && typeof err === "object") {
    const rec = err as { code?: number; status?: number; message?: string };
    if (rec.code === 401 || rec.status === 401) return true;
    if (typeof rec.message === "string" && /\b401\b|unauthorized|invalid_token/i.test(rec.message)) {
      return true;
    }
  }
  return false;
}

function isTransientTransportError(err: unknown): boolean {
  if (err instanceof CleveUpstreamError || err instanceof CleveAuthError) return false;
  if (err instanceof StreamableHTTPError) {
    return err.code === 404 || err.code === 410 || err.code === 502 || err.code === 503;
  }
  if (err instanceof Error) {
    return /session|closed|ECONNRESET|socket|fetch failed|network/i.test(err.message);
  }
  return false;
}

function mapToUpstreamError(err: unknown): CleveUpstreamError {
  if (err instanceof CleveUpstreamError) return err;
  if (err instanceof CleveAuthError) {
    return new CleveUpstreamError(err.code, err.message);
  }
  if (err instanceof StreamableHTTPError) {
    if (err.code === 401) {
      return new CleveUpstreamError(
        "NOT_AUTHENTICATED",
        "Cleve session unauthorized. Please sign in again.",
      );
    }
    return new CleveUpstreamError(
      "UPSTREAM_ERROR",
      `Cleve MCP request failed (${err.code}): ${err.message}`,
    );
  }
  const msg = err instanceof Error ? err.message : String(err);
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT/i.test(msg)) {
    return new CleveUpstreamError("NETWORK_ERROR", `Unable to reach Cleve: ${msg}`);
  }
  return new CleveUpstreamError("UPSTREAM_ERROR", msg);
}
