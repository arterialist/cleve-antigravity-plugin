import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from "node:http";
import { mkdir, open, readFile, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { AddressInfo } from "node:net";
import { atomicWriteJson } from "./ui-state.ts";

export const CLEVE_MCP_URL = "https://app.cleve.ai/mcp";
const DEFAULT_PROTECTED_RESOURCE_URL =
  "https://app.cleve.ai/.well-known/oauth-protected-resource/mcp";
const DEFAULT_CLERK_AS_ISSUER = "https://clerk.cleve.ai";
const REFRESH_LEEWAY_MS = 5 * 60_000;
const AUTH_SESSION_TIMEOUT_MS = 10 * 60_000;
const REFRESH_LOCK_STALE_MS = 30_000;
const REFRESH_LOCK_WAIT_TIMEOUT_MS = 12_000;
const REFRESH_LOCK_POLL_MS = 75;

export interface ProtectedResourceMetadata {
  resource?: string;
  authorization_servers?: string[];
  scopes_supported?: string[];
}

export interface AuthorizationServerMetadata {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint?: string;
  scopes_supported?: string[];
  code_challenge_methods_supported?: string[];
  token_endpoint_auth_methods_supported?: string[];
}

export interface StoredOAuthState {
  version: 1;
  mcpUrl: string;
  resource?: string;
  issuer: string;
  tokenEndpoint: string;
  authorizationEndpoint: string;
  registrationEndpoint?: string;
  clientId: string;
  clientSecret?: string;
  redirectUri: string;
  accessToken: string;
  refreshToken?: string;
  tokenType: string;
  scope?: string;
  expiresAt?: number;
  accountHint?: string;
  updatedAt: number;
}

interface PendingAuthSession {
  state: string;
  codeVerifier: string;
  authUrl: string;
  callbackUrl: string;
  startedAt: number;
  status: "pending" | "authenticated" | "error";
  error?: string;
  server: HttpServer;
  timeout: NodeJS.Timeout;
  asMeta: AuthorizationServerMetadata;
  resource: string;
  clientId: string;
  clientSecret?: string;
}

export interface AuthManagerOptions {
  dataDir: string;
  mcpUrl?: string;
  fetchImpl?: typeof fetch;
  onAuthenticated?: () => void;
  onSignedOut?: () => void;
}

export class CleveAuthError extends Error {
  readonly code: "NOT_AUTHENTICATED" | "AUTH_FAILED" | "NETWORK_ERROR";
  constructor(
    code: "NOT_AUTHENTICATED" | "AUTH_FAILED" | "NETWORK_ERROR",
    message: string,
  ) {
    super(message);
    this.name = "CleveAuthError";
    this.code = code;
  }
}

export class CleveAuthManager {
  private readonly oauthFilePath: string;
  private readonly refreshLockPath: string;
  private readonly mcpUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly onAuthenticated?: () => void;
  private readonly onSignedOut?: () => void;

  private stored: StoredOAuthState | null | undefined = undefined;
  private storedFileKey: string | null = null;
  private pending: PendingAuthSession | null = null;
  private refreshInFlight: Promise<string> | null = null;

  constructor(options: AuthManagerOptions) {
    this.oauthFilePath = join(options.dataDir, "oauth.json");
    this.refreshLockPath = join(options.dataDir, "oauth.refresh.lock");
    this.mcpUrl = options.mcpUrl ?? CLEVE_MCP_URL;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.onAuthenticated = options.onAuthenticated;
    this.onSignedOut = options.onSignedOut;
  }

  /**
   * Loads stored OAuth state, automatically reloading from disk whenever another
   * process (e.g. `server.mjs` vs `sidecar.mjs`) updates or deletes `oauth.json`.
   */
  async loadStored(forceReload = false): Promise<StoredOAuthState | null> {
    let fileKey: string;
    try {
      const st = await stat(this.oauthFilePath);
      fileKey = `${st.ino}:${st.size}:${st.mtimeMs}`;
    } catch {
      this.stored = null;
      this.storedFileKey = null;
      return null;
    }

    if (
      !forceReload &&
      this.stored !== undefined &&
      this.storedFileKey !== null &&
      this.storedFileKey === fileKey
    ) {
      return this.stored;
    }

    try {
      const raw = await readFile(this.oauthFilePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<StoredOAuthState>;
      if (
        parsed &&
        typeof parsed === "object" &&
        typeof parsed.accessToken === "string" &&
        parsed.accessToken.length > 0 &&
        typeof parsed.clientId === "string" &&
        typeof parsed.tokenEndpoint === "string"
      ) {
        this.stored = parsed as StoredOAuthState;
        this.storedFileKey = fileKey;
        return this.stored;
      }
    } catch {
      // Corrupt or unreadable file.
    }
    this.stored = null;
    this.storedFileKey = null;
    return null;
  }

  async getStatus(): Promise<{
    authenticated: boolean;
    accountHint?: string;
    expiresAt?: number;
    pendingAuth?: { authUrl: string; startedAt: number };
  }> {
    const stored = await this.loadStored();
    const pendingAuth =
      this.pending && this.pending.status === "pending"
        ? { authUrl: this.pending.authUrl, startedAt: this.pending.startedAt }
        : undefined;

    if (!stored) {
      return { authenticated: false, ...(pendingAuth ? { pendingAuth } : {}) };
    }

    const expired =
      typeof stored.expiresAt === "number" &&
      Date.now() >= stored.expiresAt - REFRESH_LEEWAY_MS;

    if (expired && !stored.refreshToken) {
      return { authenticated: false, ...(pendingAuth ? { pendingAuth } : {}) };
    }

    return {
      authenticated: true,
      ...(stored.accountHint ? { accountHint: stored.accountHint } : {}),
      ...(stored.expiresAt ? { expiresAt: stored.expiresAt } : {}),
      ...(pendingAuth ? { pendingAuth } : {}),
    };
  }

  async isAuthenticated(): Promise<boolean> {
    const status = await this.getStatus();
    return status.authenticated;
  }

  async getValidAccessToken(
    forceRefresh = false,
    failedAccessToken?: string,
  ): Promise<string> {
    const stored = await this.loadStored();
    if (!stored) {
      throw new CleveAuthError(
        "NOT_AUTHENTICATED",
        "Not signed in to Cleve. Connect your Cleve account to continue.",
      );
    }

    const isExpiring = (s: StoredOAuthState) =>
      typeof s.expiresAt === "number" && Date.now() >= s.expiresAt - REFRESH_LEEWAY_MS;

    // If a sibling process already refreshed `oauth.json` to a newer access token
    // than the one that just returned 401, adopt it immediately without calling Clerk!
    if (
      forceRefresh &&
      failedAccessToken &&
      stored.accessToken !== failedAccessToken &&
      !isExpiring(stored)
    ) {
      return stored.accessToken;
    }

    const needsRefresh = forceRefresh || isExpiring(stored);
    if (!needsRefresh) {
      return stored.accessToken;
    }

    if (!stored.refreshToken) {
      if (!forceRefresh) return stored.accessToken;
      throw new CleveAuthError(
        "NOT_AUTHENTICATED",
        "Cleve session expired and no refresh token is available. Please sign in again.",
      );
    }

    if (!this.refreshInFlight) {
      this.refreshInFlight = this.performLockedTokenRefresh(
        forceRefresh,
        failedAccessToken ?? stored.accessToken,
      ).finally(() => {
        this.refreshInFlight = null;
      });
    }
    return this.refreshInFlight;
  }

  /**
   * Serializes token refreshes across separate processes (`server.mjs` and `sidecar.mjs`)
   * using an exclusive lockfile so Clerk's single-use rotating refresh tokens are never
   * consumed twice in parallel.
   */
  private async performLockedTokenRefresh(
    forceRefresh: boolean,
    staleAccessToken: string,
  ): Promise<string> {
    return await this.withRefreshLock(async () => {
      // Double-check disk INSIDE the lock: another process may have just rotated tokens!
      const latest = await this.loadStored(true);
      if (!latest) {
        throw new CleveAuthError(
          "NOT_AUTHENTICATED",
          "Not signed in to Cleve. Connect your Cleve account to continue.",
        );
      }

      const latestExpired =
        typeof latest.expiresAt === "number" &&
        Date.now() >= latest.expiresAt - REFRESH_LEEWAY_MS;

      if (latest.accessToken !== staleAccessToken && !latestExpired) {
        return latest.accessToken;
      }

      if (!forceRefresh && !latestExpired) {
        return latest.accessToken;
      }

      if (!latest.refreshToken) {
        throw new CleveAuthError(
          "NOT_AUTHENTICATED",
          "Cleve session expired and no refresh token is available. Please sign in again.",
        );
      }

      return await this.performTokenRefresh(latest);
    });
  }

  private async performTokenRefresh(stored: StoredOAuthState): Promise<string> {
    const requestRefresh = async (includeResource: boolean) => {
      const params = new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: stored.refreshToken!,
        client_id: stored.clientId,
      });
      if (stored.clientSecret) {
        params.set("client_secret", stored.clientSecret);
      }
      if (includeResource && stored.resource) {
        params.set("resource", stored.resource);
      }

      let response: Response;
      try {
        response = await this.fetchImpl(stored.tokenEndpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            Accept: "application/json",
          },
          body: params.toString(),
        });
      } catch (err) {
        throw new CleveAuthError(
          "NETWORK_ERROR",
          `Failed to reach Cleve OAuth token endpoint: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      const bodyText = await response.text();
      return { response, bodyText };
    };

    let { response, bodyText } = await requestRefresh(Boolean(stored.resource));

    // If the authorization server rejected the optional RFC 8707 resource parameter
    // (invalid_target) without consuming the refresh token, retry once without resource.
    if (
      !response.ok &&
      response.status === 400 &&
      stored.resource &&
      /invalid_target|resource/i.test(bodyText)
    ) {
      ({ response, bodyText } = await requestRefresh(false));
    }

    if (!response.ok) {
      console.error(
        `[cleve-ui] OAuth token refresh failed (${response.status}): ${bodyText.slice(0, 200)}`,
      );
      if (response.status === 400 || response.status === 401) {
        // Before clearing oauth.json, re-check disk in case another process wrote fresh tokens.
        const onDisk = await this.loadStored(true);
        if (
          onDisk &&
          (onDisk.accessToken !== stored.accessToken ||
            onDisk.refreshToken !== stored.refreshToken)
        ) {
          return onDisk.accessToken;
        }
        // Refresh token is genuinely revoked/expired; clear stored state so UI prompts re-auth.
        await this.signOut();
        throw new CleveAuthError(
          "NOT_AUTHENTICATED",
          "Your Cleve session expired. Please reconnect your Cleve account.",
        );
      }
      throw new CleveAuthError(
        "AUTH_FAILED",
        `Token refresh failed (${response.status}): ${bodyText.slice(0, 240)}`,
      );
    }

    const tokenData = parseJsonObject(bodyText, "token refresh response");
    const accessToken =
      typeof tokenData.access_token === "string" ? tokenData.access_token : "";
    if (!accessToken) {
      throw new CleveAuthError("AUTH_FAILED", "Token refresh response missing access_token.");
    }

    const expiresIn =
      typeof tokenData.expires_in === "number" ? tokenData.expires_in : undefined;
    const next: StoredOAuthState = {
      ...stored,
      accessToken,
      refreshToken:
        typeof tokenData.refresh_token === "string" && tokenData.refresh_token.length > 0
          ? tokenData.refresh_token
          : stored.refreshToken,
      tokenType:
        typeof tokenData.token_type === "string" ? tokenData.token_type : stored.tokenType,
      scope: typeof tokenData.scope === "string" ? tokenData.scope : stored.scope,
      expiresAt: expiresIn ? Date.now() + expiresIn * 1000 : stored.expiresAt,
      accountHint:
        extractAccountHintFromJwt(accessToken) ?? stored.accountHint,
      updatedAt: Date.now(),
    };

    await this.persistStored(next);
    return next.accessToken;
  }

  private async withRefreshLock<T>(fn: () => Promise<T>): Promise<T> {
    await mkdir(dirname(this.refreshLockPath), { recursive: true, mode: 0o700 });
    const deadline = Date.now() + REFRESH_LOCK_WAIT_TIMEOUT_MS;
    let acquired = false;

    while (!acquired) {
      try {
        const handle = await open(this.refreshLockPath, "wx", 0o600);
        try {
          await handle.writeFile(
            JSON.stringify({ pid: process.pid, at: Date.now() }) + "\n",
            "utf8",
          );
        } finally {
          await handle.close();
        }
        acquired = true;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code !== "EEXIST") {
          // Unexpected filesystem error; fall back to executing without lock.
          break;
        }
        // Reclaim stale lock left behind by a crashed process.
        try {
          const lockStat = await stat(this.refreshLockPath);
          if (Date.now() - lockStat.mtimeMs > REFRESH_LOCK_STALE_MS) {
            await rm(this.refreshLockPath, { force: true });
            continue;
          }
        } catch {
          // Lock was just released by the other process; retry immediately.
          continue;
        }
        if (Date.now() >= deadline) {
          // Timed out waiting; break and rely on double-checked disk reload.
          break;
        }
        await new Promise((r) => setTimeout(r, REFRESH_LOCK_POLL_MS));
      }
    }

    try {
      return await fn();
    } finally {
      if (acquired) {
        await rm(this.refreshLockPath, { force: true }).catch(() => {});
      }
    }
  }

  /**
   * Starts RFC 9728 + RFC 8414 discovery, RFC 7591 Dynamic Client Registration,
   * and an ephemeral localhost OAuth 2.0 PKCE (S256) loopback callback server.
   */
  async startAuthFlow(force = false): Promise<{
    authUrl: string;
    state: string;
    callbackUrl: string;
  }> {
    if (this.pending && this.pending.status === "pending" && !force) {
      return {
        authUrl: this.pending.authUrl,
        state: this.pending.state,
        callbackUrl: this.pending.callbackUrl,
      };
    }

    await this.cleanupPending();

    const { resourceMeta, asMeta } = await this.discoverOAuthMetadata();
    const { server, callbackUrl } = await this.startLoopbackServer();

    try {
      const registration = await this.registerDynamicClient(asMeta, callbackUrl);
      const codeVerifier = generateCodeVerifier();
      const codeChallenge = generateCodeChallenge(codeVerifier);
      const state = base64UrlEncode(randomBytes(24));

      const baseScopes =
        resourceMeta.scopes_supported && resourceMeta.scopes_supported.length > 0
          ? [...resourceMeta.scopes_supported]
          : ["profile", "email"];
      if (
        asMeta.scopes_supported?.includes("offline_access") &&
        !baseScopes.includes("offline_access")
      ) {
        baseScopes.push("offline_access");
      }
      const scopes = baseScopes;

      const resource = resourceMeta.resource ?? this.mcpUrl;

      const authUrlObj = new URL(asMeta.authorization_endpoint);
      authUrlObj.searchParams.set("response_type", "code");
      authUrlObj.searchParams.set("client_id", registration.clientId);
      authUrlObj.searchParams.set("redirect_uri", callbackUrl);
      authUrlObj.searchParams.set("code_challenge", codeChallenge);
      authUrlObj.searchParams.set("code_challenge_method", "S256");
      authUrlObj.searchParams.set("state", state);
      if (scopes.length > 0) {
        authUrlObj.searchParams.set("scope", scopes.join(" "));
      }
      authUrlObj.searchParams.set("resource", resource);

      const authUrl = authUrlObj.toString();

      const timeout = setTimeout(() => {
        if (this.pending && this.pending.state === state && this.pending.status === "pending") {
          this.pending.status = "error";
          this.pending.error = "Sign-in timed out. Click Connect Cleve to try again.";
          this.closeServerSafely(server);
        }
      }, AUTH_SESSION_TIMEOUT_MS);
      timeout.unref?.();

      this.pending = {
        state,
        codeVerifier,
        authUrl,
        callbackUrl,
        startedAt: Date.now(),
        status: "pending",
        server,
        timeout,
        asMeta,
        resource,
        clientId: registration.clientId,
        clientSecret: registration.clientSecret,
      };

      return { authUrl, state, callbackUrl };
    } catch (err) {
      this.closeServerSafely(server);
      throw err;
    }
  }

  async pollAuth(state?: string): Promise<{
    status: "authenticated" | "pending" | "error" | "idle";
    error?: string;
    accountHint?: string;
  }> {
    if (this.pending) {
      if (!state || this.pending.state === state) {
        if (this.pending.status === "authenticated") {
          const stored = await this.loadStored();
          return {
            status: "authenticated",
            ...(stored?.accountHint ? { accountHint: stored.accountHint } : {}),
          };
        }
        if (this.pending.status === "error") {
          return {
            status: "error",
            error: this.pending.error ?? "Authentication failed.",
          };
        }
        return { status: "pending" };
      }
    }

    const stored = await this.loadStored();
    if (stored) {
      return {
        status: "authenticated",
        ...(stored.accountHint ? { accountHint: stored.accountHint } : {}),
      };
    }

    return { status: "idle" };
  }

  async signOut(): Promise<void> {
    await this.cleanupPending();
    this.stored = null;
    this.storedFileKey = null;
    try {
      await rm(this.oauthFilePath, { force: true });
    } catch {
      // Ignore if absent.
    }
    this.onSignedOut?.();
  }

  async dispose(): Promise<void> {
    await this.cleanupPending();
  }

  async discoverOAuthMetadata(): Promise<{
    resourceMeta: ProtectedResourceMetadata;
    asMeta: AuthorizationServerMetadata;
  }> {
    let prmUrl = DEFAULT_PROTECTED_RESOURCE_URL;
    let resourceMeta: ProtectedResourceMetadata = {
      resource: this.mcpUrl,
      authorization_servers: [DEFAULT_CLERK_AS_ISSUER],
      scopes_supported: ["profile", "email"],
    };

    // 1. Probe MCP endpoint to read WWW-Authenticate resource_metadata (RFC 9728).
    try {
      const probe = await this.fetchImpl(this.mcpUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 0,
          method: "initialize",
          params: {
            protocolVersion: "2025-03-26",
            capabilities: {},
            clientInfo: { name: "cleve-antigravity-probe", version: "1.0.0" },
          },
        }),
      });
      const wwwAuth = probe.headers.get("www-authenticate");
      if (wwwAuth) {
        const parsedUrl = parseWwwAuthenticateResourceMetadata(wwwAuth);
        if (parsedUrl) prmUrl = parsedUrl;
      }
    } catch {
      // Fall back to well-known URL directly.
    }

    // 2. Fetch RFC 9728 Protected Resource Metadata.
    try {
      const prmResp = await this.fetchImpl(prmUrl, {
        headers: { Accept: "application/json" },
      });
      if (prmResp.ok) {
        const prmJson = (await prmResp.json()) as ProtectedResourceMetadata;
        if (prmJson && typeof prmJson === "object") {
          resourceMeta = { ...resourceMeta, ...prmJson };
        }
      }
    } catch {
      // Keep defaults and try AS discovery next.
    }

    const issuer =
      resourceMeta.authorization_servers?.[0] ?? DEFAULT_CLERK_AS_ISSUER;
    const asDiscoveryUrl = buildAuthServerMetadataUrl(issuer);

    // 3. Fetch RFC 8414 Authorization Server Metadata.
    let asResp: Response;
    try {
      asResp = await this.fetchImpl(asDiscoveryUrl, {
        headers: { Accept: "application/json" },
      });
    } catch (err) {
      throw new CleveAuthError(
        "NETWORK_ERROR",
        `Failed to fetch Cleve OAuth authorization server metadata from ${asDiscoveryUrl}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    if (!asResp.ok) {
      throw new CleveAuthError(
        "AUTH_FAILED",
        `Authorization server discovery failed (${asResp.status}) at ${asDiscoveryUrl}`,
      );
    }

    const asMeta = (await asResp.json()) as AuthorizationServerMetadata;
    if (!asMeta.authorization_endpoint || !asMeta.token_endpoint) {
      throw new CleveAuthError(
        "AUTH_FAILED",
        "Authorization server metadata is missing authorization_endpoint or token_endpoint.",
      );
    }

    return { resourceMeta, asMeta };
  }

  private async registerDynamicClient(
    asMeta: AuthorizationServerMetadata,
    redirectUri: string,
  ): Promise<{ clientId: string; clientSecret?: string }> {
    if (!asMeta.registration_endpoint) {
      throw new CleveAuthError(
        "AUTH_FAILED",
        "Cleve authorization server did not advertise a dynamic client registration endpoint.",
      );
    }

    let resp: Response;
    try {
      resp = await this.fetchImpl(asMeta.registration_endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          client_name: "Cleve for Antigravity",
          redirect_uris: [redirectUri],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
        }),
      });
    } catch (err) {
      throw new CleveAuthError(
        "NETWORK_ERROR",
        `Dynamic client registration failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    const bodyText = await resp.text();
    if (!resp.ok) {
      throw new CleveAuthError(
        "AUTH_FAILED",
        `Cleve OAuth client registration rejected (${resp.status}): ${bodyText.slice(0, 240)}`,
      );
    }

    const json = parseJsonObject(bodyText, "DCR response");
    const clientId = typeof json.client_id === "string" ? json.client_id : "";
    if (!clientId) {
      throw new CleveAuthError("AUTH_FAILED", "DCR response did not include client_id.");
    }
    const clientSecret =
      typeof json.client_secret === "string" && json.client_secret.length > 0
        ? json.client_secret
        : undefined;
    return { clientId, clientSecret };
  }

  private async startLoopbackServer(): Promise<{
    server: HttpServer;
    callbackUrl: string;
  }> {
    const server = createServer((req, res) => {
      void this.handleCallbackRequest(req, res);
    });

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });

    const address = server.address() as AddressInfo | null;
    if (!address || typeof address.port !== "number") {
      this.closeServerSafely(server);
      throw new CleveAuthError("AUTH_FAILED", "Failed to allocate local loopback callback port.");
    }

    const callbackUrl = `http://127.0.0.1:${address.port}/oauth/callback`;
    return { server, callbackUrl };
  }

  private async handleCallbackRequest(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const pending = this.pending;
    const urlObj = new URL(req.url ?? "/", "http://127.0.0.1");

    if (urlObj.pathname !== "/oauth/callback") {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found");
      return;
    }

    if (!pending || pending.status !== "pending") {
      sendCallbackHtml(
        res,
        400,
        "Sign-in session expired",
        "This Cleve authorization session is no longer active. Return to Antigravity and click Connect Cleve to try again.",
        false,
      );
      return;
    }

    const oauthError = urlObj.searchParams.get("error");
    const oauthErrorDesc = urlObj.searchParams.get("error_description");
    if (oauthError) {
      pending.status = "error";
      pending.error = oauthErrorDesc || oauthError;
      clearTimeout(pending.timeout);
      sendCallbackHtml(
        res,
        400,
        "Cleve sign-in canceled",
        pending.error,
        false,
      );
      this.closeServerSafely(pending.server);
      return;
    }

    const returnedState = urlObj.searchParams.get("state");
    const code = urlObj.searchParams.get("code");
    if (!returnedState || returnedState !== pending.state || !code) {
      pending.status = "error";
      pending.error = "OAuth state verification failed or authorization code was missing.";
      clearTimeout(pending.timeout);
      sendCallbackHtml(res, 400, "Sign-in verification failed", pending.error, false);
      this.closeServerSafely(pending.server);
      return;
    }

    try {
      await this.exchangeCodeForTokens(pending, code);
      pending.status = "authenticated";
      clearTimeout(pending.timeout);
      sendCallbackHtml(
        res,
        200,
        "Cleve is connected",
        "You can close this tab and return to Antigravity — your Cleve workspace is loading now.",
        true,
      );
      this.onAuthenticated?.();
    } catch (err) {
      pending.status = "error";
      pending.error = err instanceof Error ? err.message : String(err);
      clearTimeout(pending.timeout);
      sendCallbackHtml(res, 500, "Could not complete Cleve sign-in", pending.error, false);
    } finally {
      this.closeServerSafely(pending.server);
    }
  }

  private async exchangeCodeForTokens(
    pending: PendingAuthSession,
    code: string,
  ): Promise<void> {
    const params = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: pending.callbackUrl,
      client_id: pending.clientId,
      code_verifier: pending.codeVerifier,
      resource: pending.resource,
    });
    if (pending.clientSecret) {
      params.set("client_secret", pending.clientSecret);
    }

    const resp = await this.fetchImpl(pending.asMeta.token_endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: params.toString(),
    });

    const bodyText = await resp.text();
    if (!resp.ok) {
      throw new CleveAuthError(
        "AUTH_FAILED",
        `Token exchange failed (${resp.status}): ${bodyText.slice(0, 240)}`,
      );
    }

    const tokenJson = parseJsonObject(bodyText, "token exchange response");
    const accessToken =
      typeof tokenJson.access_token === "string" ? tokenJson.access_token : "";
    if (!accessToken) {
      throw new CleveAuthError("AUTH_FAILED", "Token exchange response missing access_token.");
    }

    const expiresIn =
      typeof tokenJson.expires_in === "number" ? tokenJson.expires_in : undefined;
    const stored: StoredOAuthState = {
      version: 1,
      mcpUrl: this.mcpUrl,
      resource: pending.resource,
      issuer: pending.asMeta.issuer,
      tokenEndpoint: pending.asMeta.token_endpoint,
      authorizationEndpoint: pending.asMeta.authorization_endpoint,
      ...(pending.asMeta.registration_endpoint
        ? { registrationEndpoint: pending.asMeta.registration_endpoint }
        : {}),
      clientId: pending.clientId,
      ...(pending.clientSecret ? { clientSecret: pending.clientSecret } : {}),
      redirectUri: pending.callbackUrl,
      accessToken,
      ...(typeof tokenJson.refresh_token === "string" && tokenJson.refresh_token.length > 0
        ? { refreshToken: tokenJson.refresh_token }
        : {}),
      tokenType:
        typeof tokenJson.token_type === "string" ? tokenJson.token_type : "Bearer",
      ...(typeof tokenJson.scope === "string" ? { scope: tokenJson.scope } : {}),
      ...(expiresIn ? { expiresAt: Date.now() + expiresIn * 1000 } : {}),
      ...(extractAccountHintFromJwt(accessToken)
        ? { accountHint: extractAccountHintFromJwt(accessToken) }
        : {}),
      updatedAt: Date.now(),
    };

    await this.persistStored(stored);
  }

  private async persistStored(state: StoredOAuthState): Promise<void> {
    this.stored = state;
    await atomicWriteJson(this.oauthFilePath, state, 0o600);
    try {
      const st = await stat(this.oauthFilePath);
      this.storedFileKey = `${st.ino}:${st.size}:${st.mtimeMs}`;
    } catch {
      this.storedFileKey = null;
    }
  }

  private async cleanupPending(): Promise<void> {
    const p = this.pending;
    this.pending = null;
    if (!p) return;
    clearTimeout(p.timeout);
    this.closeServerSafely(p.server);
  }

  private closeServerSafely(server: HttpServer): void {
    try {
      server.close();
    } catch {
      // Already closed.
    }
  }
}

export function parseWwwAuthenticateResourceMetadata(header: string): string | null {
  const match = header.match(/resource_metadata\s*=\s*"([^"]+)"/i);
  return match ? match[1] : null;
}

export function buildAuthServerMetadataUrl(issuer: string): string {
  const url = new URL(issuer);
  const path = url.pathname.replace(/\/+$/, "");
  if (!path || path === "") {
    return `${url.origin}/.well-known/oauth-authorization-server`;
  }
  return `${url.origin}/.well-known/oauth-authorization-server${path}`;
}

export function generateCodeVerifier(): string {
  return base64UrlEncode(randomBytes(32));
}

export function generateCodeChallenge(verifier: string): string {
  return base64UrlEncode(createHash("sha256").update(verifier).digest());
}

function base64UrlEncode(buf: Buffer): string {
  return buf
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function parseJsonObject(text: string, label: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Fall through.
  }
  throw new CleveAuthError("AUTH_FAILED", `Invalid JSON in ${label}.`);
}

function extractAccountHintFromJwt(token: string): string | undefined {
  const parts = token.split(".");
  if (parts.length < 2) return undefined;
  try {
    const payloadJson = Buffer.from(
      parts[1].replace(/-/g, "+").replace(/_/g, "/"),
      "base64",
    ).toString("utf8");
    const payload = JSON.parse(payloadJson) as Record<string, unknown>;
    for (const key of ["email", "preferred_username", "name", "sub"]) {
      if (typeof payload[key] === "string" && (payload[key] as string).length > 0) {
        return payload[key] as string;
      }
    }
  } catch {
    // Non-JWT opaque token is fine.
  }
  return undefined;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function sendCallbackHtml(
  res: ServerResponse,
  statusCode: number,
  title: string,
  message: string,
  success: boolean,
): void {
  const accent = success ? "#3b7a4f" : "#bb4038";
  const badgeBg = success ? "#e2f0e5" : "#fae3e0";
  const icon = success
    ? `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="${accent}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>`
    : `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="${accent}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/></svg>`;

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(title)} — Cleve for Antigravity</title>
  <style>
    :root { color-scheme: light dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      padding: 24px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background: #f6f5f3;
      color: #0b0a09;
    }
    @media (prefers-color-scheme: dark) {
      body { background: #131110; color: #fbfaf9; }
      .card { background: #191715; border-color: #282624; }
      p { color: #a3a09d; }
    }
    .card {
      width: 100%;
      max-width: 420px;
      padding: 32px 28px;
      border-radius: 16px;
      background: #fcfcfc;
      border: 1px solid #e7e5e2;
      box-shadow: 0 12px 36px rgba(11, 10, 9, 0.06);
      text-align: center;
    }
    .brand {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      margin-bottom: 18px;
      font-size: 13px;
      font-weight: 600;
      letter-spacing: -0.01em;
      color: #55524f;
    }
    .dot {
      width: 12px;
      height: 12px;
      border-radius: 4px;
      background: #fbc627;
      border: 1px solid rgba(11, 10, 9, 0.14);
    }
    .icon {
      width: 48px;
      height: 48px;
      margin: 0 auto 16px;
      border-radius: 12px;
      display: grid;
      place-items: center;
      background: ${badgeBg};
    }
    h1 {
      margin: 0 0 8px;
      font-size: 20px;
      font-weight: 600;
      letter-spacing: -0.015em;
    }
    p {
      margin: 0;
      font-size: 14px;
      line-height: 1.55;
      color: #55524f;
    }
  </style>
</head>
<body>
  <main class="card">
    <div class="brand"><span class="dot"></span>Cleve for Antigravity</div>
    <div class="icon">${icon}</div>
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(message)}</p>
  </main>
</body>
</html>`;

  res.writeHead(statusCode, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(html);
}
