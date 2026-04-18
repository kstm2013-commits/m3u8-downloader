#!/usr/bin/env node

const path = require("node:path");
const fs = require("node:fs/promises");
const {
  fetchBuffer,
  resolveMediaPlaylist,
  decryptAes128,
  remuxToMp4,
  sequenceToIv,
  ensureDir,
  sanitizeFileName,
  formatResolutionLabel
} = require("../downloader/lib/hls");

function parseArgs(argv) {
  const options = {
    url: "",
    outputDir: path.resolve(process.cwd(), "downloads"),
    fileName: "output",
    maxSegments: 0,
    skipMp4: false
  };

  for (let index = 2; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = argv[index + 1];

    if (arg === "--url" && next) {
      options.url = next;
      index += 1;
      continue;
    }

    if (arg === "--output-dir" && next) {
      options.outputDir = path.resolve(process.cwd(), next);
      index += 1;
      continue;
    }

    if (arg === "--file-name" && next) {
      options.fileName = next;
      index += 1;
      continue;
    }

    if (arg === "--max-segments" && next) {
      options.maxSegments = Number.parseInt(next, 10) || 0;
      index += 1;
      continue;
    }

    if (arg === "--skip-mp4") {
      options.skipMp4 = true;
      continue;
    }
  }

  if (!options.url) {
    throw new Error("Missing required --url argument");
  }

  return options;
}

async function main() {
  const options = parseArgs(process.argv);
  await ensureDir(options.outputDir);

  const { playlistUrl, segments } = await resolveMediaPlaylist(options.url);
  const selectedSegments = options.maxSegments > 0 ? segments.slice(0, options.maxSegments) : segments;

  if (selectedSegments.length === 0) {
    throw new Error("No segments found in playlist");
  }

  console.log(`Playlist parsed from ${playlistUrl}. Total segments: ${segments.length}. Downloading: ${selectedSegments.length}`);

  const keyCache = new Map();
  const outputTsPath = path.join(options.outputDir, `${options.fileName}.ts`);
  await fs.writeFile(outputTsPath, Buffer.alloc(0));

  for (let index = 0; index < selectedSegments.length; index += 1) {
    const segment = selectedSegments[index];
    let data = await fetchBuffer(segment.url);

    if (segment.key?.method === "AES-128") {
      if (!keyCache.has(segment.key.uri)) {
        keyCache.set(segment.key.uri, await fetchBuffer(segment.key.uri));
      }

      const key = keyCache.get(segment.key.uri);
      const iv = segment.key.iv || sequenceToIv(segment.sequence);
      data = decryptAes128(data, key, iv);
    }

    await fs.appendFile(outputTsPath, data);
    console.log(`[${index + 1}/${selectedSegments.length}] ${segment.url}`);
  }

  console.log(`TS output written to: ${outputTsPath}`);

  if (!options.skipMp4) {
    const outputMp4Path = path.join(options.outputDir, `${options.fileName}.mp4`);
    try {
      await remuxToMp4(outputTsPath, outputMp4Path);
      console.log(`MP4 output written to: ${outputMp4Path}`);
    } catch (error) {
      console.warn(`Skipping MP4 output: ${error.message}`);
    }
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});