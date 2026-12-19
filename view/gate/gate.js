(() => {
	const BUILTIN_ID = "cog-gate-builtin";
	const TOKEN_KEY = "cogGateToken";
	const GATE_PORT_FIRST = 35816;
	const GATE_PORT_LAST = 35825;
	const statusEl = document.getElementById("status");
	const grid = document.getElementById("grid");
	const sortEl = document.getElementById("sort");
	const hideEl = document.getElementById("respect-hide");
	const showInactiveTimersEl = document.getElementById("show-inactive-timers");
	const fadeEl = document.getElementById("fade-from-hidden");
	const limiterEl = document.getElementById("show-limiter");

	let gears = [];
	let ws;
	/** One session-only retry after bad_auth with a stale token. */
	let authRetryUsed = false;
	let connectPort = Number(location.port) || GATE_PORT_FIRST;
	/** Port that last completed welcome — prefer it on drop instead of walking the range. */
	let stickyPort = connectPort;
	let samePortMisses = 0;
	let reconnectTimer = 0;
	/** True after rejected/blocked until a welcome clears it. */
	let blockedInSession = false;
	/** Last HTTP probe that found a listen + session inject. */
	let sessionSeen = !!sessionSecret();
	let reloadArmed = false;
	const RECONNECT_FAST_MS = 1500;
	/** Slower while blocked or with no listen — still picks up Unblock / new Gate. */
	const RECONNECT_SLOW_MS = 4000;

	function reconnectDelayMs() {
		if (blockedInSession || !sessionSeen) {
			return RECONNECT_SLOW_MS;
		}
		return RECONNECT_FAST_MS;
	}

	function setStatus(text) {
		statusEl.textContent = text;
	}

	function sessionSecret() {
		return typeof window.__COG_GATE_SESSION__ === "string" ? window.__COG_GATE_SESSION__ : "";
	}

	function clearStoredToken() {
		try {
			localStorage.removeItem(TOKEN_KEY);
		} catch (_) {}
	}

	function readStoredToken() {
		try {
			return localStorage.getItem(TOKEN_KEY) || "";
		} catch (_) {
			return "";
		}
	}

	function forceRefresh(reason) {
		if (reloadArmed) {
			return;
		}
		reloadArmed = true;
		setStatus(reason || "Session changed — refreshing…");
		setTimeout(() => {
			location.reload();
		}, 400);
	}

	function extractSessionFromHtml(html) {
		const m = String(html || "").match(/window\.__COG_GATE_SESSION__\s*=\s*"([0-9a-fA-F]+)"/);
		return m ? m[1] : "";
	}

	function mixHex(fillColor) {
		const raw = String(fillColor || "").trim();
		const m = raw.match(/^#?([0-9a-fA-F]{6})$/);
		if (!m) {
			return raw || "#622f00";
		}
		const n = parseInt(m[1], 16);
		const r = (n >> 16) & 255;
		const g = (n >> 8) & 255;
		const b = n & 255;
		const dark = (c) => Math.round(c * 0.5);
		return `#${[dark(r), dark(g), dark(b)].map((c) => c.toString(16).padStart(2, "0")).join("")}`;
	}

	async function probePort(port) {
		const host = location.hostname || "127.0.0.1";
		const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
		const timer = setTimeout(() => {
			if (ctrl) {
				ctrl.abort();
			}
		}, 800);
		try {
			const res = await fetch(`http://${host}:${port}/`, {
				cache: "no-store",
				signal: ctrl ? ctrl.signal : undefined
			});
			if (!res.ok) {
				return { ok: false, port };
			}
			const html = await res.text();
			const session = extractSessionFromHtml(html);
			return { ok: true, port, session };
		} catch (_) {
			return { ok: false, port };
		} finally {
			clearTimeout(timer);
		}
	}

	async function detectSession(preferredPort) {
		const start = Number(preferredPort) || stickyPort || connectPort || GATE_PORT_FIRST;
		const order = [];
		const pushUnique = (p) => {
			const n = Number(p);
			if (!Number.isFinite(n) || n < GATE_PORT_FIRST || n > GATE_PORT_LAST) {
				return;
			}
			if (!order.includes(n)) {
				order.push(n);
			}
		};
		pushUnique(start);
		pushUnique(stickyPort);
		pushUnique(connectPort);
		pushUnique(Number(location.port));
		for (let p = GATE_PORT_FIRST; p <= GATE_PORT_LAST; p += 1) {
			pushUnique(p);
		}
		// Prefer the sticky/page port first; if that misses, probe the rest in parallel so a
		// newly placed Gate (often mid-band) is found quickly while the editor is still open.
		const preferred = await probePort(order[0]);
		if (preferred.ok) {
			return preferred;
		}
		const rest = order.slice(1);
		if (!rest.length) {
			return { ok: false };
		}
		const results = await Promise.all(rest.map((port) => probePort(port)));
		for (const hit of results) {
			if (hit.ok) {
				return hit;
			}
		}
		return { ok: false };
	}

	function sendHello(socket, { token = "", withSession = true } = {}) {
		const payload = {
			v: 1,
			type: "hello",
			name: "COG Gate",
			token: token || "",
			clientId: BUILTIN_ID
		};
		if (withSession) {
			const session = sessionSecret();
			if (session) {
				payload.session = session;
			}
		}
		socket.send(JSON.stringify(payload));
	}

	/** Same rules as overlay parseHideAt (Groups / gears). */
	function parseHideAt(raw, kind) {
		const text = String(raw || "").trim();
		const match = text.match(/^([<>])\s*([0-9]*\.?[0-9]+)\s*(%?)\s*$/);
		if (!match) {
			return null;
		}
		let threshold = Number(match[2]);
		if (!Number.isFinite(threshold) || threshold < 0) {
			return null;
		}
		const t = String(kind || "").toLowerCase();
		const absolute = t === "count" || t === "timer";
		const hadPercent = match[3] === "%";
		if (absolute && !hadPercent) {
			return { op: match[1], threshold, unit: "absolute" };
		}
		if (hadPercent) {
			threshold /= 100;
		}
		if (threshold > 1) {
			return null;
		}
		return { op: match[1], threshold, unit: "ratio" };
	}

	function isHiddenByHideAt(gear) {
		const rule = parseHideAt(gear.hideAt, gear.kind);
		if (!rule) {
			return false;
		}
		const v = Number(gear.value) || 0;
		const m = Number(gear.maximum) || 0;
		if (gear.kind === "count") {
			return rule.op === "<" ? v < rule.threshold : v > rule.threshold;
		}
		if (gear.kind === "timer") {
			return rule.op === "<" ? v < rule.threshold : v > rule.threshold;
		}
		const ratio = m > 0 ? v / m : 0;
		return rule.op === "<" ? ratio < rule.threshold : ratio > rule.threshold;
	}

	/** Opacity 0..1 — mirrors overlay hideAtRevealProgress (Groups Fill from Hidden alpha). */
	function hideAtRevealProgress(rule, amount, maximum) {
		const t = rule.threshold;
		const r = Math.max(0, Number(amount) || 0);
		const absolute = rule.unit === "absolute";
		if (rule.op === ">") {
			if (r > t) {
				return 0;
			}
			if (t <= 0) {
				return r > 0 ? 0 : 1;
			}
			return Math.max(0, Math.min(1, (t - r) / t));
		}
		if (r < t) {
			return 0;
		}
		if (absolute) {
			const max = Number(maximum);
			if (Number.isFinite(max) && max > t) {
				return Math.max(0, Math.min(1, (r - t) / (max - t)));
			}
			return 1;
		}
		if (t >= 1) {
			return r < 1 ? 0 : 1;
		}
		return Math.max(0, Math.min(1, (r - t) / (1 - t)));
	}

	function fadeAmount(gear) {
		const rule = parseHideAt(gear.hideAt, gear.kind);
		if (!rule || gear.kind === "count") {
			return 1;
		}
		const v = Number(gear.value) || 0;
		const m = Number(gear.maximum) || 0;
		if (gear.kind === "timer" && rule.unit === "absolute") {
			return hideAtRevealProgress(rule, v, m);
		}
		const ratio = m > 0 ? v / m : 0;
		return hideAtRevealProgress(rule, ratio, m);
	}

	/** Same rule as overlay isInactiveTimer — timer with no remaining time. */
	function isInactiveTimer(gear) {
		return gear && gear.kind === "timer" && Number(gear.value) <= 0;
	}

	/**
	 * Show Inactive Timers — off by default so spent timers stay hidden (Groups HUD).
	 * Respect "Hide When" — drop the tile when Hide When is met.
	 * Fade from Hidden — soften opacity toward the Hide When threshold only while
	 * Respect is on (same idea as Group Fill from Hidden Alpha). Does not conceal
	 * on its own: with Respect off there is nothing to fade from, so opacity stays 1.
	 */
	function tileAlpha(gear) {
		if (!showInactiveTimersEl.checked && isInactiveTimer(gear)) {
			return 0;
		}
		if (hideEl.checked && isHiddenByHideAt(gear)) {
			return 0;
		}
		if (fadeEl.checked && hideEl.checked) {
			// Same floor as Groups Fill from Hidden Alpha: shown tiles stay at least 10% of max.
			return Math.max(0.1, Math.min(1, fadeAmount(gear)));
		}
		return 1;
	}

	function formatDuration(seconds) {
		let s = Math.max(0, Math.round(Number(seconds) || 0));
		const h = Math.floor(s / 3600);
		s %= 3600;
		const m = Math.floor(s / 60);
		s %= 60;
		const parts = [];
		if (h) {
			parts.push(`${h} h`);
		}
		if (m) {
			parts.push(`${m} m`);
		}
		if (s || !parts.length) {
			parts.push(`${s} s`);
		}
		return parts.join(" ");
	}

	function gearCapacity(gear) {
		const max = Math.max(0, Number(gear.maximum) || 0);
		const cap = Number(gear.capacity);
		if (Number.isFinite(cap) && cap > max) {
			return cap;
		}
		return max;
	}

	function showLimiterOn() {
		return !!(limiterEl && limiterEl.checked);
	}

	function formatValue(gear) {
		const v = Number(gear.value) || 0;
		const m = Number(gear.maximum) || 0;
		if (gear.kind === "count") {
			return String(Math.round(v));
		}
		if (gear.kind === "timer") {
			const clock = formatDuration(v);
			return isInactiveTimer(gear) ? `${clock} (inactive)` : clock;
		}
		// percent — % is always of available max (Hide When / colour stops). With Show Limiter,
		// the parenthetical total uses unimpaired capacity so you can still see headroom lost.
		const denom = showLimiterOn() ? gearCapacity(gear) : m;
		const cur = Math.round(v);
		const total = Math.round(denom);
		const pct =
			m > 0
				? Math.round((v / m) * 100)
				: Math.round(v <= 1 ? v * 100 : v);
		if (total > 0) {
			return `${pct}% (${cur}/${total})`;
		}
		return `${pct}%`;
	}

	function barPct(gear) {
		const v = Number(gear.value) || 0;
		const m = Number(gear.maximum) || 0;
		if (showLimiterOn()) {
			const cap = gearCapacity(gear);
			if (cap > 0) {
				return Math.max(0, Math.min(100, (v / cap) * 100));
			}
		}
		if (m > 0) {
			return Math.max(0, Math.min(100, (v / m) * 100));
		}
		if (gear.kind === "percent") {
			return Math.max(0, Math.min(100, v <= 1 ? v * 100 : v));
		}
		return 0;
	}

	function limiterPct(gear) {
		if (!showLimiterOn()) {
			return 0;
		}
		const max = Math.max(0, Number(gear.maximum) || 0);
		const cap = gearCapacity(gear);
		if (cap <= 0 || max >= cap) {
			return 0;
		}
		return Math.max(0, Math.min(100, ((cap - max) / cap) * 100));
	}

	function iconUrl(gear) {
		const rel = String(gear.icon || "")
			.replace(/\\/g, "/")
			.replace(/^\/+/, "");
		if (!rel) {
			return "";
		}
		const root = String(gear.iconRoot || "");
		if (root === "imports/icons" || root === "imports") {
			return `/imports/${rel}`;
		}
		return `/icons/${rel}`;
	}

	function sortedGears() {
		const mode = sortEl.value;
		const list = gears.slice();
		if (mode === "order") {
			// Server already emits first-Gate playlist order, then unique extras.
			return list;
		}
		if (mode === "value") {
			list.sort((a, b) => (Number(b.value) || 0) - (Number(a.value) || 0));
		} else {
			list.sort((a, b) =>
				String(a.title || "").localeCompare(String(b.title || ""), undefined, {
					sensitivity: "base"
				})
			);
		}
		return list;
	}

	function render() {
		grid.replaceChildren();
		for (const gear of sortedGears()) {
			const alpha = tileAlpha(gear);
			// Hide when met → gone (same as Groups in play). No separate "Hidden" stand-in.
			if (alpha <= 0) {
				continue;
			}
			const tile = document.createElement("div");
			tile.className = "tile";
			tile.style.opacity = String(alpha);
			const icon = document.createElement("div");
			icon.className = "tile-icon";
			const path = iconUrl(gear);
			const tint = String(gear.iconColor || "").trim();
			const nativeRaster = path && /\.(gif|webp)(\?|$)/i.test(String(gear.icon || "")) && !tint;
			if (nativeRaster) {
				// Match Groups: blank tint on GIF/WebP → native colours (no mask fill).
				icon.classList.add("tile-icon-native");
				const img = document.createElement("img");
				img.src = path;
				img.alt = "";
				icon.appendChild(img);
			} else if (path) {
				icon.style.webkitMaskImage = `url("${path}")`;
				icon.style.maskImage = `url("${path}")`;
				icon.style.background = tint || "#fff";
			} else {
				icon.style.background = tint || "#fff";
			}
			const title = document.createElement("div");
			title.className = "tile-title";
			title.textContent = gear.title || gear.var || gear.id;
			const value = document.createElement("div");
			value.className = "tile-value";
			value.textContent = formatValue(gear);
			tile.appendChild(icon);
			tile.appendChild(title);
			tile.appendChild(value);
			if (gear.kind === "percent" || gear.kind === "timer") {
				const bar = document.createElement("div");
				bar.className = "tile-bar";
				const fillColor = gear.barColor || "#c4a35a";
				const fill = document.createElement("span");
				fill.className = "tile-bar-fill";
				fill.style.width = `${barPct(gear)}%`;
				fill.style.background = fillColor;
				bar.appendChild(fill);
				const lim = limiterPct(gear);
				if (lim > 0.05) {
					const limiter = document.createElement("span");
					limiter.className = "tile-bar-limiter";
					limiter.style.width = `${lim}%`;
					limiter.style.background = mixHex(fillColor);
					bar.appendChild(limiter);
				}
				tile.appendChild(bar);
			}
			grid.appendChild(tile);
		}
	}

	function clearGears() {
		if (!gears.length) {
			grid.replaceChildren();
			return;
		}
		gears = [];
		render();
	}

	function statusWhileWaiting(phase) {
		if (blockedInSession) {
			setStatus("Blocked Connection in Session");
			return;
		}
		if (!sessionSeen) {
			setStatus("No Session Detected");
			return;
		}
		setStatus(phase);
	}

	function applyFrame(msg, socket) {
		if (!msg || msg.type === "welcome") {
			authRetryUsed = false;
			blockedInSession = false;
			samePortMisses = 0;
			stickyPort = connectPort;
			sessionSeen = true;
			if (msg && msg.token) {
				try {
					localStorage.setItem(TOKEN_KEY, msg.token);
				} catch (_) {}
			}
			setStatus("Connected");
			return;
		}
		if (msg.type === "rejected") {
			const reason = String(msg.reason || "blocked");
			clearStoredToken();
			const session = sessionSecret();
			if (
				!authRetryUsed &&
				session &&
				socket &&
				socket.readyState === WebSocket.OPEN &&
				reason === "bad_auth"
			) {
				authRetryUsed = true;
				sendHello(socket, { token: "", withSession: true });
				statusWhileWaiting("Re-authenticating…");
				return;
			}
			clearGears();
			if (reason === "blocked") {
				blockedInSession = true;
				sessionSeen = true;
				setStatus("Blocked Connection in Session");
				return;
			}
			// Listen secret rotates only on first bind of a session; if we still fail, reload
			// picks up a fresh inject (e.g. user opened an old tab after a full game restart).
			if (reason === "bad_auth") {
				forceRefresh("Session secret outdated — refreshing…");
				return;
			}
			setStatus("Rejected: " + reason);
			return;
		}
		if (!Array.isArray(msg.gears)) {
			return;
		}
		gears = msg.gears;
		blockedInSession = false;
		sessionSeen = true;
		setStatus(gears.length ? `${gears.length} gear(s)` : "Connected — no gears on any Gate yet");
		render();
	}

	function nextGatePort(from) {
		const cur = Number(from) || GATE_PORT_FIRST;
		if (cur < GATE_PORT_FIRST || cur > GATE_PORT_LAST) {
			return GATE_PORT_FIRST;
		}
		return cur >= GATE_PORT_LAST ? GATE_PORT_FIRST : cur + 1;
	}

	function openSocket(port) {
		const host = location.hostname || "127.0.0.1";
		connectPort = port;
		const proto = location.protocol === "https:" ? "wss:" : "ws:";
		const url = `${proto}//${host}:${connectPort}/ws`;
		authRetryUsed = false;
		statusWhileWaiting("Connecting…");
		ws = new WebSocket(url);
		ws.addEventListener("open", () => {
			sendHello(ws, { token: readStoredToken(), withSession: true });
			statusWhileWaiting("Authenticating…");
		});
		ws.addEventListener("message", (ev) => {
			try {
				applyFrame(JSON.parse(ev.data), ws);
			} catch (_) {}
		});
		ws.addEventListener("close", () => {
			scheduleReconnect();
		});
		ws.addEventListener("error", () => {
			// close follows; status comes from probe on reconnect
		});
	}

	function scheduleReconnect() {
		if (reconnectTimer) {
			clearTimeout(reconnectTimer);
			reconnectTimer = 0;
		}
		// Keep tiles until probe / reject confirms offline — avoids flicker on brief drops.
		statusWhileWaiting(sessionSeen ? "Disconnected — retrying…" : "No Session Detected");
		const failedPort = connectPort;
		reconnectTimer = setTimeout(() => {
			connect(stickyPort || failedPort);
		}, reconnectDelayMs());
	}

	async function connect(portOverride) {
		if (reconnectTimer) {
			clearTimeout(reconnectTimer);
			reconnectTimer = 0;
		}
		if (ws) {
			try {
				ws.onclose = null;
				ws.close();
			} catch (_) {}
			ws = null;
		}
		if (reloadArmed) {
			return;
		}

		const preferred =
			portOverride != null && Number.isFinite(Number(portOverride))
				? Number(portOverride)
				: stickyPort || connectPort || Number(location.port) || GATE_PORT_FIRST;

		statusWhileWaiting(sessionSeen ? "Connecting…" : "No Session Detected");
		const hit = await detectSession(preferred);
		if (reloadArmed) {
			return;
		}
		if (!hit.ok) {
			sessionSeen = false;
			samePortMisses += 1;
			clearGears();
			statusWhileWaiting("No Session Detected");
			reconnectTimer = setTimeout(() => {
				const next =
					samePortMisses <= 4
						? stickyPort || preferred
						: nextGatePort(stickyPort || preferred);
				if (samePortMisses > 4) {
					samePortMisses = 0;
				}
				connect(next);
			}, reconnectDelayMs());
			return;
		}

		sessionSeen = !!hit.session;
		if (!hit.session) {
			clearGears();
			statusWhileWaiting("No Session Detected");
			reconnectTimer = setTimeout(() => connect(hit.port), reconnectDelayMs());
			return;
		}

		const local = sessionSecret();
		if (local && hit.session !== local) {
			forceRefresh("Session secret changed — refreshing…");
			return;
		}
		if (!local) {
			// HTML without inject (stale cache / odd open) — reload to pick up inject.
			forceRefresh("Session secret missing — refreshing…");
			return;
		}

		samePortMisses = 0;
		stickyPort = hit.port;
		openSocket(hit.port);
	}

	hideEl.addEventListener("change", render);
	showInactiveTimersEl.addEventListener("change", render);
	fadeEl.addEventListener("change", render);
	limiterEl.addEventListener("change", render);
	sortEl.addEventListener("change", render);
	connect();
})();
