const crypto = require("node:crypto");

function encodeWebSocketFrame(payload) {
  const message = Buffer.from(payload);
  const length = message.length;
  if (length < 126) {
    return Buffer.concat([Buffer.from([0x81, length]), message]);
  }
  if (length < 65536) {
    const header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(length, 2);
    return Buffer.concat([header, message]);
  }
  const header = Buffer.alloc(10);
  header[0] = 0x81;
  header[1] = 127;
  header.writeBigUInt64BE(BigInt(length), 2);
  return Buffer.concat([header, message]);
}

class WebSocketHub {
  constructor() {
    this.clients = new Set();
  }

  handleUpgrade(request, socket) {
    const key = request.headers["sec-websocket-key"];
    if (!key) {
      socket.destroy();
      return;
    }
    const accept = crypto
      .createHash("sha1")
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`, "binary")
      .digest("base64");
    socket.write([
      "HTTP/1.1 101 Switching Protocols",
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Accept: ${accept}`,
      "\r\n"
    ].join("\r\n"));
    socket.on("close", () => this.clients.delete(socket));
    socket.on("error", () => this.clients.delete(socket));
    socket.on("data", (buffer) => {
      if ((buffer[0] & 0x0f) === 0x8) {
        this.clients.delete(socket);
        socket.end();
      }
    });
    this.clients.add(socket);
  }

  broadcast(type, payload) {
    if (this.clients.size === 0) {
      return;
    }

    const frame = encodeWebSocketFrame(JSON.stringify({ type, payload }));
    for (const client of this.clients) {
      if (client.destroyed) {
        this.clients.delete(client);
        continue;
      }
      client.write(frame);
    }
  }
}

module.exports = { WebSocketHub };