const http = require("http");
const fs = require("fs");
const path = require("path");

const root = __dirname;
const publicDir = path.join(root, "public");
const dataDir = path.join(root, "data");
const storePath = path.join(dataDir, "responses.json");
const port = Number(process.env.PORT || 3000);
const adminPassword = "0000";

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png"
};

function ensureStore() {
  if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
  if (!fs.existsSync(storePath)) {
    fs.writeFileSync(storePath, JSON.stringify({ nextUserNumber: 1, sessions: [] }, null, 2));
  }
}

function sanitizeStore(store) {
  let changed = false;
  store.sessions.forEach(session => {
    session.answers.forEach(answer => {
      if ("correctOption" in answer) {
        delete answer.correctOption;
        changed = true;
      }
      if ("isCorrect" in answer) {
        delete answer.isCorrect;
        changed = true;
      }
    });
  });
  return { store, changed };
}

function readStore() {
  ensureStore();
  const parsed = JSON.parse(fs.readFileSync(storePath, "utf8"));
  const { store, changed } = sanitizeStore(parsed);
  if (changed) writeStore(store);
  return store;
}

function writeStore(store) {
  fs.writeFileSync(storePath, JSON.stringify(store, null, 2));
}

function sendJson(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", chunk => {
      body += chunk;
      if (body.length > 1_000_000) {
        reject(new Error("Request body too large"));
        req.destroy();
      }
    });
    req.on("end", () => {
      if (!body) return resolve({});
      try {
        resolve(JSON.parse(body));
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
  });
}

function hasAdminAccess(req, url) {
  return url.searchParams.get("password") === adminPassword || req.headers["x-admin-password"] === adminPassword;
}

function escapeCsv(value) {
  const text = value == null ? "" : String(value);
  return `"${text.replace(/"/g, '""')}"`;
}

function storeToCsv(store) {
  const rows = [[
    "使用者編號",
    "名稱或班級",
    "開始時間",
    "完成時間",
    "題號",
    "主題",
    "題目",
    "填答答案",
    "作答時間"
  ]];

  store.sessions.forEach(session => {
    if (!session.answers.length) {
      rows.push([
        session.id,
        session.displayName,
        session.startedAt,
        session.completedAt || "",
        "",
        "",
        "",
        "",
        ""
      ]);
      return;
    }

    session.answers.forEach(answer => {
      rows.push([
        session.id,
        session.displayName,
        session.startedAt,
        session.completedAt || "",
        answer.questionId,
        answer.category,
        answer.prompt,
        answer.selectedLabel,
        answer.answeredAt
      ]);
    });
  });

  return `\uFEFF${rows.map(row => row.map(escapeCsv).join(",")).join("\r\n")}`;
}

function publicPath(urlPath) {
  const cleanPath = decodeURIComponent(urlPath);
  const filePath = cleanPath === "/" ? path.join(publicDir, "index.html") : path.join(publicDir, cleanPath);
  const normalized = path.normalize(filePath);
  if (!normalized.startsWith(publicDir)) return null;
  return normalized;
}

async function routeApi(req, res, url) {
  try {
    if (req.method === "POST" && url.pathname === "/api/session") {
      const body = await readBody(req);
      const store = readStore();
      const userNumber = store.nextUserNumber++;
      const session = {
        id: `KID-${String(userNumber).padStart(4, "0")}`,
        userNumber,
        displayName: body.displayName || "",
        startedAt: new Date().toISOString(),
        completedAt: null,
        answers: []
      };
      store.sessions.push(session);
      writeStore(store);
      return sendJson(res, 201, { id: session.id, userNumber: session.userNumber });
    }

    if (req.method === "POST" && url.pathname === "/api/answer") {
      const body = await readBody(req);
      const store = readStore();
      const session = store.sessions.find(item => item.id === body.sessionId);
      if (!session) return sendJson(res, 404, { error: "找不到使用者編號" });

      const existingIndex = session.answers.findIndex(answer => answer.questionId === body.questionId);
      const answer = {
        questionId: body.questionId,
        category: body.category,
        prompt: body.prompt,
        selected: body.selected,
        selectedLabel: body.selectedLabel,
        answeredAt: new Date().toISOString()
      };

      if (existingIndex >= 0) session.answers[existingIndex] = answer;
      else session.answers.push(answer);

      writeStore(store);
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === "POST" && url.pathname === "/api/complete") {
      const body = await readBody(req);
      const store = readStore();
      const session = store.sessions.find(item => item.id === body.sessionId);
      if (!session) return sendJson(res, 404, { error: "找不到使用者編號" });
      session.completedAt = new Date().toISOString();
      writeStore(store);
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === "DELETE" && url.pathname.startsWith("/api/session/")) {
      if (!hasAdminAccess(req, url)) return sendJson(res, 401, { error: "後台密碼錯誤" });
      const sessionId = decodeURIComponent(url.pathname.replace("/api/session/", ""));
      const store = readStore();
      const before = store.sessions.length;
      store.sessions = store.sessions.filter(session => session.id !== sessionId);
      if (store.sessions.length === before) return sendJson(res, 404, { error: "找不到紀錄" });
      writeStore(store);
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === "GET" && url.pathname === "/api/results") {
      if (!hasAdminAccess(req, url)) return sendJson(res, 401, { error: "後台密碼錯誤" });
      return sendJson(res, 200, readStore());
    }

    if (req.method === "GET" && url.pathname === "/api/results.csv") {
      if (!hasAdminAccess(req, url)) return sendJson(res, 401, { error: "後台密碼錯誤" });
      const csv = storeToCsv(readStore());
      const filename = `kindergarten-health-survey-${new Date().toISOString().slice(0, 10)}.csv`;
      res.writeHead(200, {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${filename}"`
      });
      res.end(csv);
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  } catch (error) {
    sendJson(res, 400, { error: error.message || "Bad request" });
  }
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

  if (url.pathname.startsWith("/api/")) {
    routeApi(req, res, url);
    return;
  }

  const filePath = publicPath(url.pathname);
  if (!filePath) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Forbidden");
    return;
  }

  fs.readFile(filePath, (error, content) => {
    if (error) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("找不到頁面");
      return;
    }
    const ext = path.extname(filePath);
    res.writeHead(200, { "Content-Type": mimeTypes[ext] || "application/octet-stream" });
    res.end(content);
  });
});

server.listen(port, () => {
  console.log(`幼兒健康圖像式問卷已啟動：http://localhost:${port}`);
});
