# Auto Website Controller Pro

Cloud-hosted website navigation, refresh and scrolling using Node.js, Express, Playwright and Chromium.

## Deploy to a compatible cloud host

1. Upload this project to a private GitHub repository.
2. In your cloud provider, create a Docker-based Node.js service and connect the repository. Use the included Dockerfile.
3. If your provider supports Blueprint-style deployment, review `render.yaml`; otherwise configure the environment variables manually.
4. In the Render service Environment page, find `ADMIN_TOKEN`. Render generates it automatically. Keep it secret.
5. Open the service URL, enter the HTTPS service URL and `ADMIN_TOKEN`, then connect.

If deploying manually, choose Docker runtime, set `ADMIN_TOKEN` to a long random secret (at least 20 characters), set `DATA_DIR=/var/data`, and attach a persistent disk mounted at `/var/data`.

## What it does

- Keeps task definitions in `/var/data/tasks.json`.
- Reopens enabled tasks after a server restart.
- Runs a headless Chromium page per active task.
- Navigates to the URL, scrolls, and refreshes on the selected schedule.
- Dashboard syncs task status every 10 seconds.

## Limits and important notes

- A continuously running cloud browser needs an always-on Render instance. Free instances may sleep and cannot guarantee 24/7 execution.
- The Blueprint uses Render's `starter` plan and a persistent disk. Check current Render pricing before deploying.
- Refresh interval minimum: 60 seconds. Scroll interval minimum: 5 seconds. Maximum 5 tasks.
- The app blocks localhost/private network destinations to reduce SSRF risk.
- This is browser navigation/scroll/refresh automation, not a tool for bypassing logins, CAPTCHAs, paywalls, or site protections.
- Sites can block automated browsers, require login, or restrict automated access. Respect each site's terms and rate limits.
- Render deployments/restarts interrupt a live page briefly; enabled tasks are resumed after startup. A page session is not guaranteed to survive a restart.
- The admin token grants full control of your tasks. Do not share it or commit it to GitHub.


## Private network panel (added)

- The dashboard now includes a Private Network information panel and a link to the Altare console.
- This panel is informational only. It does **not** install WireGuard, create a VPN server, provide VPN exit locations, rotate IPs, or configure proxies.
- If Altare offers a supported private mesh/network feature for your account, configure it in the Altare console and follow Altare's current documentation and terms.
- Root and Shizuku cannot be detected or controlled from this browser dashboard. That requires a separately developed Android application with explicit user permission.
- Do not use private networking or proxy services to evade website blocks or access restrictions.
