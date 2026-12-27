"use strict";

const express = require("express");
const path = require("path");
const fs = require("fs/promises");
const dns = require("dns").promises;
const net = require("net");
const crypto = require("crypto");
const { chromium } = require("playwright");

const app = express();
const PORT = Number(process.env.PORT || 3000);
const ADMIN_TOKEN = process.env.ADMIN_TOKEN;
const DATA_DIR = process.env.DATA_DIR || "/var/data";
const DATA_FILE = path.join(DATA_DIR, "tasks.json");
const MAX_TASKS = 5;
const MIN_REFRESH_SECONDS = 60;
const MIN_SCROLL_SECONDS = 5;

if (!ADMIN_TOKEN || ADMIN_TOKEN.length < 20) {
  console.error("Set ADMIN_TOKEN to a random secret of at least 20 characters.");
  process.exit(1);
}

app.use(express.json({ limit: "20kb" }));
app.use(express.static(path.join(__dirname, "public")));

let tasks = [];
let browser;
const runners = new Map();
const logs = [];

function log(message) {
  logs.unshift({ time: new Date().toISOString(), message });
  if (logs.length > 60) logs.length = 60;
  console.log(message);
}

function isPrivateIPv4(ip) {
  const p = ip.split(".").map(Number);
  if (p.length !== 4 || p.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  return p[0] === 10 || p[0] === 127 || p[0] === 0 ||
    (p[0] === 169 && p[1] === 254) ||
    (p[0] === 172 && p[1] >= 16 && p[1] <= 31) ||
    (p[0] === 192 && p[1] === 168) ||
    (p[0] === 100 && p[1] >= 64 && p[1] <= 127) ||
    p[0] >= 224;
}

function isPrivateIPv6(ip) {
  const s = ip.toLowerCase();
  return s === "::1" || s === "::" || s.startsWith("fc") ||
    s.startsWith("fd") || s.startsWith("fe80:") ||
    s.startsWith("::ffff:127.") || s.startsWith("::ffff:10.") ||
    s.startsWith("::ffff:192.168.");
}

async function validatePublicUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { throw new Error("Enter a valid URL."); }
  if (!["http:", "https:"].includes(u.protocol)) throw new Error("Only HTTP and HTTPS URLs are allowed.");
  if (u.username || u.password) throw new Error("URLs containing usernames or passwords are not allowed.");
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) {
    throw new Error("Local and private network addresses are blocked.");
  }
  if (net.isIP(host)) {
    const privateIp = net.isIPv4(host) ? isPrivateIPv4(host) : isPrivateIPv6(host);
    if (privateIp) throw new Error("Private network addresses are blocked.");
  } else {
    let records;
    try { records = await dns.lookup(host, { all: true }); }
    catch { throw new Error("The website hostname could not be resolved."); }
    if (!records.length || records.some(r => net.isIPv4(r.address) ? isPrivateIPv4(r.address) : isPrivateIPv6(r.address))) {
      throw new Error("Private or restricted network destinations are blocked.");
    }
  }
  return u.href;
}

async function saveTasks() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  const tmp = DATA_FILE + ".tmp";
  await fs.writeFile(tmp, JSON.stringify(tasks, null, 2), "utf8");
  await fs.rename(tmp, DATA_FILE);
}

async function loadTasks() {
  try {
    const data = JSON.parse(await fs.readFile(DATA_FILE, "utf8"));
    tasks = Array.isArray(data) ? data.slice(0, MAX_TASKS) : [];
  } catch (e) {
    if (e.code !== "ENOENT") log("Could not read saved tasks: " + e.message);
    tasks = [];
  }
}

function publicTask(t) {
  return {
    id: t.id, url: t.url, name: t.name, enabled: t.enabled,
    refreshSeconds: t.refreshSeconds, autoScroll: t.autoScroll,
    scrollPixels: t.scrollPixels, scrollSeconds: t.scrollSeconds,
    scrollDirection: t.scrollDirection, status: t.status || "stopped",
    lastRun: t.lastRun || null, lastError: t.lastError || null,
    createdAt: t.createdAt
  };
}

async function newPageFor(task) {
  const context = await browser.newContext({
    viewport: { width: 1365, height: 900 },
    userAgent: "AutoWebsiteController/1.0 (user-directed browser automation)"
  });
  const page = await context.newPage();
  page.setDefaultNavigationTimeout(45000);
  page.setDefaultTimeout(15000);

  // Re-check every navigation/request to reduce SSRF and private-network access.
  await page.route("**/*", async route => {
    try {
      await validatePublicUrl(route.request().url());
      await route.continue();
    } catch {
      await route.abort("blockedbyclient");
    }
  });
  return { page, context };
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function runTask(task) {
  if (runners.has(task.id) || !task.enabled) return;
  const controller = { stopped: false, page: null, context: null };
  runners.set(task.id, controller);

  try {
    const opened = await newPageFor(task);
    controller.page = opened.page;
    controller.context = opened.context;

    await controller.page.goto(task.url, { waitUntil: "domcontentloaded" });
    task.status = "running";
    task.lastError = null;
    task.lastRun = new Date().toISOString();
    await saveTasks();
    log("Opened " + task.url + " [" + task.id + "]");

    let lastRefresh = Date.now();

    while (!controller.stopped && task.enabled) {
      if (task.autoScroll) {
        try {
          const amount = task.scrollDirection === "up" ? -task.scrollPixels : task.scrollPixels;
          await controller.page.evaluate(delta => window.scrollBy({ top: delta, left: 0, behavior: "smooth" }), amount);
        } catch (e) {
          task.lastError = "Scroll unavailable: " + e.message.slice(0, 180);
        }
      }

      if (Date.now() - lastRefresh >= task.refreshSeconds * 1000) {
        await controller.page.reload({ waitUntil: "domcontentloaded" });
        lastRefresh = Date.now();
        task.lastRun = new Date().toISOString();
        await saveTasks();
        log("Refreshed " + task.url + " [" + task.id + "]");
      }

      const delay = task.autoScroll ? task.scrollSeconds * 1000 : 1000;
      const end = Date.now() + delay;
      while (!controller.stopped && task.enabled && Date.now() < end) {
        await sleep(Math.min(500, end - Date.now()));
      }
    }
  } catch (e) {
    task.status = "error";
    task.lastError = String(e.message || e).slice(0, 240);
    log("Task error [" + task.id + "]: " + task.lastError);
  } finally {
    try { if (controller.context) await controller.context.close(); } catch {}
    runners.delete(task.id);
    if (!task.enabled) task.status = "stopped";
    await saveTasks().catch(() => {});
  }
}

function stopRunner(id) {
  const runner = runners.get(id);
  if (runner) runner.stopped = true;
}

function resumeEnabledTasks() {
  for (const task of tasks) if (task.enabled) runTask(task);
}

function auth(req, res, next) {
  const token = req.headers.authorization || "";
  if (token !== "Bearer " + ADMIN_TOKEN) return res.status(401).json({ error: "Unauthorized. Check your dashboard token." });
  next();
}

app.get("/api/health", (req, res) => res.json({
  ok: true,
  service: "Auto Website Controller",
  browserReady: !!browser,
  privateNetwork: "external-setup-required",
  note: "Private networking must be configured in the cloud provider console; this app does not create a VPN tunnel."
}));

app.use("/api", auth);

app.get("/api/tasks", (req, res) => res.json({ tasks: tasks.map(publicTask), logs }));

app.post("/api/tasks", async (req, res) => {
  try {
    if (tasks.length >= MAX_TASKS) return res.status(400).json({ error: "Maximum 5 tasks allowed." });
    const url = await validatePublicUrl(String(req.body.url || ""));
    const refreshSeconds = Number(req.body.refreshSeconds || 60);
    const scrollSeconds = Number(req.body.scrollSeconds || 5);
    const scrollPixels = Number(req.body.scrollPixels || 300);
    if (!Number.isFinite(refreshSeconds) || refreshSeconds < MIN_REFRESH_SECONDS || refreshSeconds > 86400)
      return res.status(400).json({ error: "Refresh interval must be 60–86400 seconds." });
    if (!Number.isFinite(scrollSeconds) || scrollSeconds < MIN_SCROLL_SECONDS || scrollSeconds > 3600)
      return res.status(400).json({ error: "Scroll interval must be 5–3600 seconds." });
    if (!Number.isFinite(scrollPixels) || scrollPixels < 50 || scrollPixels > 1500)
      return res.status(400).json({ error: "Scroll distance must be 50–1500 pixels." });

    const task = {
      id: crypto.randomUUID().slice(0, 8),
      url, name: new URL(url).hostname,
      enabled: false,
      refreshSeconds, autoScroll: !!req.body.autoScroll,
      scrollPixels, scrollSeconds,
      scrollDirection: req.body.scrollDirection === "up" ? "up" : "down",
      status: "stopped", lastRun: null, lastError: null,
      createdAt: new Date().toISOString()
    };
    tasks.push(task);
    await saveTasks();
    res.status(201).json({ task: publicTask(task) });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

app.post("/api/tasks/:id/start", async (req, res) => {
  const task = tasks.find(t => t.id === req.params.id);
  if (!task) return res.status(404).json({ error: "Task not found." });
  task.enabled = true;
  task.status = "starting";
  task.lastError = null;
  await saveTasks();
  runTask(task);
  res.json({ task: publicTask(task) });
});

app.post("/api/tasks/:id/stop", async (req, res) => {
  const task = tasks.find(t => t.id === req.params.id);
  if (!task) return res.status(404).json({ error: "Task not found." });
  task.enabled = false;
  task.status = "stopping";
  stopRunner(task.id);
  await saveTasks();
  res.json({ task: publicTask(task) });
});

app.delete("/api/tasks/:id", async (req, res) => {
  const index = tasks.findIndex(t => t.id === req.params.id);
  if (index < 0) return res.status(404).json({ error: "Task not found." });
  tasks[index].enabled = false;
  stopRunner(tasks[index].id);
  tasks.splice(index, 1);
  await saveTasks();
  res.json({ ok: true });
});

app.get("*", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

async function main() {
  await loadTasks();
  browser = await chromium.launch({
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"]
  });
  app.listen(PORT, "0.0.0.0", () => {
    log("Server listening on port " + PORT);
    resumeEnabledTasks();
  });
}

async function shutdown() {
  log("Shutting down...");
  for (const task of tasks) { task.enabled = false; stopRunner(task.id); }
  await saveTasks().catch(() => {});
  if (browser) await browser.close().catch(() => {});
  process.exit(0);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

main().catch(e => { console.error(e); process.exit(1); });
