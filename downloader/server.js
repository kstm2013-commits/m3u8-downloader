#!/usr/bin/env node

const http = require("node:http");
const fs = require("node:fs/promises");
const path = require("node:path");
const { URL } = require("node:url");
const { SettingsStore } = require("./lib/settings-store");
const { TaskManager } = require("./lib/task-manager");
const { WebSocketHub } = require("./lib/ws-hub");

const PORT = Number.parseInt(process.env.DOWNLOADER_PORT || "38491", 10);
const ROOT_DIR = path.resolve(__dirname, "..");
const DATA_DIR = path.join(ROOT_DIR, "downloader-data");
const PUBLIC_DIR = path.join(__dirname, "public");

const settingsStore = new SettingsStore({ dataDir: DATA_DIR });
const wsHub = new WebSocketHub();

const taskManager = new TaskManager({
  dataDir: DATA_DIR,
  settingsStore,
  getOutputDir: () => {
    const configured = settingsStore.get().downloadDir;
    return configured ? path.resolve(ROOT_DIR, configured) : path.join(ROOT_DIR, "downloads");
  }
});

function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type"
  });
  response.end(JSON.stringify(payload));
}

function sendText(response, statusCode, payload, contentType = "text/plain; charset=utf-8", extraHeaders = {}) {
  response.writeHead(statusCode, {
    "Content-Type": contentType,
    "Access-Control-Allow-Origin": "*",
    ...extraHeaders
  });
  response.end(payload);
}

async function readJsonBody(request) {
  const chunks = [];
  for await (const chunk of request) {
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

async function serveStatic(requestUrl, response) {
  const pathname = requestUrl.pathname === "/" ? "/index.html" : requestUrl.pathname;
  const filePath = path.join(PUBLIC_DIR, pathname.replace(/^\//, ""));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    sendText(response, 403, "Forbidden");
    return true;
  }

  try {
    const content = await fs.readFile(filePath);
    const extension = path.extname(filePath);
    const types = {
      ".html": "text/html; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".js": "application/javascript; charset=utf-8"
    };
    sendText(response, 200, content, types[extension] || "application/octet-stream", {
      "Cache-Control": "no-store, no-cache, must-revalidate",
      Pragma: "no-cache",
      Expires: "0"
    });
    return true;
  } catch {
    return false;
  }
}

async function handleApi(request, response, requestUrl) {
  if (request.method === "OPTIONS") {
    response.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Allow-Methods": "GET,POST,PUT,DELETE,OPTIONS"
    });
    response.end();
    return true;
  }

  if (request.method === "GET" && requestUrl.pathname === "/api/status") {
    sendJson(response, 200, taskManager.getStatus());
    return true;
  }

  if (request.method === "GET" && requestUrl.pathname === "/api/settings") {
    sendJson(response, 200, settingsStore.get());
    return true;
  }

  if (request.method === "PUT" && requestUrl.pathname === "/api/settings") {
    const body = await readJsonBody(request);
    const settings = await settingsStore.update(body);
    await taskManager.refreshOutputDirectories();
    wsHub.broadcast("settings-updated", settings);
    wsHub.broadcast("status-updated", taskManager.getStatus());
    sendJson(response, 200, { settings });
    return true;
  }

  if (request.method === "GET" && requestUrl.pathname === "/api/tasks") {
    sendJson(response, 200, { tasks: taskManager.listTasks() });
    return true;
  }

  if (request.method === "POST" && requestUrl.pathname === "/api/tasks/bulk/retry-failed") {
    const count = await taskManager.resumeTasksByStatus(["failed", "cancelled"]);
    sendJson(response, 200, { ok: true, count });
    return true;
  }

  if (request.method === "DELETE" && requestUrl.pathname === "/api/tasks/bulk/completed") {
    const count = await taskManager.deleteTasksByStatus(["completed"]);
    sendJson(response, 200, { ok: true, count });
    return true;
  }

  if (request.method === "POST" && requestUrl.pathname === "/api/tasks") {
    const body = await readJsonBody(request);
    const result = await taskManager.createTask(body);
    sendJson(response, 200, result);
    return true;
  }

  if (request.method === "POST" && requestUrl.pathname === "/api/tasks/auto-import") {
    const body = await readJsonBody(request);
    const result = await taskManager.createTask({ ...body, importedBy: "extension", autoStart: true });
    sendJson(response, 200, result);
    return true;
  }

  const taskDetailMatch = requestUrl.pathname.match(/^\/api\/tasks\/([^/]+)$/);
  if (taskDetailMatch && request.method === "GET") {
    const task = taskManager.getTask(taskDetailMatch[1]);
    sendJson(response, task ? 200 : 404, task ? { task } : { error: "Task not found" });
    return true;
  }

  const taskLogMatch = requestUrl.pathname.match(/^\/api\/tasks\/([^/]+)\/logs$/);
  if (taskLogMatch && request.method === "GET") {
    const lines = await taskManager.getTaskLogs(taskLogMatch[1]);
    sendJson(response, lines ? 200 : 404, lines ? { lines } : { error: "Task not found" });
    return true;
  }

  const taskMatch = requestUrl.pathname.match(/^\/api\/tasks\/([^/]+)$/);
  if (taskMatch && request.method === "DELETE") {
    const ok = await taskManager.deleteTask(taskMatch[1]);
    sendJson(response, ok ? 200 : 404, { ok });
    return true;
  }

  const actionMatch = requestUrl.pathname.match(/^\/api\/tasks\/([^/]+)\/(pause|resume|open)$/);
  if (actionMatch && request.method === "POST") {
    const [, taskId, action] = actionMatch;
    let result = null;
    if (action === "pause") result = await taskManager.pauseTask(taskId);
    if (action === "resume") result = await taskManager.resumeTask(taskId);
    if (action === "open") {
      const ok = await taskManager.openTaskOutput(taskId);
      sendJson(response, ok ? 200 : 404, { ok });
      return true;
    }
    sendJson(response, result ? 200 : 404, { task: result });
    return true;
  }

  return false;
}

async function start() {
  await settingsStore.init();
  await taskManager.init();

  const server = http.createServer(async (request, response) => {
    const requestUrl = new URL(request.url, `http://127.0.0.1:${PORT}`);
    try {
      const handledApi = await handleApi(request, response, requestUrl);
      if (handledApi) return;
      const handledStatic = await serveStatic(requestUrl, response);
      if (handledStatic) return;
      sendText(response, 404, "Not Found");
    } catch (error) {
      sendJson(response, 500, { error: error.message });
    }
  });

  server.on("upgrade", (request, socket) => {
    const requestUrl = new URL(request.url, `http://127.0.0.1:${PORT}`);
    if (requestUrl.pathname === "/ws") {
      wsHub.handleUpgrade(request, socket);
      return;
    }
    socket.destroy();
  });

  taskManager.on("task-updated", (task) => wsHub.broadcast("task-updated", task));
  taskManager.on("task-deleted", (payload) => wsHub.broadcast("task-deleted", payload));
  taskManager.on("status-updated", (status) => wsHub.broadcast("status-updated", status));

  server.listen(PORT, "127.0.0.1", () => {
    console.log(`Downloader UI available at http://127.0.0.1:${PORT}`);
  });
}

start().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});