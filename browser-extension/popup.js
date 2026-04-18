const resultsElement = document.getElementById("results");
const emptyStateElement = document.getElementById("emptyState");
const countLabelElement = document.getElementById("countLabel");
const copyButtonElement = document.getElementById("copyButton");
const clearButtonElement = document.getElementById("clearButton");
const filterInputElement = document.getElementById("filterInput");
const currentTabOnlyCheckboxElement = document.getElementById("currentTabOnlyCheckbox");
const downloaderStatusBadgeElement = document.getElementById("downloaderStatusBadge");
const downloaderStatusTextElement = document.getElementById("downloaderStatusText");
const recentTaskListElement = document.getElementById("recentTaskList");
const itemTemplate = document.getElementById("itemTemplate");

let allItems = [];
let currentTabId = null;

function normalizeUrl(url) {
  return (url || "").trim();
}

function deduplicateItems(items) {
  const seen = new Set();
  const deduplicated = [];

  for (const item of items) {
    const key = normalizeUrl(item.url);
    if (!key || seen.has(key)) {
      continue;
    }

    seen.add(key);
    deduplicated.push(item);
  }

  return deduplicated;
}

function formatReasonLabel(reasons) {
  const labels = {
    "url-suffix": "后缀命中",
    "url-keyword": "URL 关键词",
    "content-type": "响应头命中",
    "media-extension": "媒体扩展名",
    "media-keyword": "媒体关键词"
  };

  return reasons
    .map((reason) => {
      if (reason.startsWith("request-type:")) {
        return `请求类型:${reason.split(":")[1]}`;
      }
      return labels[reason] || reason;
    })
    .join(" / ");
}

function formatTime(value) {
  return new Date(value).toLocaleString("zh-CN", {
    hour12: false
  });
}

async function getCapturedRequests() {
  const response = await chrome.runtime.sendMessage({ type: "getCapturedRequests" });
  return Array.isArray(response?.items) ? response.items : [];
}

async function getDownloaderMeta() {
  const response = await chrome.runtime.sendMessage({ type: "getDownloaderMeta" });
  return {
    downloaderState: response?.downloaderState || { online: false, message: "未检查" },
    recentTasks: Array.isArray(response?.recentTasks) ? response.recentTasks : []
  };
}

async function getCurrentTabId() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return typeof tab?.id === "number" ? tab.id : null;
}

async function writeToClipboard(text) {
  await navigator.clipboard.writeText(text);
}

function getFilteredItems() {
  const keyword = filterInputElement.value.trim().toLowerCase();
  const currentTabOnly = currentTabOnlyCheckboxElement.checked;

  const filteredItems = allItems.filter((item) => {
    if (currentTabOnly && currentTabId !== null && item.tabId !== currentTabId) {
      return false;
    }

    if (!keyword) {
      return true;
    }

    const haystack = [
      item.url,
      item.contentType || "",
      item.type || "",
      ...(item.matchReasons || [])
    ]
      .join("\n")
      .toLowerCase();

    return haystack.includes(keyword);
  });

  return deduplicateItems(filteredItems);
}

function renderResults(items) {
  resultsElement.replaceChildren();
  countLabelElement.textContent = `${items.length} 条结果`;
  emptyStateElement.hidden = items.length > 0;

  for (const item of items) {
    const fragment = itemTemplate.content.cloneNode(true);
    const methodElement = fragment.querySelector(".result-method");
    const timeElement = fragment.querySelector(".result-time");
    const reasonsElement = fragment.querySelector(".result-reasons");
    const contentTypeElement = fragment.querySelector(".result-content-type");
    const requestTypeElement = fragment.querySelector(".result-request-type");
    const syncStatusElement = fragment.querySelector(".result-sync-status");
    const urlElement = fragment.querySelector(".result-url");
    const copySingleButton = fragment.querySelector(".copy-single-button");

    methodElement.textContent = `${item.method || "GET"}${item.statusCode ? ` · ${item.statusCode}` : ""}`;
    timeElement.textContent = formatTime(item.timeStamp);
    reasonsElement.textContent = formatReasonLabel(item.matchReasons || ["request-type:other"]);
    contentTypeElement.textContent = item.contentType || "未识别 Content-Type";
    requestTypeElement.textContent = `类型: ${item.type || "other"}`;
    syncStatusElement.textContent = item.syncMessage || "未同步";
    urlElement.value = item.url;

    copySingleButton.addEventListener("click", async () => {
      await writeToClipboard(item.url);
      copySingleButton.textContent = "已复制";
      window.setTimeout(() => {
        copySingleButton.textContent = "复制";
      }, 1200);
    });

    resultsElement.append(fragment);
  }

  copyButtonElement.disabled = items.length === 0;
}

async function refreshResults() {
  allItems = await getCapturedRequests();
  renderResults(getFilteredItems());
}

function renderDownloaderMeta(meta) {
  downloaderStatusBadgeElement.textContent = meta.downloaderState.online ? "下载器在线" : "下载器离线";
  downloaderStatusBadgeElement.className = `status-pill ${meta.downloaderState.online ? "status-online" : "status-offline"}`;
  downloaderStatusTextElement.textContent = meta.downloaderState.message || "未检查";

  recentTaskListElement.replaceChildren();
  if (meta.recentTasks.length === 0) {
    const emptyItem = document.createElement("li");
    emptyItem.className = "recent-task-empty";
    emptyItem.textContent = "暂无同步记录";
    recentTaskListElement.append(emptyItem);
    return;
  }

  for (const task of meta.recentTasks) {
    const item = document.createElement("li");
    item.className = "recent-task-item";
    item.textContent = `${task.fileName} · ${task.status}`;
    recentTaskListElement.append(item);
  }
}

copyButtonElement.addEventListener("click", async () => {
  const items = getFilteredItems();
  const text = items.map((item) => item.url).join("\n");
  await writeToClipboard(text);
  copyButtonElement.textContent = "已复制";
  window.setTimeout(() => {
    copyButtonElement.textContent = "复制全部";
  }, 1200);
});

clearButtonElement.addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "clearCapturedRequests" });
  await refreshResults();
});

filterInputElement.addEventListener("input", () => {
  renderResults(getFilteredItems());
});

currentTabOnlyCheckboxElement.addEventListener("change", () => {
  renderResults(getFilteredItems());
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && changes.capturedRequests) {
    allItems = changes.capturedRequests.newValue || [];
    renderResults(getFilteredItems());
  }

  if (areaName === "local" && (changes.downloaderState || changes.recentSyncedTasks)) {
    getDownloaderMeta().then(renderDownloaderMeta).catch(() => {});
  }
});

Promise.all([getCurrentTabId(), refreshResults()])
  .then(([tabId]) => {
    currentTabId = tabId;
    renderResults(getFilteredItems());
    getDownloaderMeta().then(renderDownloaderMeta).catch(() => {});
  })
  .catch((error) => {
  console.error("Failed to render captured requests", error);
  });