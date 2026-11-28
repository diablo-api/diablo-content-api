const express = require("express");
const cors = require("cors");
const fs = require("fs");
const path = require("path");
const { Readable } = require("stream");
const dns = require("dns");

// Some hosts have broken IPv6 routes; prefer IPv4 when resolving upstream hosts.
try { dns.setDefaultResultOrder("ipv4first"); } catch (_) {}

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());

// Load data.json
let data = {};
try {
  data = JSON.parse(fs.readFileSync(path.join(__dirname, "data.json"), "utf8"));
} catch (e) {
  console.error("Failed to load data.json:", e.message);
  process.exit(1);
}

// ———————————————— Helper : get random item ———————————————— //
function randomItem(arr) {
  if (!arr || arr.length === 0) return null;
  return arr[Math.floor(Math.random() * arr.length)];
}

// ———————————————— GET / ———————————————— //
app.get("/", (req, res) => {
  const mediaCounts = {};
  if (data.media && typeof data.media === "object") {
    for (const [key, val] of Object.entries(data.media)) {
      mediaCounts[key] = Array.isArray(val) ? val.length : 0;
    }
  }

  const quizCounts = {};
  if (data.quizzes && typeof data.quizzes === "object") {
    for (const [key, val] of Object.entries(data.quizzes)) {
      quizCounts[key] = Array.isArray(val) ? val.length : 0;
    }
  }

  res.json({
    status: "ok",
    name: "diablo-content-api",
    version: "1.0.0",
    media: mediaCounts,
    quizzes: quizCounts
  });
});

// ———————————————— GET /category ———————————————— //
app.get("/category", (req, res) => {
  const mediaCategories = [];
  if (data.media && typeof data.media === "object") {
    for (const [key, val] of Object.entries(data.media)) {
      mediaCategories.push({ name: key, type: "media", count: Array.isArray(val) ? val.length : 0 });
    }
  }

  const quizCategories = [];
  if (data.quizzes && typeof data.quizzes === "object") {
    for (const [key, val] of Object.entries(data.quizzes)) {
      quizCategories.push({ name: key, type: "quiz", count: Array.isArray(val) ? val.length : 0 });
    }
  }

  res.json({
    media: mediaCategories,
    quizzes: quizCategories
  });
});

// ———————————————— GET /category/count ———————————————— //
app.get("/category/count", (req, res) => {
  const counts = {};
  if (data.media && typeof data.media === "object") {
    for (const [key, val] of Object.entries(data.media)) {
      counts[key] = Array.isArray(val) ? val.length : 0;
    }
  }
  if (data.quizzes && typeof data.quizzes === "object") {
    for (const [key, val] of Object.entries(data.quizzes)) {
      counts[key] = Array.isArray(val) ? val.length : 0;
    }
  }
  res.json(counts);
});

// ———————————————— GET /media ———————————————— //
// Catbox blocks requests that don't look like a browser, so we send browser-like headers.
const UPSTREAM_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  "Referer": "https://catbox.moe/",
  "Accept": "image/*, video/*, */*"
};
const UPSTREAM_TIMEOUT_MS = 15000; // time to wait for upstream response headers
const MAX_ATTEMPTS = 3; // try up to 3 different random links if one fails

// MEDIA_MODE=proxy    (default) stream the file through this server; if every attempt fails,
//                     fall back to redirecting the client straight to the Catbox URL.
// MEDIA_MODE=redirect never proxy, always redirect the client to a random Catbox URL.
const MEDIA_MODE = (process.env.MEDIA_MODE || "proxy").toLowerCase();

// Node's fetch only says "fetch failed"; the real reason (ECONNRESET, UND_ERR_CONNECT_TIMEOUT,
// ENOTFOUND, ...) is hidden in err.cause.
function describeError(err) {
  if (err.name === "AbortError") return "timeout waiting for upstream";
  const c = err.cause;
  if (!c) return err.message;
  return `${err.message} [${c.code || c.name || "unknown"}${c.message ? ": " + c.message : ""}]`;
}

function pickRandomLinks(links, count) {
  const copy = [...new Set(links)];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy.slice(0, count);
}

app.get("/media", async (req, res) => {
  const name = req.query.name;
  if (!name || !data.media || !data.media[name]) {
    const available = data.media && typeof data.media === "object" ? Object.keys(data.media) : [];
    return res.status(404).json({
      error: "Category not found",
      message: `Media category "${name}" not found`,
      available
    });
  }

  const links = data.media[name];
  if (!Array.isArray(links) || links.length === 0) {
    return res.json({ data: null, message: "Empty" });
  }

  const candidates = pickRandomLinks(links, MAX_ATTEMPTS);
  const attempts = []; // for ?debug=1
  let lastError = "Unknown error";
  let lastStatus = 502;

  if (MEDIA_MODE === "redirect" && req.query.debug !== "1") {
    res.set("Cache-Control", "no-store");
    return res.redirect(302, candidates[0]);
  }

  for (const url of candidates) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);

    try {
      const headers = { ...UPSTREAM_HEADERS };
      // Forward Range so video seeking works
      if (req.headers.range) headers["Range"] = req.headers.range;

      const upstream = await fetch(url, {
        headers,
        redirect: "follow",
        signal: controller.signal
      });
      clearTimeout(timer); // headers received; don't kill the body stream

      if (!upstream.ok || !upstream.body) {
        lastStatus = upstream.status || 502;
        lastError = `Upstream returned ${upstream.status} for ${url}`;
        attempts.push({ url, error: `HTTP ${upstream.status}` });
        console.warn(lastError);
        try { await upstream.body?.cancel(); } catch (_) {}
        continue; // try another link
      }

      res.status(upstream.status); // 200 or 206
      res.set("Content-Type", upstream.headers.get("content-type") || "application/octet-stream");
      for (const h of ["content-length", "content-range", "accept-ranges"]) {
        const v = upstream.headers.get(h);
        if (v) res.set(h, v);
      }
      res.set("Cache-Control", "public, max-age=3600");

      // Node's fetch returns a Web ReadableStream (no .pipe), so convert it first.
      const stream = Readable.fromWeb(upstream.body);
      stream.on("error", () => res.destroy());
      res.on("close", () => {
        controller.abort();
        stream.destroy();
      });
      stream.pipe(res);
      return;
    } catch (err) {
      clearTimeout(timer);
      lastStatus = 502;
      lastError = `${describeError(err)} (${url})`;
      attempts.push({ url, error: describeError(err) });
      console.warn(lastError);
    }
  }

  // Proxy couldn't reach upstream (e.g. host IP blocked). Let the client try directly.
  if (req.query.debug !== "1") {
    res.set("Cache-Control", "no-store");
    return res.redirect(302, candidates[0]);
  }

  res.status(502).json({
    error: "Upstream error",
    message: `All ${candidates.length} attempt(s) failed. Last: ${lastError}`,
    upstreamStatus: lastStatus,
    attempts
  });
});

// ———————————————— GET /media/list ———————————————— //
// Returns the raw link list so the bot (which may reach Catbox fine) can download files itself.
app.get("/media/list", (req, res) => {
  const name = req.query.name;
  if (!name || !data.media || !Array.isArray(data.media[name])) {
    const available = data.media && typeof data.media === "object" ? Object.keys(data.media) : [];
    return res.status(404).json({
      error: "Category not found",
      message: `Media category "${name}" not found`,
      available
    });
  }
  res.set("Cache-Control", "public, max-age=300");
  res.json({ name, count: data.media[name].length, data: data.media[name] });
});

// ———————————————— GET /word ———————————————— //
// Random word for the word games (enword / bnword). These are top-level string arrays in data.json.
app.get("/word", (req, res) => {
  const name = req.query.name;
  const wordKeys = Object.keys(data).filter(
    (k) => Array.isArray(data[k]) && data[k].length > 0 && data[k].every((x) => typeof x === "string")
  );
  if (!name || !wordKeys.includes(name)) {
    return res.status(404).json({
      error: "Category not found",
      message: `Word list "${name}" not found`,
      available: wordKeys
    });
  }
  res.json({ data: randomItem(data[name]) });
});

// ———————————————— GET /quiz ———————————————— //
app.get("/quiz", (req, res) => {
  const name = req.query.name;
  if (!name || !data.quizzes || !data.quizzes[name]) {
    const available = data.quizzes && typeof data.quizzes === "object" ? Object.keys(data.quizzes) : [];
    return res.status(404).json({
      error: "Category not found",
      message: `Quiz category "${name}" not found`,
      available
    });
  }

  const quizzes = data.quizzes[name];
  if (!Array.isArray(quizzes) || quizzes.length === 0) {
    return res.json({ data: null, message: "Empty" });
  }

  const item = randomItem(quizzes);
  res.json({ data: item });
});

// ———————————————— GET /quiz/categories ———————————————— //
app.get("/quiz/categories", (req, res) => {
  const categories = data.quizzes && typeof data.quizzes === "object"
    ? Object.keys(data.quizzes).map((key) => ({
        name: key,
        count: Array.isArray(data.quizzes[key]) ? data.quizzes[key].length : 0
      }))
    : [];
  res.json({ categories });
});

// ———————————————— Start server ———————————————— //
app.listen(PORT, () => {
  console.log(`diablo-content-api running on port ${PORT}`);
});
