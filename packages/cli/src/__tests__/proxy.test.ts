import { describe, it, expect } from "vitest";
import http from "node:http";
import net from "node:net";
import zlib from "node:zlib";
import { rewriteCookieHeaders, startProxy } from "../proxy.js";
import { findFreePort } from "../port.js";
import { ProxyResponsePipeline } from "../pipeline.js";

describe("rewriteCookieHeaders", () => {
  it("should strip Domain attribute from Set-Cookie header", () => {
    const headers = {
      "set-cookie": [
        "session=123; Domain=example.com; Path=/; HttpOnly",
        "theme=dark; domain=sub.domain.org; Secure",
      ],
    };
    rewriteCookieHeaders(headers, true);
    expect(headers["set-cookie"]).toEqual([
      "session=123; Path=/; HttpOnly",
      "theme=dark; Secure",
    ]);
  });

  it("should strip Secure attribute when useHttps is false", () => {
    const headers = {
      "set-cookie": [
        "session=123; Secure; HttpOnly",
        "theme=dark; domain=example.com; Secure; SameSite=None",
      ],
    };
    rewriteCookieHeaders(headers, false);
    expect(headers["set-cookie"]).toEqual([
      "session=123; HttpOnly",
      "theme=dark; SameSite=None",
    ]);
  });

  it("should preserve Secure attribute when useHttps is true", () => {
    const headers = {
      "set-cookie": [
        "session=123; Secure; HttpOnly",
      ],
    };
    rewriteCookieHeaders(headers, true);
    expect(headers["set-cookie"]).toEqual([
      "session=123; Secure; HttpOnly",
    ]);
  });
});

describe("ProxyResponsePipeline SRI and Decompression", () => {
  const pipeline = new ProxyResponsePipeline();
  const options = { overlayScriptUrl: "/hoversource/overlay.js" };

  it("should strip integrity attributes from HTML", () => {
    const html = `
      <html>
        <head>
          <link rel="stylesheet" href="style.css" integrity="sha384-oqVuAfXRKap7fdgcCY5uykM6+R9GqQ8K/uxy9rx7HNQlGYl1kPzQho1wx4JwY8wC" crossorigin="anonymous">
          <script src="app.js" integrity="sha384-Gn5384xqQ1aoWXA+058RXPxPg6fy4IWvTNh0E263XmFcJlSAwiGgFAW/dAiS6JXm" crossorigin="anonymous"></script>
          <script src="unquoted.js" integrity=sha384-something crossorigin="anonymous"></script>
        </head>
        <body>
          <h1>Hello</h1>
        </body>
      </html>
    `;
    const transformed = pipeline.transform(Buffer.from(html, "utf-8"), "", options).toString("utf-8");

    expect(transformed).not.toContain("integrity");
    expect(transformed).toContain("/hoversource/overlay.js");
  });

  it("should decompress gzip content and strip integrity", () => {
    const html = `<html><body><script src="a.js" integrity="sha384-abc"></script></body></html>`;
    const compressed = zlib.gzipSync(Buffer.from(html, "utf-8"));
    const transformed = pipeline.transform(compressed, "gzip", options).toString("utf-8");

    expect(transformed).not.toContain("integrity");
    expect(transformed).toContain("/hoversource/overlay.js");
  });

  it("should decompress deflate content", () => {
    const html = `<html><body>test</body></html>`;
    const compressed = zlib.deflateSync(Buffer.from(html, "utf-8"));
    const transformed = pipeline.transform(compressed, "deflate", options).toString("utf-8");

    expect(transformed).toContain("test");
    expect(transformed).toContain("/hoversource/overlay.js");
  });

  it("should decompress brotli content", () => {
    const html = `<html><body>test</body></html>`;
    const compressed = zlib.brotliCompressSync(Buffer.from(html, "utf-8"));
    const transformed = pipeline.transform(compressed, "br", options).toString("utf-8");

    expect(transformed).toContain("test");
    expect(transformed).toContain("/hoversource/overlay.js");
  });
});

describe("startProxy WebSocket upgrade forwarding", () => {
  it("forwards proxyHead to client socket and client head to upstream socket without reflecting server frames", async () => {
    // Unmasked server-to-client WebSocket text frame carrying "SERVER_HEAD"
    const serverPayload = Buffer.from("SERVER_HEAD", "utf-8");
    const serverFrame = Buffer.concat([
      Buffer.from([0x81, serverPayload.length]),
      serverPayload,
    ]);

    // Client payload sent immediately with the HTTP upgrade request
    const clientHeadPayload = Buffer.from("CLIENT_HEAD", "utf-8");
    const upstreamReceived: Buffer[] = [];

    const upstreamServer = http.createServer((_req, res) => {
      res.writeHead(200);
      res.end("ok");
    });

    upstreamServer.on("upgrade", (_req, upstreamSocket, upstreamHead) => {
      if (upstreamHead.length > 0) {
        upstreamReceived.push(upstreamHead);
      }
      upstreamSocket.on("data", (chunk) => {
        upstreamReceived.push(chunk);
      });
      // Send 101 Switching Protocols + serverFrame in a single TCP write so Node delivers serverFrame as proxyHead
      const handshake =
        "HTTP/1.1 101 Switching Protocols\r\n" +
        "Upgrade: websocket\r\n" +
        "Connection: Upgrade\r\n" +
        "Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n\r\n";
      upstreamSocket.write(Buffer.concat([Buffer.from(handshake, "utf-8"), serverFrame]));
    });

    await new Promise<void>((resolve) => upstreamServer.listen(0, "127.0.0.1", resolve));
    const targetPort = (upstreamServer.address() as net.AddressInfo).port;
    const proxyPort = await findFreePort(35000);

    await startProxy({
      targetUrl: `http://127.0.0.1:${targetPort}`,
      proxyPort,
      companionPort: 7300,
      overlayScriptUrl: "/hoversource/hoversource-overlay.js",
    });

    const clientReceived = await new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = [];
      const clientSocket = net.createConnection({ host: "127.0.0.1", port: proxyPort }, () => {
        const upgradeReq =
          "GET / HTTP/1.1\r\n" +
          `Host: 127.0.0.1:${proxyPort}\r\n` +
          "Upgrade: websocket\r\n" +
          "Connection: Upgrade\r\n" +
          "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n" +
          "Sec-WebSocket-Version: 13\r\n\r\n";
        clientSocket.write(Buffer.concat([Buffer.from(upgradeReq, "utf-8"), clientHeadPayload]));
      });

      clientSocket.on("data", (chunk) => {
        chunks.push(chunk);
        const combined = Buffer.concat(chunks);
        if (combined.includes(serverPayload)) {
          clientSocket.end();
          resolve(combined);
        }
      });

      clientSocket.on("error", reject);
      setTimeout(() => {
        clientSocket.destroy();
        reject(new Error("Timed out waiting for proxied proxyHead on client socket"));
      }, 3000);
    });

    // Wait briefly for upstream socket to receive clientHeadPayload
    await new Promise((resolve) => setTimeout(resolve, 100));

    const upstreamCombined = Buffer.concat(upstreamReceived);

    expect(clientReceived.includes(serverPayload)).toBe(true);
    expect(upstreamCombined.includes(clientHeadPayload)).toBe(true);
    expect(upstreamCombined.includes(serverPayload)).toBe(false);

    upstreamServer.close();
  });
});
