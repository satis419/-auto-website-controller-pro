const $ = id => document.getElementById(id);
let base = "";
let token = "";
let toastTimer;

function notify(message) {
  const el = $("toast");
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2800);
}

function getBase() {
  const raw = $("serverUrl").value.trim().replace(/\/+$/, "");
  if (!/^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(raw)) throw new Error("Enter your HTTPS Render service URL.");
  return raw;
}

async function api(path, options = {}) {
  const response = await fetch(base + path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      "Authorization": "Bearer " + token,
      ...(options.headers || {})
    }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Server request failed.");
  return data;
}

$("connectBtn").addEventListener("click", async () => {
  try {
    base = getBase();
    token = $("token").value.trim();
    if (!token) throw new Error("Enter your admin token.");
    const r = await fetch(base + "/api/health");
    if (!r.ok) throw new Error("Server is not reachable.");
    const health = await r.json();
    $("meshStatus").textContent = health.privateNetwork === "external-setup-required" ? "EXTERNAL SETUP REQUIRED" : "NOT CONFIGURED";
    await api("/api/tasks");
    $("connection").textContent = "CONNECTED";
    $("connection").className = "pill running";
    notify("Dashboard connected.");
    await sync();
  } catch (e) {
    $("connection").textContent = "CONNECTION FAILED";
    $("connection").className = "pill error";
    notify(e.message);
  }
});

$("taskForm").addEventListener("submit", async e => {
  e.preventDefault();
  if (!base || !token) return notify("Connect to your Render server first.");
  try {
    const result = await api("/api/tasks", {
      method: "POST",
      body: JSON.stringify({
        url: $("url").value,
        refreshSeconds: Number($("refresh").value),
        scrollSeconds: Number($("scrollTime").value),
        scrollPixels: Number($("pixels").value),
        scrollDirection: $("direction").value,
        autoScroll: $("autoScroll").checked
      })
    });
    notify("Task created. Press Start to run it.");
    $("url").value = "";
    await sync();
  } catch (e) { notify(e.message); }
});

async function taskAction(id, action) {
  try {
    if (action === "delete") {
      if (!confirm("Delete this automation task?")) return;
      await api("/api/tasks/" + id, { method: "DELETE" });
    } else {
      await api("/api/tasks/" + id + "/" + action, { method: "POST", body: "{}" });
    }
    await sync();
    notify("Task updated.");
  } catch (e) { notify(e.message); }
}

function safeText(value) {
  return String(value ?? "").replace(/[&<>"']/g, c => ({
    "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"
  }[c]));
}

async function sync() {
  if (!base || !token) return;
  try {
    const data = await api("/api/tasks");
    $("tasks").innerHTML = data.tasks.length ? data.tasks.map(t => `
      <article class="task">
        <div class="task-head">
          <div><h4>${safeText(t.name)}</h4><div class="task-url">${safeText(t.url)}</div></div>
          <span class="pill ${t.status === "running" ? "running" : t.status === "error" ? "error" : "muted"}">${safeText(t.status.toUpperCase())}</span>
        </div>
        <div class="task-meta">Refresh: ${t.refreshSeconds}s · Scroll: ${t.autoScroll ? t.scrollSeconds + "s / " + t.scrollPixels + "px" : "OFF"}${t.lastError ? "<br>Error: " + safeText(t.lastError) : ""}</div>
        <div class="actions">
          <button class="start" onclick="taskAction('${t.id}','start')">▶ Start</button>
          <button class="stop" onclick="taskAction('${t.id}','stop')">■ Stop</button>
          <button class="delete" onclick="taskAction('${t.id}','delete')">Delete</button>
        </div>
      </article>`).join("") : '<div class="empty">No tasks yet. Create your first automation above.</div>';
    $("logs").innerHTML = data.logs.length ? data.logs.map(l =>
      `<div class="log"><time>${new Date(l.time).toLocaleString()}</time>${safeText(l.message)}</div>`
    ).join("") : '<p class="empty">No activity yet.</p>';
  } catch (e) {
    $("connection").textContent = "CONNECTION LOST";
    $("connection").className = "pill error";
  }
}
$("refreshBtn").addEventListener("click", sync);
setInterval(sync, 10000);
