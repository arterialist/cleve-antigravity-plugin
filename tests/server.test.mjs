import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  extractCleveResult,
  extractCommentAnchorsFromViewNote,
  normalizeComments,
  normalizeDatabase,
  normalizeFolders,
  normalizeNoteDetail,
  normalizeNoteList,
  normalizeOrgs,
  normalizePropertyInputs,
} from "../src/server/normalize.ts";
import {
  CleveAuthManager,
  buildAuthServerMetadataUrl,
  generateCodeChallenge,
  generateCodeVerifier,
  parseWwwAuthenticateResourceMetadata,
} from "../src/server/auth.ts";
import { UiStateStore } from "../src/server/ui-state.ts";
import { ALL_TOOLS, APP_ONLY_TOOLS, MODEL_VISIBLE_TOOLS } from "../src/server/tools.ts";
import { createCleveMcpServer } from "../src/server/server.ts";
import { APP_MIME_TYPE, APP_RESOURCE_URI } from "../src/shared/protocol.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, "..");
const SERVER_BUNDLE = join(PROJECT_ROOT, "dist", "server.mjs");

// ---------------------------------------------------------------------------
// 1. Resilient Cleve Result Extractor & Normalizers
// ---------------------------------------------------------------------------

test("extractCleveResult handles structuredContent.data, raw structuredContent, JSON text, and plain text", () => {
  const fromScData = extractCleveResult({
    content: [{ type: "text", text: "summary" }],
    structuredContent: { text: "summary", data: [{ _id: "n1" }] },
  });
  assert.deepEqual(fromScData.data, [{ _id: "n1" }]);
  assert.equal(fromScData.text, "summary");
  assert.equal(fromScData.isError, false);

  const fromRawSc = extractCleveResult({
    content: [],
    structuredContent: { organizations: [{ orgId: "o1", name: "Personal" }], selectedOrgId: "o1" },
  });
  assert.equal(fromRawSc.data.selectedOrgId, "o1");

  const fromJsonText = extractCleveResult({
    content: [{ type: "text", text: JSON.stringify({ data: { _id: "n2", title: "Hello" }, text: "ok" }) }],
  });
  assert.deepEqual(fromJsonText.data, { _id: "n2", title: "Hello" });
  assert.equal(fromJsonText.text, "ok");

  const fromPlainText = extractCleveResult({
    content: [{ type: "text", text: "Here's the note content as Markdown:\n     1\t# Hello" }],
  });
  assert.deepEqual(fromPlainText.data, {
    text: "Here's the note content as Markdown:\n     1\t# Hello",
  });
});

test("normalizeOrgs, normalizeFolders, normalizeNoteList, normalizeNoteDetail normalize live Cleve shapes", () => {
  const orgs = normalizeOrgs({
    organizations: [
      { orgId: "org_1", name: "Personal", role: "owner", selected: true },
      { orgId: "org_2", name: "Research Team", role: "member", selected: false },
    ],
    selectedOrgId: "org_1",
  });
  assert.equal(orgs.selectedOrgId, "org_1");
  assert.equal(orgs.organizations.length, 2);

  const folders = normalizeFolders([
    { _id: "f1", name: "Projects", isDatabase: true, orgId: "org_1", url: "https://app.cleve.ai/folders/f1" },
    { _id: "f2", name: "Archive", parentId: "f1", orgId: "org_1" },
  ]);
  assert.equal(folders[0].isDatabase, true);
  assert.equal(folders[1].parentId, "f1");
  assert.equal(folders[1].url, "https://app.cleve.ai/folders/f2");

  const notes = normalizeNoteList({
    results: [
      { _id: "n1", title: "Q1 Plan", content: "# Q1 Plan\nDetails &amp; notes", isPinned: true },
    ],
  });
  assert.equal(notes.length, 1);
  assert.equal(notes[0].title, "Q1 Plan");
  assert.equal(notes[0].isPinned, true);

  const detail = normalizeNoteDetail({
    _id: "n1",
    title: "Q1 Plan",
    content: "# Q1 Plan\nBody",
    properties: { Status: "Ready", Priority: 1, Tags: ["launch", "q1"], Done: false },
    database: { folderId: "f1", name: "Projects" },
    workspace: { orgId: "org_1", name: "Personal", member: true },
  });
  assert.ok(detail);
  assert.equal(detail.database?.folderId, "f1");
  assert.deepEqual(detail.properties?.Tags, ["launch", "q1"]);
});

test("normalizeDatabase handles docs/rows/notes/items keys dynamically", () => {
  for (const key of ["docs", "rows", "notes", "items"]) {
    const db = normalizeDatabase(
      {
        canEdit: true,
        folderId: "db_1",
        name: "Roadmap",
        properties: [
          { name: "Status", type: "status", options: ["Idea", "Ready"] },
          { name: "Deadline", type: "date" },
        ],
        views: [{ name: "Board", type: "board", groupBy: "Status" }],
        [key]: [
          { noteId: "n1", title: "Ship plugin", values: { Status: "Ready", Deadline: "2026-12-31" } },
        ],
      },
      "db_1",
    );
    assert.equal(db.rows.length, 1, `expected 1 row for key=${key}`);
    assert.equal(db.rows[0].noteId, "n1");
    assert.equal(db.properties[0].options?.[1]?.name, "Ready");
  }
});

test("normalizeComments and extractCommentAnchorsFromViewNote parse comment threads and spans", () => {
  const comments = normalizeComments({
    count: 1,
    truncated: false,
    threads: [
      {
        threadId: "th_1",
        quote: "key finding",
        status: "open",
        replies: [{ id: "r1", body: "Double check this figure", authorName: "Alex" }],
      },
    ],
  });
  assert.equal(comments.count, 1);
  assert.equal(comments.threads[0].threadId, "th_1");
  assert.equal(comments.threads[0].replies[0].body, "Double check this figure");

  const viewNoteText = [
    "Here's the note content as Markdown:",
    '     1\t# Report',
    '     2\tThis is a <span data-comment-thread="th_1">key finding</span> in the doc.',
    '     3\tAnother <span data-comment-thread="th_2">multi',
    '     4\tline quote</span> here.',
    "",
    "## Open comments",
    '- th_1: "key finding"',
  ].join("\n");

  const anchors = extractCommentAnchorsFromViewNote(viewNoteText);
  assert.equal(anchors.length, 2);
  assert.deepEqual(anchors[0], { threadId: "th_1", quote: "key finding" });
  assert.deepEqual(anchors[1], { threadId: "th_2", quote: "multi\nline quote" });
});

test("normalizePropertyInputs accepts both array and object map formats", () => {
  assert.deepEqual(normalizePropertyInputs([{ name: "Status", value: "Ready" }]), [
    { name: "Status", value: "Ready" },
  ]);
  assert.deepEqual(normalizePropertyInputs({ Status: "Ready", Done: true }), [
    { name: "Status", value: "Ready" },
    { name: "Done", value: true },
  ]);
});

// ---------------------------------------------------------------------------
// 2. Tool Metadata & Antigravity Compliance Checks
// ---------------------------------------------------------------------------

test("all registered tools satisfy Antigravity 64-char limit, visibility, and entrypoint rules", () => {
  assert.equal(MODEL_VISIBLE_TOOLS.length, 4);
  assert.equal(APP_ONLY_TOOLS.length, 24);
  assert.equal(ALL_TOOLS.length, 28);

  const seen = new Set();
  for (const tool of ALL_TOOLS) {
    assert.ok(!seen.has(tool.name), `duplicate tool ${tool.name}`);
    seen.add(tool.name);

    const namespaced = `mcp_cleve_ui_${tool.name}`;
    assert.ok(
      namespaced.length <= 64,
      `namespaced tool name too long (${namespaced.length}): ${namespaced}`,
    );
    assert.match(namespaced, /^[a-zA-Z0-9_-]{1,64}$/);
  }

  for (const tool of MODEL_VISIBLE_TOOLS) {
    assert.equal(tool._meta.ui.resourceUri, APP_RESOURCE_URI);
  }

  const openWorkspace = MODEL_VISIBLE_TOOLS.find((t) => t.name === "open_workspace");
  assert.ok(openWorkspace);
  assert.equal(openWorkspace.inputSchema.required, undefined, "open_workspace must accept {}");
  const entrypoints = openWorkspace._meta["com.google.antigravity/ui"].entrypoints;
  assert.equal(entrypoints.length, 2);
  assert.equal(entrypoints[0].type, "aux_pane");
  assert.equal(entrypoints[0].tabKey, "resourceUri");
  assert.equal(entrypoints[0].hideFloatingComposer, true);
  assert.equal(entrypoints[1].type, "global");

  const previewNote = MODEL_VISIBLE_TOOLS.find((t) => t.name === "preview_note");
  assert.equal(previewNote._meta["com.google.antigravity/ui"], undefined, "preview_note must be inline-only");

  for (const tool of APP_ONLY_TOOLS) {
    assert.deepEqual(tool._meta.ui.visibility, ["app"]);
  }
});

// ---------------------------------------------------------------------------
// 3. OAuth PKCE, DCR, Loopback Callback, Persistence (0600), and Refresh Mutex
// ---------------------------------------------------------------------------

test("OAuth helpers parse WWW-Authenticate and compute S256 PKCE challenge", () => {
  const prm = parseWwwAuthenticateResourceMetadata(
    'Bearer error="invalid_token", resource_metadata="https://app.cleve.ai/.well-known/oauth-protected-resource/mcp"',
  );
  assert.equal(prm, "https://app.cleve.ai/.well-known/oauth-protected-resource/mcp");
  assert.equal(
    buildAuthServerMetadataUrl("https://clerk.cleve.ai"),
    "https://clerk.cleve.ai/.well-known/oauth-authorization-server",
  );
  const verifier = generateCodeVerifier();
  const challenge = generateCodeChallenge(verifier);
  assert.ok(verifier.length >= 43);
  assert.ok(challenge.length >= 43);
  assert.notEqual(verifier, challenge);
});

test("CleveAuthManager completes full DCR + PKCE + loopback callback + token refresh deduplication", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "cleve-auth-test-"));
  let refreshCount = 0;

  // Mock OAuth AS + Protected Resource Metadata HTTP server
  const mockServer = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "POST" && url.pathname === "/mcp") {
      res.writeHead(401, {
        "WWW-Authenticate": `Bearer error="invalid_token", resource_metadata="${baseUrl}/.well-known/oauth-protected-resource/mcp"`,
      });
      res.end("Unauthorized");
      return;
    }
    if (url.pathname === "/.well-known/oauth-protected-resource/mcp") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          resource: `${baseUrl}/mcp`,
          authorization_servers: [baseUrl],
          scopes_supported: ["profile", "email"],
        }),
      );
      return;
    }
    if (url.pathname === "/.well-known/oauth-authorization-server") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          issuer: baseUrl,
          authorization_endpoint: `${baseUrl}/oauth/authorize`,
          token_endpoint: `${baseUrl}/oauth/token`,
          registration_endpoint: `${baseUrl}/oauth/register`,
          code_challenge_methods_supported: ["S256"],
        }),
      );
      return;
    }
    if (req.method === "POST" && url.pathname === "/oauth/register") {
      const body = await readBody(req);
      const parsed = JSON.parse(body);
      assert.equal(parsed.token_endpoint_auth_method, "none");
      assert.equal(parsed.client_name, "Cleve for Antigravity");
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ client_id: "dyn_client_123" }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/oauth/token") {
      const body = await readBody(req);
      const params = new URLSearchParams(body);
      if (params.get("grant_type") === "authorization_code") {
        assert.equal(params.get("client_id"), "dyn_client_123");
        assert.ok(params.get("code_verifier"));
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            access_token: "initial_access_token",
            refresh_token: "refresh_tok_1",
            token_type: "Bearer",
            expires_in: 1, // near-immediate expiry to test refresh
          }),
        );
        return;
      }
      if (params.get("grant_type") === "refresh_token") {
        refreshCount++;
        await new Promise((r) => setTimeout(r, 40));
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            access_token: `refreshed_access_token_${refreshCount}`,
            refresh_token: "refresh_tok_2",
            token_type: "Bearer",
            expires_in: 3600,
          }),
        );
        return;
      }
    }
    res.writeHead(404);
    res.end("not found");
  });

  await new Promise((r) => mockServer.listen(0, "127.0.0.1", r));
  const { port } = mockServer.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const auth = new CleveAuthManager({
    dataDir,
    mcpUrl: `${baseUrl}/mcp`,
  });

  try {
    const initialStatus = await auth.getStatus();
    assert.equal(initialStatus.authenticated, false);

    const started = await auth.startAuthFlow();
    const authUrl = new URL(started.authUrl);
    assert.equal(authUrl.searchParams.get("client_id"), "dyn_client_123");
    assert.equal(authUrl.searchParams.get("code_challenge_method"), "S256");
    assert.equal(authUrl.searchParams.get("state"), started.state);

    const pendingPoll = await auth.pollAuth(started.state);
    assert.equal(pendingPoll.status, "pending");

    // Simulate Clerk redirecting user's browser back to loopback callback
    const cbResp = await fetch(
      `${started.callbackUrl}?code=auth_code_xyz&state=${encodeURIComponent(started.state)}`,
    );
    assert.equal(cbResp.status, 200);
    const cbHtml = await cbResp.text();
    assert.match(cbHtml, /Cleve is connected/i);

    const donePoll = await auth.pollAuth(started.state);
    assert.equal(donePoll.status, "authenticated");

    // Verify oauth.json exists with mode 0600
    const oauthPath = join(dataDir, "oauth.json");
    const st = await stat(oauthPath);
    assert.equal(st.mode & 0o777, 0o600);

    // Concurrent calls should deduplicate token refresh to 1 network request
    const [t1, t2, t3] = await Promise.all([
      auth.getValidAccessToken(),
      auth.getValidAccessToken(),
      auth.getValidAccessToken(),
    ]);
    assert.equal(t1, "refreshed_access_token_1");
    assert.equal(t2, "refreshed_access_token_1");
    assert.equal(t3, "refreshed_access_token_1");
    assert.equal(refreshCount, 1);

    // Sign out deletes oauth.json
    await auth.signOut();
    assert.equal(await auth.isAuthenticated(), false);
    await assert.rejects(() => readFile(oauthPath, "utf8"));
  } finally {
    await auth.dispose();
    mockServer.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 4. UI State Store Persistence
// ---------------------------------------------------------------------------

test("UiStateStore persists and reloads preferences atomically", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "cleve-uistate-test-"));
  try {
    const store1 = new UiStateStore(dataDir);
    const saved = await store1.save({
      themeVariant: "paper",
      fullWidth: true,
      sidebarCollapsed: true,
      lastNoteId: "note_42",
      openTabs: [{ id: "note_42", kind: "note", title: "Spec" }],
    });
    assert.equal(saved.themeVariant, "paper");
    assert.equal(saved.sidebarCollapsed, true);
    assert.equal(saved.lastNoteId, "note_42");

    const store2 = new UiStateStore(dataDir);
    const loaded = await store2.load();
    assert.deepEqual(loaded, saved);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 5. End-to-End Stdio JSON-RPC Test Against Bundled dist/server.mjs
// ---------------------------------------------------------------------------

test("bundled dist/server.mjs speaks pure stdio JSON-RPC and serves MCP App resource + tools", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "cleve-stdio-test-"));
  const fakeHtmlPath = join(dataDir, "test-app.html");
  await writeFile(fakeHtmlPath, "<!doctype html><html><body><div id='root'>ok</div></body></html>", "utf8");

  const child = spawn(
    process.execPath,
    [SERVER_BUNDLE, "--data-dir", dataDir, "--app-html", fakeHtmlPath],
    {
      cwd: tmpdir(), // Run from isolated cwd with zero node_modules
      stdio: ["pipe", "pipe", "pipe"],
    },
  );

  let stderrBuf = "";
  child.stderr.on("data", (chunk) => {
    stderrBuf += chunk.toString("utf8");
  });

  const rpc = createStdioRpcClient(child);

  try {
    const init = await rpc.request("initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "test-harness", version: "1.0.0" },
    });
    assert.ok(init.capabilities.tools);
    assert.ok(init.capabilities.resources);
    assert.equal(init.serverInfo.name, "cleve-ui");

    rpc.notify("notifications/initialized", {});

    const resourcesRes = await rpc.request("resources/list", {});
    assert.equal(resourcesRes.resources.length, 1);
    assert.equal(resourcesRes.resources[0].uri, APP_RESOURCE_URI);
    assert.equal(resourcesRes.resources[0].mimeType, APP_MIME_TYPE);

    const readRes = await rpc.request("resources/read", { uri: APP_RESOURCE_URI });
    assert.equal(readRes.contents.length, 1);
    assert.equal(readRes.contents[0].mimeType, APP_MIME_TYPE);
    assert.match(readRes.contents[0].text, /<div id='root'>ok<\/div>/);
    assert.equal(readRes.contents[0]._meta.ui.prefersBorder, false);

    const toolsRes = await rpc.request("tools/list", {});
    assert.equal(toolsRes.tools.length, 28);

    const wsRes = await rpc.request("tools/call", {
      name: "open_workspace",
      arguments: {},
    });
    assert.equal(wsRes.structuredContent.kind, "workspace");
    assert.equal(wsRes.structuredContent.authenticated, false);
    assert.ok(Buffer.byteLength(JSON.stringify(wsRes), "utf8") < 1024 * 1024);

    const statusRes = await rpc.request("tools/call", {
      name: "app_auth_status",
      arguments: {},
    });
    assert.equal(statusRes.structuredContent.ok, true);
    assert.equal(statusRes.structuredContent.authenticated, false);

    const prefsRes = await rpc.request("tools/call", {
      name: "app_save_ui_prefs",
      arguments: { themeVariant: "calm", fullWidth: true },
    });
    assert.equal(prefsRes.structuredContent.ok, true);
    assert.equal(prefsRes.structuredContent.prefs.themeVariant, "calm");

    const unauthBootstrap = await rpc.request("tools/call", {
      name: "app_bootstrap",
      arguments: {},
    });
    assert.equal(unauthBootstrap.structuredContent.ok, false);
    assert.equal(unauthBootstrap.structuredContent.error.code, "NOT_AUTHENTICATED");

    assert.match(stderrBuf, /\[cleve-ui\] MCP App server ready/);
  } finally {
    child.kill("SIGTERM");
    await new Promise((r) => child.once("exit", r));
    await rm(dataDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 6. Server-Level Tool Handler Tests with Mock Upstream Cleve Client
// ---------------------------------------------------------------------------

test("createCleveMcpServer app_* handlers normalize composite bootstrap, read_note, and mutations", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "cleve-handlers-test-"));
  const fakeHtmlPath = join(dataDir, "app.html");
  await writeFile(fakeHtmlPath, "<html><body>cleve</body></html>", "utf8");

  const calls = [];
  const fakeAuth = {
    isAuthenticated: async () => true,
    getStatus: async () => ({ authenticated: true, accountHint: "tester@cleve.ai" }),
    startAuthFlow: async () => ({ authUrl: "https://clerk.cleve.ai/oauth/authorize", state: "s1", callbackUrl: "http://127.0.0.1:9999/oauth/callback" }),
    pollAuth: async () => ({ status: "authenticated", accountHint: "tester@cleve.ai" }),
    signOut: async () => {},
    dispose: async () => {},
  };

  const fakeCleve = {
    reset: async () => {},
    callCleve: async (name, args) => {
      calls.push({ name, args });
      switch (name) {
        case "cleve_list_orgs":
          return {
            text: "orgs",
            isError: false,
            data: { organizations: [{ orgId: "org_1", name: "Personal", selected: true }], selectedOrgId: "org_1" },
          };
        case "cleve_list_folders":
          return {
            text: "folders",
            isError: false,
            data: [{ _id: "db_1", name: "Tasks", isDatabase: true, orgId: "org_1" }],
          };
        case "cleve_list_recent_notes":
          return {
            text: "recent",
            isError: false,
            data: [{ _id: "n_1", title: "Spec", content: "# Spec\nHello", isPinned: true }],
          };
        case "cleve_read_note":
          return {
            text: "note",
            isError: false,
            data: {
              _id: "n_1",
              title: "Spec",
              content: "# Spec\nKey quote here &amp; more",
              properties: { Status: "Ready" },
              database: { folderId: "db_1", name: "Tasks" },
            },
          };
        case "cleve_list_note_comments":
          return {
            text: "comments",
            isError: false,
            data: {
              count: 1,
              threads: [{ threadId: "t_1", quote: "Key quote here", status: "open", replies: [{ body: "Nice!" }] }],
              truncated: false,
            },
          };
        case "cleve_view_note":
          return {
            text: '     1\t# Spec\n     2\t<span data-comment-thread="t_1">Key quote here</span> &amp; more',
            isError: false,
            data: { text: '     1\t# Spec\n     2\t<span data-comment-thread="t_1">Key quote here</span> &amp; more' },
          };
        case "cleve_read_database":
          return {
            text: "db",
            isError: false,
            data: {
              canEdit: true,
              folderId: "db_1",
              name: "Tasks",
              properties: [{ name: "Status", type: "status", options: ["Idea", "Ready"] }],
              views: [{ name: "Table", type: "table" }],
              docs: [{ noteId: "n_1", title: "Spec", values: { Status: "Ready" } }],
            },
          };
        case "cleve_set_doc_properties":
          return { text: "updated", isError: false, data: { updated: 1 } };
        case "cleve_add_database_docs":
          return { text: "Added https://app.cleve.ai/notes/n_99", isError: false, data: { docs: [{ noteId: "n_99" }] } };
        default:
          return { text: "ok", isError: false, data: {} };
      }
    },
  };

  const { server, dispose } = createCleveMcpServer({
    dataDir,
    appHtmlPath: fakeHtmlPath,
    auth: fakeAuth,
    cleve: fakeCleve,
  });

  // Invoke registered handler via in-memory transport pair
  const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "unit-client", version: "1.0.0" }, { capabilities: {} });

  await server.connect(serverTransport);
  await client.connect(clientTransport);

  try {
    const boot = await client.callTool({ name: "app_bootstrap", arguments: {} });
    assert.equal(boot.structuredContent.ok, true);
    assert.equal(boot.structuredContent.organizations[0].orgId, "org_1");
    assert.equal(boot.structuredContent.folders[0].isDatabase, true);
    assert.equal(boot.structuredContent.recentNotes[0]._id, "n_1");

    const read = await client.callTool({ name: "app_read_note", arguments: { noteId: "n_1" } });
    assert.equal(read.structuredContent.ok, true);
    assert.equal(read.structuredContent.note.title, "Spec");
    assert.equal(read.structuredContent.comments.threads.length, 1);
    assert.equal(read.structuredContent.anchors[0].threadId, "t_1");
    assert.equal(read.structuredContent.databaseProperties[0].name, "Status");

    const setProps = await client.callTool({
      name: "app_set_doc_properties",
      arguments: { noteIds: ["n_1"], values: { Status: "Ready" } },
    });
    assert.equal(setProps.structuredContent.ok, true);
    const setPropsCall = calls.find((c) => c.name === "cleve_set_doc_properties");
    assert.deepEqual(setPropsCall.args.values, [{ name: "Status", value: "Ready" }]);

    const addDoc = await client.callTool({
      name: "app_add_database_doc",
      arguments: { folderId: "db_1", title: "New Item", values: { Status: "Idea" } },
    });
    assert.equal(addDoc.structuredContent.ok, true);
    assert.equal(addDoc.structuredContent.noteId, "n_99");

    const preview = await client.callTool({
      name: "preview_note",
      arguments: { noteId: "n_1" },
    });
    assert.equal(preview.structuredContent.kind, "inline_preview");
    assert.equal(preview.structuredContent.note.title, "Spec");
    assert.equal(preview.structuredContent.databaseProperties[0].name, "Status");
  } finally {
    await client.close();
    await server.close();
    await dispose();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("app_bootstrap auto-selects a workspace when multi-org account has no default org yet", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "cleve-multiorg-test-"));
  const fakeHtmlPath = join(dataDir, "app.html");
  await writeFile(fakeHtmlPath, "<html><body>ok</body></html>", "utf8");

  const calls = [];
  const fakeAuth = {
    async isAuthenticated() { return true; },
    async getStatus() { return { authenticated: true }; },
    async dispose() {},
  };
  const fakeCleve = {
    async reset() {},
    async callCleve(toolName, args) {
      calls.push({ toolName, args });
      if (toolName === "cleve_list_orgs") {
        return {
          text: "",
          isError: false,
          data: {
            organizations: [
              { orgId: "org_team", name: "Team Org", selected: false },
              { orgId: "org_personal", name: "Alex’s Space", selected: false },
            ],
            selectedOrgId: null,
          },
        };
      }
      if (toolName === "cleve_switch_org") {
        return { text: "Switched", isError: false, data: { ok: true } };
      }
      if (toolName === "cleve_list_folders") {
        if (!args.organization) {
          throw new Error("This account belongs to several workspaces and none is selected.");
        }
        return {
          text: "",
          isError: false,
          data: [{ _id: "f1", name: "Docs", orgId: args.organization }],
        };
      }
      if (toolName === "cleve_list_recent_notes") {
        if (!args.organization) {
          throw new Error("This account belongs to several workspaces and none is selected.");
        }
        return {
          text: "",
          isError: false,
          data: [{ _id: "n1", title: "Hello", content: "Hi", orgId: args.organization }],
        };
      }
      throw new Error(`Unexpected call: ${toolName}`);
    },
  };

  const { server, dispose } = createCleveMcpServer({
    dataDir,
    appHtmlPath: fakeHtmlPath,
    auth: fakeAuth,
    cleve: fakeCleve,
  });
  const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "1.0.0" }, { capabilities: {} });

  try {
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    const res = await client.callTool({ name: "app_bootstrap", arguments: {} });
    assert.equal(res.structuredContent.ok, true);
    assert.equal(res.structuredContent.selectedOrgId, "org_personal");
    assert.equal(res.structuredContent.folders.length, 1);
    assert.equal(res.structuredContent.recentNotes.length, 1);
    assert.ok(calls.some((c) => c.toolName === "cleve_switch_org" && c.args.organization === "org_personal"));
  } finally {
    await client.close();
    await server.close();
    await dispose();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("extractCleveLinksFromText extracts notes, folders, and titles from conversation transcripts", async () => {
  const { extractCleveLinksFromText } = await import("../src/sidecar/chat-links.ts");
  const sample = [
    '{"title":"Q4 Architecture RFC","url":"https://app.cleve.ai/notes/nt_example_rfc_0001"}',
    'See [Product Roadmap](https://app.cleve.ai/notes/nt_example_roadmap_02) and [Projects Tracker](sidecar://cleve/viewer/?databaseId=fd_example_tracker_03).',
    'Placeholder https://app.cleve.ai/notes/NOTE_ID should be ignored.',
  ].join("\n");
  const links = extractCleveLinksFromText(sample);
  assert.equal(links.length, 3);
  const byId = Object.fromEntries(links.map((l) => [l.id, l]));
  assert.equal(byId["nt_example_rfc_0001"].title, "Q4 Architecture RFC");
  assert.equal(byId["nt_example_roadmap_02"].title, "Product Roadmap");
  assert.equal(byId["fd_example_tracker_03"].kind, "folder");
  assert.equal(byId["fd_example_tracker_03"].title, "Projects Tracker");
});

test("app_read_note caches database schema and skips cleve_view_note when there are no comments", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "cleve-perf-test-"));
  const fakeHtmlPath = join(dataDir, "app.html");
  await writeFile(fakeHtmlPath, "<html><body>ok</body></html>", "utf8");

  const counts = {};
  const fakeAuth = {
    async isAuthenticated() { return true; },
    async getStatus() { return { authenticated: true }; },
    async dispose() {},
  };
  const fakeCleve = {
    async reset() {},
    async callCleve(toolName) {
      counts[toolName] = (counts[toolName] ?? 0) + 1;
      if (toolName === "cleve_read_note") {
        return {
          text: "",
          isError: false,
          data: {
            _id: "n_fast",
            title: "Fast Doc",
            content: "# Fast Doc\nBody",
            database: { folderId: "db_fast", name: "Tracker" },
          },
        };
      }
      if (toolName === "cleve_list_note_comments") {
        return { text: "", isError: false, data: { count: 0, threads: [], truncated: false } };
      }
      if (toolName === "cleve_read_database") {
        return {
          text: "",
          isError: false,
          data: {
            canEdit: true,
            folderId: "db_fast",
            name: "Tracker",
            properties: [{ name: "Status", type: "status", options: ["Open", "Done"] }],
            views: [{ name: "Table", type: "table" }],
            docs: [],
          },
        };
      }
      throw new Error(`Unexpected upstream call: ${toolName}`);
    },
  };

  const { callTool, dispose } = createCleveMcpServer({
    dataDir,
    appHtmlPath: fakeHtmlPath,
    auth: fakeAuth,
    cleve: fakeCleve,
  });

  try {
    const r1 = await callTool("app_read_note", { noteId: "n_fast", includeComments: true });
    assert.equal(r1.structuredContent.ok, true);
    assert.equal(r1.structuredContent.databaseProperties[0].name, "Status");
    assert.equal(counts.cleve_view_note ?? 0, 0);
    assert.equal(counts.cleve_read_database, 1);

    // Second read should reuse the cached DB schema (0 extra cleve_read_database calls)
    const r2 = await callTool("app_read_note", { noteId: "n_fast", includeComments: true });
    assert.equal(r2.structuredContent.ok, true);
    assert.equal(r2.structuredContent.databaseProperties[0].name, "Status");
    assert.equal(counts.cleve_read_database, 1);
    assert.equal(counts.cleve_view_note ?? 0, 0);
  } finally {
    await dispose();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("mergeThreeWay merges disjoint edits cleanly and detects overlapping conflicts", async () => {
  const { mergeThreeWay, computeCompactDiff, adjustSelectionForRemoteUpdate } = await import(
    "../src/shared/merge.ts"
  );

  const base = ["# Doc", "", "## Intro", "Line A", "", "## Notes", "Line B"].join("\n");
  const local = ["# Doc", "", "## Intro", "Line A (edited locally)", "", "## Notes", "Line B"].join("\n");
  const remote = ["# Doc", "", "## Intro", "Line A", "", "## Notes", "Line B (edited in Cleve)"].join("\n");

  const clean = mergeThreeWay(base, local, remote);
  assert.equal(clean.conflict, false);
  assert.equal(clean.hadRemoteChanges, true);
  assert.ok(clean.merged.includes("Line A (edited locally)"));
  assert.ok(clean.merged.includes("Line B (edited in Cleve)"));

  // Overlapping edits on the same line must report conflict: true (never silent overwrite)
  const conflictingRemote = [
    "# Doc",
    "",
    "## Intro",
    "Line A (edited by teammate)",
    "",
    "## Notes",
    "Line B",
  ].join("\n");
  const conflict = mergeThreeWay(base, local, conflictingRemote);
  assert.equal(conflict.conflict, true);

  const diff = computeCompactDiff(local, conflictingRemote);
  assert.ok(diff.some((d) => d.type === "removed" && d.text.includes("edited locally")));
  assert.ok(diff.some((d) => d.type === "added" && d.text.includes("edited by teammate")));

  // Cursor preservation when text is inserted earlier in the doc
  const shifted = adjustSelectionForRemoteUpdate("hello world", "PREFIX hello world", 6, 11);
  assert.deepEqual(shifted, { start: 13, end: 18 });
});

test("app_save_note performs 3-way merge on disjoint concurrent edits and blocks overlapping conflicts", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "cleve-collab-test-"));
  const fakeHtmlPath = join(dataDir, "app.html");
  await writeFile(fakeHtmlPath, "<html><body>ok</body></html>", "utf8");

  let remoteDoc = {
    _id: "n_collab",
    title: "Team Spec",
    content: "# Team Spec\n\nSection 1\n\nSection 2",
    updatedAt: 1000,
  };
  let lastSavedPayload = null;

  const fakeAuth = {
    async isAuthenticated() { return true; },
    async getStatus() { return { authenticated: true }; },
    async dispose() {},
  };
  const fakeCleve = {
    async reset() {},
    async callCleve(toolName, args) {
      if (toolName === "cleve_read_note") {
        return { text: "", isError: false, data: { ...remoteDoc } };
      }
      if (toolName === "cleve_edit_note") {
        lastSavedPayload = args;
        remoteDoc = {
          ...remoteDoc,
          title: args.title ?? remoteDoc.title,
          content: args.content ?? remoteDoc.content,
          updatedAt: remoteDoc.updatedAt + 500,
        };
        return { text: "Saved", isError: false, data: { ...remoteDoc } };
      }
      throw new Error(`Unexpected call: ${toolName}`);
    },
  };

  const { callTool, dispose } = createCleveMcpServer({
    dataDir,
    appHtmlPath: fakeHtmlPath,
    auth: fakeAuth,
    cleve: fakeCleve,
  });

  try {
    const baseContent = remoteDoc.content;
    // Teammate edits Section 2 in Cleve web app while user edits Section 1 in Antigravity
    remoteDoc = { ...remoteDoc, content: "# Team Spec\n\nSection 1\n\nSection 2 (from Cleve)", updatedAt: 2000 };

    const mergedRes = await callTool("app_save_note", {
      noteId: "n_collab",
      title: "Team Spec",
      content: "# Team Spec\n\nSection 1 (from Antigravity)\n\nSection 2",
      baseContent,
      baseTitle: "Team Spec",
      expectedUpdatedAt: 1000,
    });
    assert.equal(mergedRes.structuredContent.ok, true);
    assert.equal(mergedRes.structuredContent.merged, true);
    assert.ok(lastSavedPayload.content.includes("Section 1 (from Antigravity)"));
    assert.ok(lastSavedPayload.content.includes("Section 2 (from Cleve)"));

    // Now both sides edit Section 1 differently -> server MUST return CONFLICT and NOT call cleve_edit_note
    const base2 = remoteDoc.content;
    remoteDoc = {
      ...remoteDoc,
      content: "# Team Spec\n\nSection 1 (teammate rewrite)\n\nSection 2 (from Cleve)",
      updatedAt: 3000,
    };
    lastSavedPayload = null;

    const conflictRes = await callTool("app_save_note", {
      noteId: "n_collab",
      title: "Team Spec",
      content: "# Team Spec\n\nSection 1 (my conflicting rewrite)\n\nSection 2 (from Cleve)",
      baseContent: base2,
      baseTitle: "Team Spec",
      expectedUpdatedAt: 2500,
    });
    assert.equal(conflictRes.structuredContent.ok, false);
    assert.equal(conflictRes.structuredContent.error.code, "CONFLICT");
    assert.equal(conflictRes.structuredContent.conflict.remoteNote.content, remoteDoc.content);
    assert.equal(lastSavedPayload, null);

    // Explicit force: true overrides after user confirms
    const forceRes = await callTool("app_save_note", {
      noteId: "n_collab",
      title: "Team Spec",
      content: "# Team Spec\n\nSection 1 (my confirmed version)\n\nSection 2 (from Cleve)",
      baseContent: base2,
      force: true,
    });
    assert.equal(forceRes.structuredContent.ok, true);
    assert.ok(lastSavedPayload.content.includes("my confirmed version"));
  } finally {
    await dispose();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("CleveAuthManager coordinates rotating Clerk refresh tokens across two instances sharing oauth.json", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "cleve-xproc-oauth-test-"));
  let currentValidRefresh = "rt_1";
  let refreshCalls = 0;
  let lastRefreshResource = null;

  const mockClerk = createServer(async (req, res) => {
    if (req.url === "/oauth/token" && req.method === "POST") {
      const body = new URLSearchParams(await readBody(req));
      // Simulate real Clerk latency so concurrent processes race against the lockfile
      await new Promise((r) => setTimeout(r, 90));
      refreshCalls += 1;
      lastRefreshResource = body.get("resource");
      const providedRt = body.get("refresh_token");
      if (providedRt !== currentValidRefresh) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "invalid_grant", error_description: "Refresh token already rotated" }));
        return;
      }
      currentValidRefresh = `rt_${refreshCalls + 1}`;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          access_token: `at_${refreshCalls + 1}`,
          refresh_token: currentValidRefresh,
          token_type: "Bearer",
          expires_in: 86400,
        }),
      );
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });

  await new Promise((r) => mockClerk.listen(0, "127.0.0.1", r));
  const { port } = mockClerk.address();
  const tokenEndpoint = `http://127.0.0.1:${port}/oauth/token`;

  // Seed oauth.json with an expired access token and rt_1
  await writeFile(
    join(dataDir, "oauth.json"),
    JSON.stringify({
      version: 1,
      mcpUrl: "https://app.cleve.ai/mcp",
      resource: "https://app.cleve.ai",
      issuer: "https://clerk.cleve.ai",
      tokenEndpoint,
      authorizationEndpoint: "https://clerk.cleve.ai/oauth/authorize",
      clientId: "client_shared",
      redirectUri: "http://127.0.0.1:12345/oauth/callback",
      accessToken: "at_1",
      refreshToken: "rt_1",
      tokenType: "Bearer",
      expiresAt: Date.now() - 10_000,
      updatedAt: Date.now() - 86_410_000,
    }),
    { mode: 0o600 },
  );

  // Simulate server.mjs AND sidecar.mjs running as two independent instances sharing dataDir
  const serverAuth = new CleveAuthManager({ dataDir });
  const sidecarAuth = new CleveAuthManager({ dataDir });

  try {
    // Both instances warm their in-memory cache with the stale token first
    await Promise.all([serverAuth.loadStored(), sidecarAuth.loadStored()]);

    // Both trigger refresh at the exact same instant -> lockfile must serialize to 1 Clerk call
    const [tokServer, tokSidecar] = await Promise.all([
      serverAuth.getValidAccessToken(),
      sidecarAuth.getValidAccessToken(),
    ]);
    assert.equal(refreshCalls, 1);
    assert.equal(lastRefreshResource, "https://app.cleve.ai");
    assert.equal(tokServer, "at_2");
    assert.equal(tokSidecar, "at_2");

    // If a sibling process hits 401 with old token at_1 while disk already has at_2,
    // it must adopt at_2 from disk with ZERO extra Clerk refresh calls!
    const adopted = await sidecarAuth.getValidAccessToken(true, "at_1");
    assert.equal(adopted, "at_2");
    assert.equal(refreshCalls, 1);

    // Verify oauth.json is still intact with the newly rotated refresh token rt_2
    const diskState = JSON.parse(await readFile(join(dataDir, "oauth.json"), "utf8"));
    assert.equal(diskState.accessToken, "at_2");
    assert.equal(diskState.refreshToken, "rt_2");
  } finally {
    await serverAuth.dispose();
    await sidecarAuth.dispose();
    mockClerk.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

function createStdioRpcClient(child) {
  let nextId = 1;
  let buffer = "";
  const pending = new Map();

  child.stdout.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    let nlIdx;
    while ((nlIdx = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, nlIdx).trim();
      buffer = buffer.slice(nlIdx + 1);
      if (!line) continue;
      // Fail loudly if server emitted any non-JSON stdout pollution!
      let msg;
      try {
        msg = JSON.parse(line);
      } catch (err) {
        throw new Error(`Non-JSON stdout pollution detected: ${line}`);
      }
      if (msg.id !== undefined && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(`RPC error ${msg.error.code}: ${msg.error.message}`));
        else resolve(msg.result);
      }
    }
  });

  return {
    request(method, params) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`Timed out waiting for RPC response to ${method}`));
        }, 8000);
        pending.set(id, {
          resolve: (val) => {
            clearTimeout(timer);
            resolve(val);
          },
          reject: (err) => {
            clearTimeout(timer);
            reject(err);
          },
        });
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      });
    },
    notify(method, params) {
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
    },
  };
}
