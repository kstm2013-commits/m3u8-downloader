const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { spawn } = require("node:child_process");

async function fetchText(url, headers = {}) {
  const response = await fetch(url, { headers });
  if (!response.ok) {
    const error = new Error(`Failed to fetch text: ${response.status} ${response.statusText}`);
    error.statusCode = response.status;
    throw error;
  }

  return response.text();
}

async function fetchBuffer(url, headers = {}) {
  const response = await fetch(url, { headers });
  if (!response.ok) {
    const error = new Error(`Failed to fetch binary: ${response.status} ${response.statusText}`);
    error.statusCode = response.status;
    throw error;
  }

  return Buffer.from(await response.arrayBuffer());
}

function parseAttributeList(line) {
  const attributes = {};
  const payload = line.slice(line.indexOf(":") + 1);
  const matches = payload.matchAll(/([A-Z0-9-]+)=(("[^"]+")|([^,]+))/gi);

  for (const match of matches) {
    const key = match[1];
    const rawValue = match[2];
    attributes[key] = rawValue.startsWith('"') ? rawValue.slice(1, -1) : rawValue;
  }

  return attributes;
}

function hexToBuffer(value) {
  return Buffer.from(value.replace(/^0x/i, ""), "hex");
}

function sequenceToIv(sequence) {
  const iv = Buffer.alloc(16);
  iv.writeUInt32BE(sequence, 12);
  return iv;
}

function resolveUrl(baseUrl, relativeOrAbsolute) {
  return new URL(relativeOrAbsolute, baseUrl).toString();
}

function parseResolution(value) {
  if (!value || !value.includes("x")) {
    return null;
  }

  const [width, height] = value.split("x").map((part) => Number.parseInt(part, 10) || 0);
  if (!width || !height) {
    return null;
  }

  return { width, height };
}

function parseMasterPlaylist(playlistText, playlistUrl) {
  const lines = playlistText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const variants = [];
  let pendingVariant = null;

  for (const line of lines) {
    if (line.startsWith("#EXT-X-STREAM-INF:")) {
      const attributes = parseAttributeList(line);
      pendingVariant = {
        bandwidth: Number.parseInt(attributes.BANDWIDTH, 10) || 0,
        averageBandwidth: Number.parseInt(attributes["AVERAGE-BANDWIDTH"], 10) || 0,
        resolution: parseResolution(attributes.RESOLUTION),
        codecs: attributes.CODECS || ""
      };
      continue;
    }

    if (pendingVariant && !line.startsWith("#")) {
      variants.push({
        ...pendingVariant,
        url: resolveUrl(playlistUrl, line)
      });
      pendingVariant = null;
    }
  }

  return variants;
}

function selectHighestQualityVariant(variants) {
  if (variants.length === 0) {
    throw new Error("Master playlist does not contain any variant streams");
  }

  return [...variants].sort((left, right) => {
    const leftPixels = (left.resolution?.width || 0) * (left.resolution?.height || 0);
    const rightPixels = (right.resolution?.width || 0) * (right.resolution?.height || 0);
    if (leftPixels !== rightPixels) {
      return rightPixels - leftPixels;
    }

    const leftBandwidth = left.averageBandwidth || left.bandwidth;
    const rightBandwidth = right.averageBandwidth || right.bandwidth;
    return rightBandwidth - leftBandwidth;
  })[0];
}

function parseMediaPlaylist(playlistText, playlistUrl) {
  if (!playlistText.includes("#EXTINF")) {
    throw new Error("Playlist is not a media playlist");
  }

  const lines = playlistText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const segments = [];
  let currentKey = null;
  let sequence = 0;

  for (const line of lines) {
    if (line.startsWith("#EXT-X-MEDIA-SEQUENCE:")) {
      sequence = Number.parseInt(line.split(":")[1], 10) || 0;
      continue;
    }

    if (line.startsWith("#EXT-X-KEY:")) {
      const attributes = parseAttributeList(line);
      currentKey = {
        method: attributes.METHOD,
        uri: attributes.URI ? resolveUrl(playlistUrl, attributes.URI) : "",
        iv: attributes.IV ? hexToBuffer(attributes.IV) : null
      };
      continue;
    }

    if (line.startsWith("#")) {
      continue;
    }

    segments.push({
      sequence,
      url: resolveUrl(playlistUrl, line),
      key: currentKey
    });
    sequence += 1;
  }

  return segments;
}

async function resolveMediaPlaylist(url, headers = {}) {
  const playlistText = await fetchText(url, headers);

  if (playlistText.includes("#EXT-X-STREAM-INF")) {
    const variants = parseMasterPlaylist(playlistText, url);
    const selectedVariant = selectHighestQualityVariant(variants);
    return resolveMediaPlaylist(selectedVariant.url, headers).then((result) => ({
      ...result,
      selectedVariant
    }));
  }

  return {
    playlistUrl: url,
    segments: parseMediaPlaylist(playlistText, url),
    selectedVariant: null
  };
}

function decryptAes128(buffer, key, iv) {
  const decipher = crypto.createDecipheriv("aes-128-cbc", key, iv);
  return Buffer.concat([decipher.update(buffer), decipher.final()]);
}

async function remuxToMp4(inputPath, outputPath) {
  await new Promise((resolve, reject) => {
    const child = spawn("ffmpeg", ["-y", "-i", inputPath, "-c", "copy", outputPath], {
      stdio: ["ignore", "ignore", "pipe"]
    });

    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });

    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve();
        return;
      }

      reject(new Error(`ffmpeg failed with code ${code}\n${stderr}`));
    });
  });
}

function sanitizeFileName(input) {
  return (input || "video")
    .replace(/[\\/:*?"<>|]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120) || "video";
}

function formatResolutionLabel(variant) {
  if (!variant?.resolution) {
    return "unknown";
  }

  return `${variant.resolution.width}x${variant.resolution.height}`;
}

async function ensureDir(dirPath) {
  await fs.mkdir(dirPath, { recursive: true });
}

async function fileExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  fetchText,
  fetchBuffer,
  parseAttributeList,
  parseMasterPlaylist,
  selectHighestQualityVariant,
  parseMediaPlaylist,
  resolveMediaPlaylist,
  decryptAes128,
  remuxToMp4,
  sequenceToIv,
  ensureDir,
  fileExists,
  sanitizeFileName,
  formatResolutionLabel
};