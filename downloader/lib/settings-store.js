const fs = require("node:fs/promises");
const path = require("node:path");
const { ensureDir } = require("./hls");

const DEFAULT_SETTINGS = {
  downloadDir: "",
  maxConcurrentTasks: 5,
  perTaskSegmentConcurrency: 10,
  autoStartDownloads: true,
  autoImportEnabled: true,
  autoSelectBestQuality: true,
  segmentRetryCount: 3
};

class SettingsStore {
  constructor(options) {
    this.dataDir = options.dataDir;
    this.filePath = path.join(this.dataDir, "settings.json");
    this.settings = { ...DEFAULT_SETTINGS };
  }

  async init() {
    await ensureDir(this.dataDir);
    try {
      const content = await fs.readFile(this.filePath, "utf8");
      const parsed = JSON.parse(content);
      this.settings = {
        ...DEFAULT_SETTINGS,
        ...parsed
      };
    } catch {
      await this.persist();
    }
  }

  get() {
    return { ...this.settings };
  }

  async update(patch) {
    this.settings = {
      ...this.settings,
      ...patch
    };
    await this.persist();
    return this.get();
  }

  async persist() {
    await fs.writeFile(this.filePath, JSON.stringify(this.settings, null, 2));
  }
}

module.exports = {
  SettingsStore,
  DEFAULT_SETTINGS
};