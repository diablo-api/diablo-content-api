const express = require("express");
const cors = require("cors");
const fs = require("fs");
const path = require("path");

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

  const url = randomItem(links);

  try {
    const upstream = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; diablo-content-api/1.0)"
      },
      redirect: "follow"
    });

    if (!upstream.ok) {
      return res.status(upstream.status).json({
        error: "Upstream error",
        message: `Upstream returned ${upstream.status}`
      });
    }

    const contentType = upstream.headers.get("content-type") || "application/octet-stream";
    res.set("Content-Type", contentType);
    res.set("Cache-Control", "public, max-age=3600");

    const body = upstream.body;
    if (body) {
      body.pipe(res);
    } else {
      const buffer = await upstream.arrayBuffer();
      res.send(Buffer.from(buffer));
    }
  } catch (err) {
    res.status(502).json({
      error: "Proxy error",
      message: err.message
    });
  }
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
