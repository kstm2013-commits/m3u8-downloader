const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { spawn } = require("node:child_process");
const {
  fetchBuffer,
  resolveMediaPlaylist,
  decryptAes128,
  remuxToMp4,
  sequenceToIv,
  ensureDir,
  fileExists,
  sanitizeFileName,
  formatResolutionLabel
} = require("./hls");

function delay(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function serializeError(error) {
  return error?.message || String(error);
}

class TaskManager extends EventEmitter {
  constructor(options = {}) {
    super();
    this.dataDir = options.dataDir;
    this.settingsStore = options.settingsStore;
    this.getOutputDir = options.getOutputDir;
    this.tempDir = path.join(this.dataDir, "temp");
    this.tasks = new Map();
    this.activeTaskIds = new Set();
    this.persistPath = path.join(this.dataDir, "tasks.json");
    this.persistInFlight = false;
    this.persistRequested = false;
  }

  get settings() {
    return this.settingsStore.get();
  }

  get outputDir() {
    return this.getOutputDir();
  }

  get finalDir() {
    return path.join(this.outputDir, "final");
  }

  get logDir() {
    return path.join(this.outputDir, "logs");
  }

  async init() {
    await ensureDir(this.dataDir);
    await ensureDir(this.tempDir);
    await ensureDir(this.outputDir);
    await ensureDir(this.finalDir);
    await ensureDir(this.logDir);
    await this.loadState();
  }

  async refreshOutputDirectories() {
    await ensureDir(this.outputDir);
    await ensureDir(this.finalDir);
    await ensureDir(this.logDir);
  }

  async loadState() {
    try {
      const text = await fs.readFile(this.persistPath, "utf8");
      const items = JSON.parse(text);
      for (const item of items) {
        const restored = {
          ...item,
          headers: item.headers || {},
          history: item.history || [],
          status: ["downloading", "merging", "remuxing", "paused", "pausing", "queued"].includes(item.status)
            ? "failed"
            : item.status,
          error: ["downloading", "merging", "remuxing", "paused", "pausing", "queued"].includes(item.status)
            ? "App restarted before task finished"
            : item.error || "",
          cancelRequested: false,
          pauseRequested: false,
          downloadedBytes: item.downloadedBytes || 0,
          estimatedTotalBytes: item.estimatedTotalBytes || 0,
          downloadedSegments: item.downloadedSegments || 0,
          totalSegments: item.totalSegments || 0,
          retryCount: item.retryCount || 0,
          etaSeconds: item.etaSeconds || 0,
          variantUrl: item.variantUrl || "",
          playlistUrl: item.playlistUrl || item.sourceUrl,
          lastSegmentError: item.lastSegmentError || "",
          logFilePath: item.logFilePath || path.join(this.logDir, `${item.id}.log`),
          tempDir: item.tempDir || path.join(this.tempDir, item.id)
        };
        this.tasks.set(restored.id, restored);
      }
    } catch {
      // Ignore first-run state load failures.
    }
  }

  serializeTask(task, includeHeaders = false) {
    return {
      id: task.id,
      fileName: task.fileName,
      sourceUrl: task.sourceUrl,
      sourcePageUrl: task.sourcePageUrl,
      sourceTitle: task.sourceTitle,
      status: task.status,
      progress: task.progress,
      resolution: task.resolution,
      speedBytesPerSecond: task.speedBytesPerSecond,
      downloadedBytes: task.downloadedBytes,
      estimatedTotalBytes: task.estimatedTotalBytes,
      totalSegments: task.totalSegments,
      downloadedSegments: task.downloadedSegments,
      failedSegments: task.failedSegments,
      retryCount: task.retryCount,
      etaSeconds: task.etaSeconds,
      outputPath: task.outputPath,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
      error: task.error,
      history: task.history,
      playlistUrl: task.playlistUrl,
      variantUrl: task.variantUrl,
      lastSegmentError: task.lastSegmentError,
      logFilePath: task.logFilePath,
      headers: includeHeaders ? task.headers : undefined
    };
  }

  async persistState() {
    this.persistRequested = true;
    if (this.persistInFlight) {
      return;
    }

    this.persistInFlight = true;
    try {
      while (this.persistRequested) {
        this.persistRequested = false;
        const items = [...this.tasks.values()].map((task) => this.serializeTask(task, true));
        await fs.writeFile(this.persistPath, JSON.stringify(items, null, 2));
      }
    } finally {
      this.persistInFlight = false;
    }
  }

  listTasks() {
    return [...this.tasks.values()]
      .sort((left, right) => new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime())
      .map((task) => this.serializeTask(task));
  }

  getTask(taskId) {
    const task = this.tasks.get(taskId);
    return task ? this.serializeTask(task, true) : null;
  }

  async getTaskLogs(taskId, lineLimit = 120) {
    const task = this.tasks.get(taskId);
    if (!task) {
      return null;
    }

    try {
      const content = await fs.readFile(task.logFilePath, "utf8");
      const lines = content.trimEnd().split(/\r?\n/);
      return lines.slice(-lineLimit);
    } catch {
      return [];
    }
  }

  findExistingTaskByUrl(sourceUrl) {
    return [...this.tasks.values()].find(
      (task) => task.sourceUrl === sourceUrl && ["queued", "starting", "downloading", "pausing", "paused", "merging", "remuxing", "completed"].includes(task.status)
    );
  }

  async createTask(payload) {
    const settings = this.settings;
    if (payload.importedBy === "extension" && !settings.autoImportEnabled) {
      return { task: null, imported: false, duplicate: false, ignored: true };
    }

    const existingTask = this.findExistingTaskByUrl(payload.url);
    if (existingTask) {
      return { task: this.serializeTask(existingTask), imported: false, duplicate: true };
    }

    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    await this.refreshOutputDirectories();
    const fileName = sanitizeFileName(payload.fileName || payload.sourceTitle || path.basename(payload.url).replace(/\.m3u8.*$/i, "") || `task-${id.slice(0, 8)}`);
    const task = {
      id,
      fileName,
      sourceUrl: payload.url,
      sourcePageUrl: payload.sourcePageUrl || "",
      sourceTitle: payload.sourceTitle || "",
      headers: payload.headers || {},
      status: payload.autoStart === false || settings.autoStartDownloads === false ? "paused" : "queued",
      progress: 0,
      resolution: "pending",
      speedBytesPerSecond: 0,
      downloadedBytes: 0,
      estimatedTotalBytes: 0,
      totalSegments: 0,
      downloadedSegments: 0,
      failedSegments: 0,
      retryCount: 0,
      etaSeconds: 0,
      variantUrl: "",
      playlistUrl: payload.url,
      outputPath: "",
      tempDir: path.join(this.tempDir, id),
      logFilePath: path.join(this.logDir, `${id}.log`),
      createdAt,
      updatedAt: createdAt,
      error: "",
      history: [],
      cancelRequested: false,
      pauseRequested: false,
      maxSegments: payload.maxSegments || 0,
      lastSegmentError: ""
    };
    this.tasks.set(id, task);
    await ensureDir(task.tempDir);
    await this.appendHistory(task, payload.importedBy === "extension" ? "Captured by extension and queued" : "Task created");
    this.schedule();
    return { task: this.serializeTask(task), imported: true, duplicate: false };
  }

  async updateTask(task, patch, options = {}) {
    const persist = options.persist !== false;
    const forceEmit = options.forceEmit === true;
    Object.assign(task, patch, { updatedAt: new Date().toISOString() });
    if (persist) {
      await this.persistState();
    }
    this.emitTaskUpdate(task, { force: forceEmit });
  }

  emitTaskUpdate(task, options = {}) {
    const force = options.force === true;
    const now = Date.now();
    const lastEmitAt = task.lastEmitAt || 0;
    if (!force && now - lastEmitAt < 250) {
      return;
    }

    task.lastEmitAt = now;
    this.emit("task-updated", this.serializeTask(task));
    this.emit("status-updated", this.getStatus());
  }

  async appendHistory(task, message, options = {}) {
    const record = { at: new Date().toISOString(), message };
    task.history.unshift(record);
    task.history = task.history.slice(0, 100);
    await ensureDir(path.dirname(task.logFilePath));
    await fs.appendFile(task.logFilePath, `[${record.at}] ${record.message}\n`);
    await this.updateTask(task, {}, { ...options, forceEmit: true });
  }

  schedule() {
    while (this.activeTaskIds.size < this.settings.maxConcurrentTasks) {
      const nextTask = [...this.tasks.values()]
        .filter((task) => task.status === "queued")
        .sort((left, right) => new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime())[0];

      if (!nextTask) {
        return;
      }

      nextTask.status = "starting";
      nextTask.updatedAt = new Date().toISOString();
      this.emitTaskUpdate(nextTask, { force: true });

      this.runTask(nextTask).catch(() => {
        // Per-task error already handled in runTask.
      });
    }
  }

  async fetchWithRetry(task, url, kind) {
    const retryLimit = this.settings.segmentRetryCount;
    let attempt = 0;
    while (true) {
      try {
        return await fetchBuffer(url, task.headers);
      } catch (error) {
        attempt += 1;
        task.retryCount += 1;
        task.lastSegmentError = `${kind} failed: ${serializeError(error)}`;
        await this.appendHistory(task, `${kind} retry ${attempt}/${retryLimit}: ${serializeError(error)}`, { persist: false });
        if (attempt >= retryLimit || task.cancelRequested || task.pauseRequested) {
          throw error;
        }
        const statusCode = error.statusCode || 0;
        const backoff = statusCode === 429 || statusCode >= 500 ? attempt * 1000 : attempt * 400;
        await delay(backoff);
      }
    }
  }

  async buildExistingSegmentState(task, segmentDir) {
    const existingFiles = await fs.readdir(segmentDir).catch(() => []);
    const completedSegmentIndexes = new Set(
      existingFiles
        .filter((name) => /^\d+\.ts$/.test(name))
        .map((name) => Number.parseInt(name.replace(/\.ts$/, ""), 10))
        .filter((value) => Number.isInteger(value))
    );

    let downloadedBytes = 0;
    for (const index of completedSegmentIndexes) {
      const stats = await fs.stat(path.join(segmentDir, `${String(index).padStart(6, "0")}.ts`));
      downloadedBytes += stats.size;
    }

    return {
      completedSegmentIndexes,
      downloadedBytes
    };
  }

  async runTask(task) {
    this.activeTaskIds.add(task.id);
    task.cancelRequested = false;
    task.pauseRequested = false;
    await this.refreshOutputDirectories();
    await this.updateTask(task, { status: "downloading", error: "", speedBytesPerSecond: 0, etaSeconds: 0 }, { forceEmit: true });

    try {
      await ensureDir(task.tempDir);
      const segmentDir = path.join(task.tempDir, "segments");
      await ensureDir(segmentDir);

      const playlist = await resolveMediaPlaylist(task.sourceUrl, task.headers);
      const segments = task.maxSegments > 0 ? playlist.segments.slice(0, task.maxSegments) : playlist.segments;
      task.totalSegments = segments.length;
      task.resolution = formatResolutionLabel(playlist.selectedVariant);
      task.playlistUrl = playlist.playlistUrl;
      task.variantUrl = playlist.selectedVariant?.url || "";
      await this.appendHistory(task, `Resolved playlist with ${segments.length} segments`);

      const keyCache = new Map();
      const startedAt = Date.now();
      const { completedSegmentIndexes, downloadedBytes } = await this.buildExistingSegmentState(task, segmentDir);
      task.downloadedSegments = completedSegmentIndexes.size;
      task.downloadedBytes = downloadedBytes;
      task.progress = task.totalSegments > 0 ? Math.round((task.downloadedSegments / task.totalSegments) * 100) : 0;
      if (task.totalSegments > 0 && task.downloadedSegments > 0) {
        task.estimatedTotalBytes = Math.round((task.downloadedBytes / task.downloadedSegments) * task.totalSegments);
      }
      await this.updateTask(task, {}, { persist: false, forceEmit: true });
      let nextIndex = 0;

      const downloadWorker = async () => {
        while (true) {
          if (task.cancelRequested) {
            throw new Error("Task cancelled");
          }
          if (task.pauseRequested) {
            throw new Error("__PAUSE__");
          }

          const currentIndex = nextIndex;
          nextIndex += 1;
          if (currentIndex >= segments.length) {
            return;
          }

          const segment = segments[currentIndex];
          const segmentPath = path.join(segmentDir, `${String(currentIndex).padStart(6, "0")}.ts`);
          if (completedSegmentIndexes.has(currentIndex) || (await fileExists(segmentPath))) {
            continue;
          }

          let data = await this.fetchWithRetry(task, segment.url, `segment ${currentIndex + 1}`);
          if (segment.key?.method === "AES-128") {
            if (!keyCache.has(segment.key.uri)) {
              keyCache.set(segment.key.uri, await this.fetchWithRetry(task, segment.key.uri, "AES-128 key"));
            }
            data = decryptAes128(data, keyCache.get(segment.key.uri), segment.key.iv || sequenceToIv(segment.sequence));
          }

          await fs.writeFile(segmentPath, data);
          completedSegmentIndexes.add(currentIndex);
          task.downloadedBytes += data.length;
          task.downloadedSegments += 1;
          task.progress = Math.round((task.downloadedSegments / task.totalSegments) * 100);
          task.estimatedTotalBytes = Math.round((task.downloadedBytes / task.downloadedSegments) * task.totalSegments);
          const elapsedSeconds = Math.max((Date.now() - startedAt) / 1000, 1);
          task.speedBytesPerSecond = Math.round(task.downloadedBytes / elapsedSeconds);
          const remainingBytes = Math.max(task.estimatedTotalBytes - task.downloadedBytes, 0);
          task.etaSeconds = task.speedBytesPerSecond > 0 ? Math.ceil(remainingBytes / task.speedBytesPerSecond) : 0;
          await this.updateTask(task, {}, { persist: false });
        }
      };

      await Promise.all(
        Array.from({ length: Math.min(this.settings.perTaskSegmentConcurrency, Math.max(1, segments.length)) }, () => downloadWorker())
      );

      if (task.cancelRequested) {
        throw new Error("Task cancelled");
      }

      await this.updateTask(task, { status: "merging", speedBytesPerSecond: 0 }, { forceEmit: true });
      const mergedTsPath = path.join(task.tempDir, `${task.fileName}.ts`);
      await fs.writeFile(mergedTsPath, Buffer.alloc(0));
      for (let index = 0; index < segments.length; index += 1) {
        const segmentPath = path.join(segmentDir, `${String(index).padStart(6, "0")}.ts`);
        const data = await fs.readFile(segmentPath);
        await fs.appendFile(mergedTsPath, data);
      }

      await this.updateTask(task, { status: "remuxing" }, { forceEmit: true });
      const outputMp4Path = path.join(this.finalDir, `${task.fileName}-${task.id.slice(0, 8)}.mp4`);
      await remuxToMp4(mergedTsPath, outputMp4Path);
      await this.updateTask(task, {
        status: "completed",
        outputPath: outputMp4Path,
        progress: 100,
        speedBytesPerSecond: 0,
        etaSeconds: 0,
        error: ""
      }, { forceEmit: true });
      await this.appendHistory(task, "Download completed successfully");
    } catch (error) {
      const status = task.cancelRequested ? "cancelled" : task.pauseRequested || error.message === "__PAUSE__" ? "paused" : "failed";
      await this.updateTask(task, {
        status,
        error: status === "paused" ? "" : serializeError(error),
        speedBytesPerSecond: 0,
        etaSeconds: 0,
        failedSegments: status === "failed" ? task.failedSegments + 1 : task.failedSegments
      }, { forceEmit: true });
      if (status === "paused") {
        await this.appendHistory(task, "Task paused");
      } else {
        await this.appendHistory(task, status === "cancelled" ? "Task cancelled" : `Task failed: ${serializeError(error)}`);
      }
    } finally {
      this.activeTaskIds.delete(task.id);
      this.emit("status-updated", this.getStatus());
      this.schedule();
    }
  }

  async pauseTask(taskId) {
    const task = this.tasks.get(taskId);
    if (!task) {
      return null;
    }

    if (task.status === "downloading") {
      task.pauseRequested = true;
      await this.updateTask(task, { status: "pausing" }, { forceEmit: true });
    }

    return this.serializeTask(task);
  }

  async resumeTask(taskId) {
    const task = this.tasks.get(taskId);
    if (!task) {
      return null;
    }

    if (["paused", "failed", "cancelled"].includes(task.status)) {
      task.pauseRequested = false;
      task.cancelRequested = false;
      await this.updateTask(task, { status: "queued", error: "", lastSegmentError: "" }, { forceEmit: true });
      await this.appendHistory(task, "Task resumed");
      this.schedule();
    }

    return this.serializeTask(task);
  }

  async deleteTask(taskId) {
    const task = this.tasks.get(taskId);
    if (!task) {
      return false;
    }

    task.cancelRequested = true;
    this.tasks.delete(taskId);
    await fs.rm(task.tempDir, { recursive: true, force: true }).catch(() => {});
    await this.persistState();
    this.emit("task-deleted", { id: taskId });
    this.emit("status-updated", this.getStatus());
    return true;
  }

  async deleteTasksByStatus(statuses) {
    const targetStatuses = new Set(statuses);
    const targetTaskIds = [...this.tasks.values()]
      .filter((task) => targetStatuses.has(task.status))
      .map((task) => task.id);

    for (const taskId of targetTaskIds) {
      await this.deleteTask(taskId);
    }

    return targetTaskIds.length;
  }

  async resumeTasksByStatus(statuses) {
    const targetStatuses = new Set(statuses);
    const targetTaskIds = [...this.tasks.values()]
      .filter((task) => targetStatuses.has(task.status))
      .map((task) => task.id);

    for (const taskId of targetTaskIds) {
      await this.resumeTask(taskId);
    }

    return targetTaskIds.length;
  }

  async openTaskOutput(taskId) {
    const task = this.tasks.get(taskId);
    if (!task?.outputPath) {
      return false;
    }

    await new Promise((resolve, reject) => {
      let child;
      if (process.platform === "darwin") {
        child = spawn("open", ["-R", task.outputPath]);
      } else if (process.platform === "win32") {
        child = spawn("explorer", [task.outputPath]);
      } else {
        child = spawn("xdg-open", [path.dirname(task.outputPath)]);
      }
      child.on("error", reject);
      child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`Open failed: ${code}`))));
    });

    await this.appendHistory(task, "Opened output path in file manager");
    return true;
  }

  getStatus() {
    const tasks = [...this.tasks.values()];
    return {
      online: true,
      activeTasks: this.activeTaskIds.size,
      queuedTasks: tasks.filter((task) => task.status === "queued").length,
      completedTasks: tasks.filter((task) => task.status === "completed").length,
      failedTasks: tasks.filter((task) => task.status === "failed").length,
      pausedTasks: tasks.filter((task) => ["paused", "pausing"].includes(task.status)).length,
      globalSpeedBytesPerSecond: tasks.reduce((total, task) => total + (task.speedBytesPerSecond || 0), 0),
      maxConcurrentTasks: this.settings.maxConcurrentTasks,
      perTaskSegmentConcurrency: this.settings.perTaskSegmentConcurrency,
      downloadDir: this.outputDir
    };
  }
}

module.exports = { TaskManager };