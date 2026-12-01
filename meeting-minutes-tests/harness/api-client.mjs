// 隔离数据目录下调用生产前缀路由 handler 的 HTTP 桩；不启动真实服务器、不连外部服务。
import { Readable } from "node:stream";

export function findPrefixRoute(routes) {
  return routes.find((item) => item.kind === "prefix" && item.path === "/tidywork-api");
}

export async function request(route, method, path, body, options = {}) {
  const chunks = [];
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body), "utf8")]);
  req.method = method;
  req.url = path;

  return new Promise((resolve, reject) => {
    const listeners = {};
    const res = {
      status: 0,
      statusCode: 0,
      headers: null,
      on(name, fn) { (listeners[name] ||= []).push(fn); },
      writeHead(status, headers) {
        this.status = status;
        this.statusCode = status;
        this.headers = headers || {};
      },
      write(chunk) { chunks.push(Buffer.from(chunk)); },
      end(chunk) {
        if (chunk !== undefined) chunks.push(Buffer.from(chunk));
        for (const fn of listeners.finish || []) fn();
        const raw = Buffer.concat(chunks);
        let parsed = null;
        const text = raw.toString("utf8");
        if (options.binary) {
          parsed = raw;
        } else {
          try { parsed = JSON.parse(text); } catch { parsed = text; }
        }
        resolve({ status: this.status || this.statusCode, headers: this.headers || {}, body: parsed, raw: text });
      },
    };
    route.handler(req, res).catch(reject);
  });
}

/** 构造上传接口请求体：{ meeting_id, filename, data_base64 } */
export function uploadBody(meetingId, filename, base64) {
  return { meeting_id: meetingId, filename, data_base64: base64 };
}
