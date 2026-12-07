(() => {
	const BUILTIN_ID = "cog-gate-builtin";
	const TOKEN_KEY = "cogGateToken";
	const GATE_PORT_FIRST = 35816;
	const GATE_PORT_LAST = 35825;
	const statusEl = document.getElementById("status");
	const grid = document.getElementById("grid");
	const sortEl = document.getElementById("sort");
	const hideEl = document.getElementById("respect-hide");
	const fadeEl = document.getElementById("fade-from-hidden");

	let gears = [];
	let ws;
	/** One session-only retry after bad_auth/blocked with a stale token. */
	let authRetryUsed = false;
	let connectPort = Number(location.port) || GATE_PORT_FIRST;
	/** Port that last completed welcome — prefer it on drop instead of walking the range. */
	let stickyPort = connectPort;
	let samePortMisses = 0;
	let reconnectTimer = 0;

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

	/**
	 * Respect Hide When — drop the tile when Hide When is met.
	 * Fade from Hidden — soften opacity toward the threshold (paper shows through).
	 * With Hide off, past-threshold tiles stay as a dim ghost so fade is still visible.
	 */
	function tileAlpha(gear) {
		const hidden = isHiddenByHideAt(gear);
		if (hidden && hideEl.checked) {
			return 0;
		}
		if (!fadeEl.checked) {
			return 1;
		}
		let a = fadeAmount(gear);
		if (hidden && !hideEl.checked) {
			a = Math.min(a, 0.18);
		}
		return Math.max(0, Math.min(1, a));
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

	function formatValue(gear) {
		const v = Number(gear.value) || 0;
		const m = Number(gear.maximum) || 0;
		if (gear.kind === "count") {
			return String(Math.round(v));
		}
		if (gear.kind === "timer") {
			return formatDuration(v);
		}
		// percent
		const cur = Math.round(v);
		const max = Math.round(m);
		const pct = max > 0 ? Math.round((v / m) * 100) : Math.round(v <= 1 ? v * 100 : v);
		if (max > 0) {
			return `${pct}% (${cur}/${max})`;
		}
		return `${pct}%`;
	}

	function barPct(gear) {
		const v = Number(gear.value) || 0;
		const m = Number(gear.maximum) || 0;
		if (m > 0) {
			return Math.max(0, Math.min(100, (v / m) * 100));
		}
		if (gear.kind === "percent") {
			return Math.max(0, Math.min(100, v <= 1 ? v * 100 : v));
		}
		return 0;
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
				const fill = document.createElement("span");
				fill.style.width = `${barPct(gear)}%`;
				fill.style.background = gear.barColor || "#c4a35a";
				bar.appendChild(fill);
				tile.appendChild(bar);
			}
			grid.appendChild(tile);
		}
	}

	function applyFrame(msg, socket) {
		if (!msg || msg.type === "welcome") {
			authRetryUsed = false;
			samePortMisses = 0;
			stickyPort = connectPort;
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
				(reason === "bad_auth" || reason === "blocked")
			) {
				authRetryUsed = true;
				sendHello(socket, { token: "", withSession: true });
				setStatus("Re-authenticating…");
				return;
			}
			// Listen secret rotates only on first bind of a session; if we still fail, reload
			// picks up a fresh inject (e.g. user opened an old tab after a full game restart).
			if (reason === "bad_auth") {
				setStatus("Rejected: bad_auth — reloading…");
				setTimeout(() => {
					location.reload();
				}, 750);
				return;
			}
			setStatus("Rejected: " + reason);
			return;
		}
		if (!Array.isArray(msg.gears)) {
			return;
		}
		gears = msg.gears;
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

	function connect(portOverride) {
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
		const host = location.hostname || "127.0.0.1";
		if (portOverride != null && Number.isFinite(Number(portOverride))) {
			connectPort = Number(portOverride);
		} else if (!connectPort) {
			connectPort = Number(location.port) || GATE_PORT_FIRST;
		}
		const proto = location.protocol === "https:" ? "wss:" : "ws:";
		const url = `${proto}//${host}:${connectPort}/ws`;
		authRetryUsed = false;
		setStatus("Connecting to " + url);
		ws = new WebSocket(url);
		ws.addEventListener("open", () => {
			sendHello(ws, { token: readStoredToken(), withSession: true });
			setStatus("Authenticating…");
		});
		ws.addEventListener("message", (ev) => {
			try {
				applyFrame(JSON.parse(ev.data), ws);
			} catch (_) {}
		});
		ws.addEventListener("close", () => {
			setStatus("Disconnected — retrying…");
			// Prefer the port that last welcomed us. Only walk 35816–35825 after several misses
			// (listen rebound / sticky preferred port) — walking on every drop looks like flap.
			const failedPort = connectPort;
			reconnectTimer = setTimeout(() => {
				samePortMisses += 1;
				if (samePortMisses <= 4) {
					connect(stickyPort || failedPort);
				} else {
					samePortMisses = 0;
					connect(nextGatePort(failedPort));
				}
			}, 1500);
		});
		ws.addEventListener("error", () => {
			setStatus("Socket error");
		});
	}

	hideEl.addEventListener("change", render);
	fadeEl.addEventListener("change", render);
	sortEl.addEventListener("change", render);
	connect();
})();
