import { createServer } from "node:http";
import { createRequire } from "node:module";
import { readFile, stat } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { WebSocketServer, WebSocket } from "ws";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { PiController } from "./pi-controller.js";

const __dirname = fileURLToPath(new URL(".", import.meta.url));

/** Load KEY=VALUE pairs from .env into process.env (existing env vars win). */
function loadDotEnv(): void {
  const candidates = new Set([
    resolve(process.cwd(), ".env"),
    join(__dirname, "..", ".env"),
  ]);
  for (const file of candidates) {
    if (!existsSync(file)) continue;
    try {
      const content = readFileSync(file, "utf8");
      for (const rawLine of content.split(/\r?\n/)) {
        let line = rawLine.trim();
        if (!line || line.startsWith("#")) continue;
        if (line.startsWith("export ")) line = line.slice(7).trim();
        const eq = line.indexOf("=");
        if (eq <= 0) continue;
        const key = line.slice(0, eq).trim();
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
        let value = line.slice(eq + 1).trim();
        if (
          (value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'"))
        ) {
          value = value.slice(1, -1);
        }
        if (process.env[key] === undefined) process.env[key] = value;
      }
    } catch (err) {
      console.warn(
        `读取 .env 失败（${file}）：`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }
}

loadDotEnv();

const PORT = Number(process.env.PORT ?? 3001);
const HOST = process.env.HOST ?? "127.0.0.1";
// The directory the agent works in. Defaults to where the server is launched from.
const CWD = resolve(process.env.PI_CWD ?? process.cwd());
// Long-term memory files live here (view/edit/delete from the UI).
const MEMORY_DIR = resolve(process.env.PI_MEMORY_DIR ?? join(getAgentDir(), "memory"));
// Gem Notebooks (custom instructions, pinned sources, and study scratchpads).
const NOTEBOOKS_DIR = resolve(
  process.env.PI_NOTEBOOKS_DIR ?? join(getAgentDir(), "notebooks"),
);
// Password-protected private-session registry.
const PRIVACY_FILE = resolve(
  process.env.PI_PRIVACY_FILE ?? join(getAgentDir(), "privacy.json"),
);
const DIST = join(__dirname, "..", "dist");

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".webp": "image/webp",
  ".map": "application/json",
};

const controller = new PiController(CWD, MEMORY_DIR, PRIVACY_FILE, NOTEBOOKS_DIR);

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");

  if (url.pathname === "/api/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, cwd: CWD, ready: controller.ready }));
    return;
  }

  if (url.pathname === "/api/cwd") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ cwd: CWD }));
    return;
  }

  if (url.pathname === "/api/deepseek/balance") {
    try {
      const data = await controller.fetchDeepSeekBalance();
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, data }));
    } catch (err) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
    return;
  }

  await serveStatic(res, url.pathname);
});

async function serveStatic(res: import("node:http").ServerResponse, pathname: string): Promise<void> {
  if (!existsSync(DIST)) {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(
      "<p>前端尚未构建。</p>" +
        "<p>请运行 <code>npm run dev</code> 使用 Vite 开发服务器，或运行 <code>npm run build && npm start</code> 进入生产模式。</p>",
    );
    return;
  }

  let clean = normalize(pathname).replace(/^([/\\])+/, "");
  if (clean === "" || clean === "/") clean = "index.html";

  const filePath = join(DIST, clean);
  const ext = extname(filePath);
  try {
    const info = await stat(filePath);
    if (info.isFile()) {
      const data = await readFile(filePath);
      const isHtml = ext === ".html";
      const isHashedAsset = clean.startsWith("assets/") || clean.startsWith("assets\\");
      res.writeHead(200, {
        "content-type": MIME[ext] ?? "application/octet-stream",
        "cache-control": isHtml
          ? "no-cache, no-store, must-revalidate"
          : isHashedAsset
            ? "public, max-age=31536000, immutable"
            : "no-cache",
      });
      res.end(data);
      return;
    }
  } catch {
    /* fall through */
  }

  // Never serve index.html for missing static assets (.css, .js, fonts, images).
  if (ext && ext !== ".html") {
    res.writeHead(404, {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
    });
    res.end("Not Found");
    return;
  }

  // SPA fallback
  try {
    const index = await readFile(join(DIST, "index.html"));
    res.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-cache, no-store, must-revalidate",
    });
    res.end(index);
  } catch {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("未找到");
  }
}

const wss = new WebSocketServer({ server, path: "/ws" });

wss.on("connection", (ws: WebSocket) => {
  controller.addClient(ws);
  ws.on("message", (data) => {
    void controller.handleMessage(ws, data.toString());
  });
  ws.on("close", () => controller.removeClient(ws));
  ws.on("error", () => controller.removeClient(ws));
});

// Start listening immediately so the web UI can connect while Pi initializes.
server.listen(PORT, HOST, () => {
  console.log("");
  console.log("  Pi Web UI");
  console.log("  ─────────────────────────────────────────────");
  console.log(`  Working directory : ${CWD}`);
  console.log(`  Memory directory  : ${MEMORY_DIR}`);
  console.log(`  Privacy registry  : ${PRIVACY_FILE}`);
  console.log(
    `  Gemini (google)   : ${
      process.env.GEMINI_API_KEY?.trim()
        ? "已配置 GEMINI_API_KEY"
        : "未配置 GEMINI_API_KEY（可在项目根目录 .env 中设置）"
    }`,
  );
  console.log(`  Web UI            : http://${HOST}:${PORT}`);
  console.log("");
  console.log("  Session memory is stored by Pi under ~/.pi/agent/sessions/");
  console.log("");
});

/**
 * Preload Pi's lazy provider SDK modules in the background so the very first
 * user message in a fresh process does not pay cold module-loading latency.
 */
async function warmupProviderSdks(): Promise<void> {
  try {
    const req = createRequire(import.meta.url);
    const piAiPkg = req.resolve("@earendil-works/pi-ai/package.json");
    const apiDir = join(dirname(piAiPkg), "dist", "api");
    const targets = [
      join(apiDir, "openai-completions.js"),
      join(apiDir, "google-generative-ai.js"),
    ];
    for (const file of targets) {
      if (!existsSync(file)) continue;
      await import(pathToFileURL(file).href).catch(() => {});
    }
  } catch {
    /* best-effort warmup */
  }
}

// Initialize the agent in the background. Once ready, the controller broadcasts
// the snapshot/session list to any already-connected clients, then warms up
// lazy provider SDKs so the first prompt starts immediately.
controller
  .init()
  .then(() => {
    console.log("✔ Pi 会话已就绪（模型与历史已加载）");
    void warmupProviderSdks();
  })
  .catch((err) => {
    console.error("✖ 初始化 Pi 会话失败:", err);
    console.error("  请先运行 `pi` 并执行 /login 配置模型，然后重启本服务。");
  });
