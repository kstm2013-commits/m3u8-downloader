const taskTableBody = document.getElementById("taskTableBody");
const taskRowTemplate = document.getElementById("taskRowTemplate");
const statusBar = document.getElementById("statusBar");
const searchInput = document.getElementById("searchInput");
const statusFilter = document.getElementById("statusFilter");
const retryFailedButton = document.getElementById("retryFailedButton");
const clearCompletedButton = document.getElementById("clearCompletedButton");
const newTaskButton = document.getElementById("newTaskButton");
const settingsToggleButton = document.getElementById("settingsToggleButton");
const manualCreatePanel = document.getElementById("manualCreatePanel");
const settingsPanel = document.getElementById("settingsPanel");
const createTaskButton = document.getElementById("createTaskButton");
const saveSettingsButton = document.getElementById("saveSettingsButton");
const feedbackToast = document.getElementById("feedbackToast");
const settingsSaveStatus = document.getElementById("settingsSaveStatus");
const urlInput = document.getElementById("urlInput");
const fileNameInput = document.getElementById("fileNameInput");
const sourcePageUrlInput = document.getElementById("sourcePageUrlInput");
const maxSegmentsInput = document.getElementById("maxSegmentsInput");
const downloadDirInput = document.getElementById("downloadDirInput");
const maxConcurrentTasksInput = document.getElementById("maxConcurrentTasksInput");
const perTaskConcurrencyInput = document.getElementById("perTaskConcurrencyInput");
const segmentRetryCountInput = document.getElementById("segmentRetryCountInput");
const autoStartDownloadsInput = document.getElementById("autoStartDownloadsInput");
const autoImportEnabledInput = document.getElementById("autoImportEnabledInput");
const autoSelectBestQualityInput = document.getElementById("autoSelectBestQualityInput");
const detailStatusText = document.getElementById("detailStatusText");
const detailEmptyState = document.getElementById("detailEmptyState");
const detailContent = document.getElementById("detailContent");
const detailFileName = document.getElementById("detailFileName");
const detailSourceUrl = document.getElementById("detailSourceUrl");
const detailSourcePage = document.getElementById("detailSourcePage");
const detailPlaylistUrl = document.getElementById("detailPlaylistUrl");
const detailVariantUrl = document.getElementById("detailVariantUrl");
const detailOutputPath = document.getElementById("detailOutputPath");
const detailError = document.getElementById("detailError");
const detailLogs = document.getElementById("detailLogs");

let tasks = [];
let settings = null;
let selectedTaskId = null;
let ws = null;
let notifiedCompletedTaskIds = new Set();
let feedbackTimer = null;

function formatBytes(bytes) {
  if (!bytes) return "-";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[index]}`;
}

function formatStatus(status) {
  const map = {
    queued: "排队中",
    starting: "准备中",
    downloading: "下载中",
    paused: "暂停中",
    pausing: "暂停中",
    merging: "合并中",
    remuxing: "封装中",
    completed: "已完成",
    failed: "失败",
    cancelled: "已取消"
  };
  return map[status] || status;
}

function formatEta(seconds) {
  if (!seconds) return "-";
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remain = seconds % 60;
  return `${minutes}m ${remain}s`;
}

function applyFilters(items) {
  const keyword = searchInput.value.trim().toLowerCase();
  const status = statusFilter.value;
  return items.filter((task) => {
    if (status !== "all" && task.status !== status) return false;
    if (!keyword) return true;
    return [task.fileName, task.sourceUrl, task.sourcePageUrl, task.status, task.resolution]
      .join("\n")
      .toLowerCase()
      .includes(keyword);
  });
}

async function fetchJson(url, options = {}) {
  const response = await fetch(url, {
    headers: { "Content-Type": "application/json" },
    ...options
  });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(text || `${response.status} ${response.statusText}`);
  }
  return response.json();
}

async function ensureNotificationPermission() {
  if (!("Notification" in window)) return;
  if (Notification.permission === "default") {
    try {
      await Notification.requestPermission();
    } catch {
      // Ignore.
    }
  }
}

function maybeNotifyTaskCompleted(task) {
  if (!("Notification" in window)) return;
  if (Notification.permission !== "granted") return;
  if (task.status !== "completed") return;
  if (notifiedCompletedTaskIds.has(task.id)) return;
  notifiedCompletedTaskIds.add(task.id);
  new Notification("下载完成", { body: `${task.fileName} 已输出到本地`, silent: true });
}

async function mutateTask(taskId, action, method = "POST") {
  const url = action ? `/api/tasks/${taskId}/${action}` : `/api/tasks/${taskId}`;
  await fetchJson(url, { method });
}

function showFeedback(message, type = "success") {
  window.clearTimeout(feedbackTimer);
  feedbackToast.textContent = message;
  feedbackToast.className = `feedback-toast is-${type}`;
  feedbackTimer = window.setTimeout(() => {
    feedbackToast.className = "feedback-toast hidden";
  }, 2600);
}

function setSettingsSaveStatus(message, type = "muted") {
  settingsSaveStatus.textContent = message;
  settingsSaveStatus.className = type === "muted"
    ? "settings-save-status muted"
    : `settings-save-status is-${type}`;
}

function renderSettings() {
  if (!settings) return;
  downloadDirInput.value = settings.downloadDir || "";
  maxConcurrentTasksInput.value = settings.maxConcurrentTasks;
  perTaskConcurrencyInput.value = settings.perTaskSegmentConcurrency;
  segmentRetryCountInput.value = settings.segmentRetryCount;
  autoStartDownloadsInput.checked = Boolean(settings.autoStartDownloads);
  autoImportEnabledInput.checked = Boolean(settings.autoImportEnabled);
  autoSelectBestQualityInput.checked = Boolean(settings.autoSelectBestQuality);
}

function renderRows() {
  taskTableBody.replaceChildren();
  const filtered = applyFilters(tasks);
  for (const task of filtered) {
    maybeNotifyTaskCompleted(task);
    const fragment = taskRowTemplate.content.cloneNode(true);
    const row = fragment.querySelector("tr");
    if (task.id === selectedTaskId) {
      row.classList.add("is-selected");
    }
    row.querySelector(".file-name").textContent = task.fileName;
    row.querySelector(".source").textContent = task.sourcePageUrl || task.sourceUrl;
    const badge = row.querySelector(".status-badge");
    badge.textContent = formatStatus(task.status);
    badge.classList.add(task.status);
    row.querySelector(".resolution").textContent = task.resolution || "pending";
    row.querySelector(".progress-fill").style.width = `${Math.min(task.progress || 0, 100)}%`;
    row.querySelector(".progress-text").textContent = `${task.progress || 0}% · ${task.downloadedSegments}/${task.totalSegments || 0} 分片 · 重试 ${task.retryCount || 0}`;
    row.querySelector(".speed").textContent = task.speedBytesPerSecond ? `${formatBytes(task.speedBytesPerSecond)}/s` : "-";
    row.querySelector(".amount").textContent = `${formatBytes(task.downloadedBytes)} / ${task.estimatedTotalBytes ? formatBytes(task.estimatedTotalBytes) : "-"}`;
    row.querySelector(".eta").textContent = formatEta(task.etaSeconds);
    row.querySelector(".output-path").textContent = task.outputPath || "-";
    const actions = row.querySelector(".actions");

    row.addEventListener("click", () => {
      selectedTaskId = task.id;
      renderRows();
      void refreshSelectedTask();
    });

    if (task.status === "downloading") {
      const pauseButton = document.createElement("button");
      pauseButton.textContent = "暂停";
      pauseButton.onclick = async (event) => {
        event.stopPropagation();
        await mutateTask(task.id, "pause");
      };
      actions.append(pauseButton);
    }

    if (["paused", "failed", "cancelled"].includes(task.status)) {
      const resumeButton = document.createElement("button");
      resumeButton.textContent = task.status === "failed" ? "重试" : "恢复";
      resumeButton.onclick = async (event) => {
        event.stopPropagation();
        await mutateTask(task.id, "resume");
      };
      actions.append(resumeButton);
    }

    if (task.status === "completed" && task.outputPath) {
      const openButton = document.createElement("button");
      openButton.textContent = "打开";
      openButton.onclick = async (event) => {
        event.stopPropagation();
        await mutateTask(task.id, "open");
      };
      actions.append(openButton);
    }

    const deleteButton = document.createElement("button");
    deleteButton.textContent = "删除";
    deleteButton.onclick = async (event) => {
      event.stopPropagation();
      await mutateTask(task.id, "", "DELETE");
      if (selectedTaskId === task.id) {
        selectedTaskId = null;
        renderTaskDetail(null, []);
      }
    };
    actions.append(deleteButton);

    taskTableBody.append(fragment);
  }
}

function renderStatus(status) {
  statusBar.innerHTML = `
    <span>运行中任务: ${status.activeTasks}</span>
    <span>排队中: ${status.queuedTasks}</span>
    <span>暂停中: ${status.pausedTasks}</span>
    <span>已完成: ${status.completedTasks}</span>
    <span>失败: ${status.failedTasks}</span>
    <span>全局速度: ${formatBytes(status.globalSpeedBytesPerSecond)}/s</span>
    <span>下载目录: ${status.downloadDir}</span>
    <span>并发: ${status.maxConcurrentTasks} × ${status.perTaskSegmentConcurrency}</span>
  `;
}

function renderTaskDetail(task, logs = []) {
  if (!task) {
    detailEmptyState.classList.remove("hidden");
    detailContent.classList.add("hidden");
    detailStatusText.textContent = "未选择任务";
    return;
  }

  detailEmptyState.classList.add("hidden");
  detailContent.classList.remove("hidden");
  detailStatusText.textContent = formatStatus(task.status);
  detailFileName.textContent = task.fileName || "-";
  detailSourceUrl.textContent = task.sourceUrl || "-";
  detailSourcePage.textContent = task.sourcePageUrl || "-";
  detailPlaylistUrl.textContent = task.playlistUrl || "-";
  detailVariantUrl.textContent = task.variantUrl || "-";
  detailOutputPath.textContent = task.outputPath || "-";
  detailError.textContent = task.error || task.lastSegmentError || "-";
  detailLogs.textContent = logs.length > 0 ? logs.join("\n") : "暂无日志";
}

async function refreshSelectedTask() {
  if (!selectedTaskId) {
    renderTaskDetail(null, []);
    return;
  }
  const [{ task }, { lines }] = await Promise.all([
    fetchJson(`/api/tasks/${selectedTaskId}`),
    fetchJson(`/api/tasks/${selectedTaskId}/logs`)
  ]);
  renderTaskDetail(task, lines || []);
}

async function refreshData() {
  const [status, taskList, nextSettings] = await Promise.all([
    fetchJson("/api/status"),
    fetchJson("/api/tasks"),
    fetchJson("/api/settings")
  ]);
  tasks = taskList.tasks || [];
  settings = nextSettings;
  renderSettings();
  renderStatus(status);
  renderRows();
  await refreshSelectedTask();
}

function connectWebSocket() {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
  ws.onmessage = (event) => {
    try {
      const { type, payload } = JSON.parse(event.data);
      if (type === "task-updated") {
        const index = tasks.findIndex((task) => task.id === payload.id);
        if (index >= 0) {
          tasks[index] = payload;
        } else {
          tasks.unshift(payload);
        }
        renderRows();
        if (selectedTaskId === payload.id) {
          void refreshSelectedTask();
        }
      }
      if (type === "task-deleted") {
        tasks = tasks.filter((task) => task.id !== payload.id);
        renderRows();
      }
      if (type === "status-updated") {
        renderStatus(payload);
      }
      if (type === "settings-updated") {
        settings = payload;
        renderSettings();
      }
    } catch {
      // Ignore malformed frames.
    }
  };
  ws.onclose = () => {
    window.setTimeout(connectWebSocket, 1500);
  };
}

searchInput.addEventListener("input", renderRows);
statusFilter.addEventListener("change", renderRows);
retryFailedButton.addEventListener("click", async () => {
  await fetchJson("/api/tasks/bulk/retry-failed", { method: "POST" });
});
clearCompletedButton.addEventListener("click", async () => {
  await fetchJson("/api/tasks/bulk/completed", { method: "DELETE" });
  if (selectedTaskId && !tasks.some((task) => task.id === selectedTaskId && task.status !== "completed")) {
    selectedTaskId = null;
    renderTaskDetail(null, []);
  }
});
newTaskButton.addEventListener("click", () => manualCreatePanel.classList.toggle("hidden"));
settingsToggleButton.addEventListener("click", () => settingsPanel.classList.toggle("hidden"));

createTaskButton.addEventListener("click", async () => {
  const url = urlInput.value.trim();
  if (!url) return;
  await fetchJson("/api/tasks", {
    method: "POST",
    body: JSON.stringify({
      url,
      fileName: fileNameInput.value.trim(),
      sourcePageUrl: sourcePageUrlInput.value.trim(),
      maxSegments: Number.parseInt(maxSegmentsInput.value, 10) || 0,
      autoStart: true
    })
  });
  urlInput.value = "";
  fileNameInput.value = "";
  sourcePageUrlInput.value = "";
  maxSegmentsInput.value = "";
  manualCreatePanel.classList.add("hidden");
});

saveSettingsButton.addEventListener("click", async () => {
  saveSettingsButton.disabled = true;
  const previousLabel = saveSettingsButton.textContent;
  saveSettingsButton.textContent = "保存中...";
  setSettingsSaveStatus("正在保存设置...", "muted");
  try {
    const response = await fetchJson("/api/settings", {
      method: "PUT",
      body: JSON.stringify({
        downloadDir: downloadDirInput.value.trim(),
        maxConcurrentTasks: Number.parseInt(maxConcurrentTasksInput.value, 10) || 5,
        perTaskSegmentConcurrency: Number.parseInt(perTaskConcurrencyInput.value, 10) || 10,
        segmentRetryCount: Number.parseInt(segmentRetryCountInput.value, 10) || 3,
        autoStartDownloads: autoStartDownloadsInput.checked,
        autoImportEnabled: autoImportEnabledInput.checked,
        autoSelectBestQuality: autoSelectBestQualityInput.checked
      })
    });
    settings = response.settings;
    renderSettings();
    await refreshData();
    showFeedback("设置已保存并生效", "success");
    setSettingsSaveStatus(`保存成功：并发 ${settings.maxConcurrentTasks}，线程 ${settings.perTaskSegmentConcurrency}，重试 ${settings.segmentRetryCount}，目录 ${settings.downloadDir || "downloads"}`, "success");
  } catch (error) {
    showFeedback(`保存失败: ${error.message}`, "error");
    setSettingsSaveStatus(`保存失败：${error.message}`, "error");
  } finally {
    saveSettingsButton.disabled = false;
    saveSettingsButton.textContent = previousLabel;
  }
});

ensureNotificationPermission().catch(() => {});
connectWebSocket();

refreshData().catch((error) => {
  statusBar.textContent = `加载失败: ${error.message}`;
});

window.setInterval(() => {
  refreshData().catch(() => {});
}, 8000);