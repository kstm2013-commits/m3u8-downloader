const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const {
  parseMasterPlaylist,
  selectHighestQualityVariant,
  parseMediaPlaylist,
  decryptAes128,
  sequenceToIv
} = require("../downloader/lib/hls");

test("parseMasterPlaylist selects highest resolution variant", () => {
  const playlist = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360
low/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1920x1080
high/index.m3u8
`;
  const variants = parseMasterPlaylist(playlist, "https://example.com/root/master.m3u8");
  const selected = selectHighestQualityVariant(variants);
  assert.equal(selected.url, "https://example.com/root/high/index.m3u8");
});

test("parseMediaPlaylist resolves segments and key urls", () => {
  const playlist = `#EXTM3U
#EXT-X-MEDIA-SEQUENCE:5
#EXT-X-KEY:METHOD=AES-128,URI="enc.key"
#EXTINF:10,
0001.ts
#EXTINF:10,
0002.ts
`;
  const segments = parseMediaPlaylist(playlist, "https://example.com/live/index.m3u8");
  assert.equal(segments.length, 2);
  assert.equal(segments[0].url, "https://example.com/live/0001.ts");
  assert.equal(segments[0].key.uri, "https://example.com/live/enc.key");
  assert.equal(segments[0].sequence, 5);
});

test("decryptAes128 decrypts expected payload", () => {
  const key = crypto.randomBytes(16);
  const iv = sequenceToIv(9);
  const plain = Buffer.from("0123456789ABCDEF0123456789ABCDEF");
  const cipher = crypto.createCipheriv("aes-128-cbc", key, iv);
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
  const decrypted = decryptAes128(encrypted, key, iv);
  assert.deepEqual(decrypted, plain);
});