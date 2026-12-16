// COG overlay — Gate gizmo (editor marker; localhost gear export consent)
// Classic script; shares globals with _Core.js.

const DEFAULT_GATE_SIZE = 100;
const GATE_TYPE_ID = "cog-gate";

function defaultGateGizmo(n) {
	const settings = {
		gearIds: [],
		suppressHud: true
	};
	settings.displayName =
		typeof formatStockName === "function"
			? formatStockName("Gate {num}", { num: n })
			: `Gate ${n}`;
	return {
		id: `gizmo_${Date.now().toString(36)}`,
		typeId: "cog-gate",
		visibility: "",
		display: {
			x: DEFAULT_HUD_X,
			y: DEFAULT_HUD_Y,
			rotation: 0,
			width: DEFAULT_GATE_SIZE,
			height: DEFAULT_GATE_SIZE,
			maxAlpha: 100
		},
		settings,
		settingsJson: JSON.stringify(settings)
	};
}

function normalizeGateGearIds(raw) {
	if (!Array.isArray(raw)) {
		return [];
	}
	const out = [];
	const seen = new Set();
	for (const item of raw) {
		const id = String(item == null ? "" : item).trim();
		if (!id || seen.has(id)) {
			continue;
		}
		seen.add(id);
		out.push(id);
	}
	return out;
}

function ensureGateGizmo(gizmo) {
	ensureGizmoDisplayName(gizmo);
	const s = ensureGizmoSettings(gizmo);
	gizmo.typeId = "cog-gate";
	migrateEntityDisplay(gizmo, {
		sized: true,
		x: DEFAULT_HUD_X,
		y: DEFAULT_HUD_Y,
		rotation: 0,
		width: DEFAULT_GATE_SIZE,
		height: DEFAULT_GATE_SIZE,
		minW: MIN_GIZMO_WIDTH,
		minH: MIN_GIZMO_HEIGHT
	});
	// Prefer settings.gearIds; migrate accidental root gearIds (pre-allowlist patches).
	let gearIds = s.gearIds;
	if (!Array.isArray(gearIds) || !gearIds.length) {
		if (Array.isArray(gizmo.gearIds) && gizmo.gearIds.length) {
			gearIds = gizmo.gearIds;
		}
	}
	s.gearIds = normalizeGateGearIds(gearIds);
	delete gizmo.gearIds;
	// Default on — preserves pre-toggle soft-hide; off = export-only for this instance.
	if (typeof s.suppressHud !== "boolean") {
		s.suppressHud = true;
	}
	gizmo.visibility = "";
	// Soft-hide is owned by C++ CollectSuppressions (playlist gearIds + gear HUD link),
	// gated by settings.suppressHud. Do not mirror into instance hudSuppress.
	gizmo.hudSuppress = [];
	gizmo.settings = s;
	gizmo.settingsJson = JSON.stringify(s);
	return gizmo;
}

function buildGizmoGateEl(gizmo, preview) {
	ensureGateGizmo(gizmo);
	const el = document.createElement("div");
	el.className = "hud-gizmo hud-gizmo-gate";
	el.dataset.id = gizmo.id;
	el.dataset.gizmoType = "cog-gate";
	el.classList.toggle("is-editable", !!preview);
	el.innerHTML = `
		<div class="gate-marker" aria-hidden="true">
			<div class="gate-marker-face"></div>
		</div>`;
	layoutHudGizmoGate(el, gizmo);
	paintGizmoGate(el, gizmo);
	if (preview) {
		attachGizmoHandles(el, gizmo);
	}
	return el;
}

function layoutHudGizmoGate(el, gizmo) {
	ensureGateGizmo(gizmo);
	const css = hudItemLayoutCss(gizmo, gizmo.display.width, gizmo.display.height);
	el.style.left = css.x * 100 + "%";
	el.style.top = css.y * 100 + "%";
	el.style.width = gizmo.display.width + "px";
	el.style.height = gizmo.display.height + "px";
	el.style.setProperty("--gizmo-rot", (gizmo.display.rotation || 0) + "deg");
	applyHostMaxAlpha(el, gizmo);
}

function paintGizmoGate(el, gizmo) {
	ensureGateGizmo(gizmo);
	const host = el.querySelector(".gate-marker");
	if (!host) {
		return;
	}
	paintMaskedFace(host, "gate-marker-face", {
		color: "#e8d2a0",
		href: resolveDisplayIconHref("COG/gate.svg")
	});
}

function gateStatus() {
	const g = snapshot && snapshot.gate;
	return g && typeof g === "object" ? g : {};
}

function gearLabelForGate(gearId) {
	const gear = typeof gearFor === "function" ? gearFor(gearId) : null;
	if (!gear) {
		return gearId;
	}
	const src =
		typeof sourceFor === "function" ? sourceFor(gear.sourceMod, gear.varName) : null;
	if (typeof sourceTitle === "function") {
		return sourceTitle(src, gear.varName, gear);
	}
	return (src && src.displayName) || gear.varName || gearId;
}

function makeGateSuppressHudToggle(host, gizmo) {
	const gid = gizmo.id;
	const label = document.createElement("label");
	label.className = "check-row compact";
	const box = document.createElement("input");
	box.type = "checkbox";
	const live = () => ensureGizmoSettings(gizmoFor(gid) || gizmo);
	box.checked = live().suppressHud !== false;
	box.addEventListener("change", () => {
		patchGizmo(gid, { suppressHud: !!box.checked });
	});
	const span = document.createElement("span");
	if (typeof setTranslatedText === "function") {
		setTranslatedText(span, "cog-gate-suppress-hud", "Suppress HUD", undefined, GATE_TYPE_ID);
	} else {
		span.textContent = "Suppress HUD";
	}
	label.appendChild(box);
	label.appendChild(span);
	const hint = document.createElement("p");
	hint.className = "lede gate-suppress-hud-hint";
	if (typeof setTranslatedText === "function") {
		setTranslatedText(
			hint,
			"cog-gate-suppress-hud-hint",
			"When on, playlist gears with HUD Suppression On soft-hide their linked HUD while this Gate exists. Off = export only for this Gate. Multiple Gates: only instances with this on contribute suppressions.",
			undefined,
			GATE_TYPE_ID
		);
	} else {
		hint.textContent =
			"When on, playlist gears with HUD Suppression On soft-hide their linked HUD while this Gate exists. Off = export only for this Gate. Multiple Gates: only instances with this on contribute suppressions.";
	}
	host.appendChild(label);
	host.appendChild(hint);
}

function makeGateGearListEditor(host, gizmo) {
	const gid = gizmo.id;
	const liveSettings = () => ensureGizmoSettings(gizmoFor(gid) || gizmo);
	const section = document.createElement("div");
	section.className = "gate-list-section";
	const heading = document.createElement("p");
	heading.className = "lede section-heading field-title-row";
	const titleSpan = document.createElement("span");
	if (typeof setTranslatedText === "function") {
		setTranslatedText(titleSpan, "cog-gate-gears", "Gears", undefined, GATE_TYPE_ID);
	} else {
		titleSpan.textContent = "Gears";
	}
	heading.appendChild(titleSpan);
	heading.appendChild(
		makeInfoTip(
			"Gears on any Gate are unioned and broadcast to localhost clients. Order here is Gizmo Order on the page. With multiple Gates, the first Gate’s list wins, then unique gears from later Gates append. Same gear on multiple Gates is sent once.",
			"cog-gate-gears-hint",
			GATE_TYPE_ID
		)
	);
	section.appendChild(heading);

	const list = document.createElement("div");
	list.className = "gate-gear-list";

	const moveGearAt = (index, dir) => {
		const next = normalizeGateGearIds(liveSettings().gearIds).slice();
		const j = index + dir;
		if (j < 0 || j >= next.length) {
			return;
		}
		const tmp = next[index];
		next[index] = next[j];
		next[j] = tmp;
		patchGizmo(gid, { gearIds: next });
		renderRows();
		fillSelect();
	};

	const renderRows = () => {
		list.replaceChildren();
		const ids = normalizeGateGearIds(liveSettings().gearIds);
		ids.forEach((id, index) => {
			const row = document.createElement("div");
			row.className = "style-row gate-gear-row";
			const label = document.createElement("span");
			label.className = "gate-gear-label";
			label.textContent = gearLabelForGate(id);
			const up = document.createElement("button");
			up.type = "button";
			up.className = "tiny";
			up.disabled = index === 0;
			if (typeof setTranslatedText === "function") {
				setTranslatedText(up, "cog-up", "Up");
			} else {
				up.textContent = "Up";
			}
			up.addEventListener("click", () => moveGearAt(index, -1));
			const down = document.createElement("button");
			down.type = "button";
			down.className = "tiny";
			down.disabled = index === ids.length - 1;
			if (typeof setTranslatedText === "function") {
				setTranslatedText(down, "cog-down", "Down");
			} else {
				down.textContent = "Down";
			}
			down.addEventListener("click", () => moveGearAt(index, 1));
			const remove = document.createElement("button");
			remove.type = "button";
			remove.className = "tiny";
			remove.textContent = "×";
			if (typeof setTranslatedTitle === "function") {
				setTranslatedTitle(remove, "cog-remove", "Remove");
			} else {
				remove.title = "Remove";
			}
			remove.addEventListener("click", () => {
				const next = normalizeGateGearIds(liveSettings().gearIds).slice();
				next.splice(index, 1);
				patchGizmo(gid, { gearIds: next });
				renderRows();
				fillSelect();
			});
			row.appendChild(label);
			row.appendChild(up);
			row.appendChild(down);
			row.appendChild(remove);
			list.appendChild(row);
		});
	};

	const addRow = document.createElement("div");
	addRow.className = "style-row gate-gear-add-row";
	const select = document.createElement("select");
	select.className = "gate-gear-select";
	const fillSelect = () => {
		select.replaceChildren();
		const blank = document.createElement("option");
		blank.value = "";
		blank.textContent =
			typeof t === "function" ? t("cog-gate-pick-gear", "Add a gear…", GATE_TYPE_ID) : "Add a gear…";
		select.appendChild(blank);
		const taken = new Set(normalizeGateGearIds(liveSettings().gearIds));
		const gears = Array.isArray(snapshot.gears) ? snapshot.gears.slice() : [];
		gears.sort((a, b) =>
			gearLabelForGate(a.id).localeCompare(gearLabelForGate(b.id), undefined, {
				sensitivity: "base"
			})
		);
		for (const gear of gears) {
			if (!gear || !gear.id || taken.has(gear.id)) {
				continue;
			}
			const opt = document.createElement("option");
			opt.value = gear.id;
			opt.textContent = gearLabelForGate(gear.id);
			select.appendChild(opt);
		}
		select.dispatchEvent(new Event("cog:options"));
	};
	renderRows();
	section.appendChild(list);
	fillSelect();
	select.addEventListener("change", () => {
		const id = String(select.value || "").trim();
		if (!id) {
			return;
		}
		const next = normalizeGateGearIds(liveSettings().gearIds).slice();
		if (!next.includes(id)) {
			next.push(id);
			patchGizmo(gid, { gearIds: next });
		}
		renderRows();
		fillSelect();
		select.value = "";
	});
	addRow.appendChild(select);
	section.appendChild(addRow);
	host.appendChild(section);
}

function sendGateCommand(op, payload) {
	if (typeof window.cogToSKSE !== "function") {
		return;
	}
	const body = JSON.stringify(Object.assign({ op }, payload || {}));
	window.cogToSKSE("gate:" + body);
}

function fillGateEndpointBody(body) {
	if (!body) {
		return;
	}
	body.replaceChildren();
	const st = gateStatus();
	const line = document.createElement("p");
	line.className = "gate-endpoint-line";
	if (st.bound && st.pageUrl) {
		line.textContent = st.pageUrl;
		body.appendChild(line);
		const ws = document.createElement("div");
		ws.className = "gate-endpoint-ws";
		ws.textContent = st.wsUrl || "";
		body.appendChild(ws);
		return;
	}
	if (st.error) {
		line.classList.add("is-error");
		line.textContent = String(st.error);
		body.appendChild(line);
		return;
	}
	line.textContent =
		typeof t === "function"
			? t("cog-gate-endpoint-waiting", "Server starts when a Gate exists…", GATE_TYPE_ID)
			: "Server starts when a Gate exists…";
	body.appendChild(line);
}

function makeGateEndpointSection(host) {
	const section = document.createElement("div");
	section.className = "gate-list-section";
	section.dataset.role = "gate-endpoint";
	const heading = document.createElement("p");
	heading.className = "lede section-heading";
	if (typeof setTranslatedText === "function") {
		setTranslatedText(heading, "cog-gate-endpoint", "Local endpoint", undefined, GATE_TYPE_ID);
	} else {
		heading.textContent = "Local endpoint";
	}
	section.appendChild(heading);
	const body = document.createElement("div");
	body.dataset.role = "gate-endpoint-body";
	fillGateEndpointBody(body);
	section.appendChild(body);
	host.appendChild(section);
}

function fillGateConnectionsList(list) {
	if (!list) {
		return;
	}
	list.replaceChildren();
	const st = gateStatus();
	const conns = Array.isArray(st.connections) ? st.connections : [];
	if (!conns.length) {
		const empty = document.createElement("p");
		empty.className = "lede";
		empty.textContent =
			typeof t === "function"
				? t("cog-gate-no-connections", "No clients connected.", GATE_TYPE_ID)
				: "No clients connected.";
		list.appendChild(empty);
		return;
	}
	for (const c of conns) {
		const row = document.createElement("div");
		row.className = "style-row gate-conn-row";
		const name = document.createElement("span");
		name.className = "gate-conn-name";
		name.textContent = String(c.name || "Client");
		row.appendChild(name);
		const stop = document.createElement("button");
		stop.type = "button";
		stop.className = "tiny";
		stop.textContent =
			typeof t === "function" ? t("cog-gate-stop", "Stop", GATE_TYPE_ID) : "Stop";
		stop.addEventListener("click", () =>
			sendGateCommand("stop", { token: c.token || "", clientId: c.clientId || "" })
		);
		const block = document.createElement("button");
		block.type = "button";
		block.className = "tiny";
		block.textContent =
			typeof t === "function" ? t("cog-gate-block", "Block", GATE_TYPE_ID) : "Block";
		block.addEventListener("click", () =>
			sendGateCommand("block", {
				token: c.token || "",
				clientId: c.clientId || "",
				name: c.name || ""
			})
		);
		row.appendChild(stop);
		row.appendChild(block);
		list.appendChild(row);
	}
}

function makeGateConnectionsSection(host) {
	const section = document.createElement("details");
	section.className = "accordion gate-acc";
	section.dataset.role = "gate-connections";
	section.open = true;
	const summary = document.createElement("summary");
	if (typeof setTranslatedText === "function") {
		setTranslatedText(summary, "cog-gate-connections", "Connections", undefined, GATE_TYPE_ID);
	} else {
		summary.textContent = "Connections";
	}
	section.appendChild(summary);
	const body = document.createElement("div");
	body.className = "accordion-body";
	const list = document.createElement("div");
	list.className = "gate-conn-list";
	list.dataset.role = "gate-connections-list";
	fillGateConnectionsList(list);
	body.appendChild(list);
	section.appendChild(body);
	host.appendChild(section);
}

function fillGateBlockedList(list) {
	if (!list) {
		return;
	}
	list.replaceChildren();
	const st = gateStatus();
	const blocked = Array.isArray(st.blocked) ? st.blocked : [];
	if (!blocked.length) {
		const empty = document.createElement("p");
		empty.className = "lede";
		empty.textContent =
			typeof t === "function"
				? t("cog-gate-no-blocked", "No blocked clients.", GATE_TYPE_ID)
				: "No blocked clients.";
		list.appendChild(empty);
		return;
	}
	for (const b of blocked) {
		const row = document.createElement("div");
		row.className = "style-row gate-conn-row";
		const name = document.createElement("span");
		name.className = "gate-conn-name";
		name.textContent = String(b.name || b.clientId || b.token || "Blocked");
		const unblock = document.createElement("button");
		unblock.type = "button";
		unblock.className = "tiny";
		unblock.textContent =
			typeof t === "function" ? t("cog-gate-unblock", "Unblock", GATE_TYPE_ID) : "Unblock";
		unblock.addEventListener("click", () =>
			sendGateCommand("unblock", {
				token: b.token || "",
				clientId: b.clientId || ""
			})
		);
		row.appendChild(name);
		row.appendChild(unblock);
		list.appendChild(row);
	}
}

function makeGateBlockedSection(host) {
	const st = gateStatus();
	const blocked = Array.isArray(st.blocked) ? st.blocked : [];
	const section = document.createElement("details");
	section.className = "accordion gate-acc";
	section.dataset.role = "gate-blocked";
	section.open = blocked.length > 0;
	const summary = document.createElement("summary");
	if (typeof setTranslatedText === "function") {
		setTranslatedText(summary, "cog-gate-blocked", "Blocked Connections", undefined, GATE_TYPE_ID);
	} else {
		summary.textContent = "Blocked Connections";
	}
	section.appendChild(summary);
	const body = document.createElement("div");
	body.className = "accordion-body";
	const list = document.createElement("div");
	list.className = "gate-conn-list";
	list.dataset.role = "gate-blocked-list";
	fillGateBlockedList(list);
	body.appendChild(list);
	section.appendChild(body);
	host.appendChild(section);
}

/** Live-patch path: update endpoint / Connections / Blocked without rebuilding the gear list. */
window.CogRefreshGateStatus = function CogRefreshGateStatus(host) {
	if (!host) {
		return;
	}
	fillGateEndpointBody(host.querySelector('[data-role="gate-endpoint-body"]'));
	fillGateConnectionsList(host.querySelector('[data-role="gate-connections-list"]'));
	const blockedAcc = host.querySelector('[data-role="gate-blocked"]');
	const blockedList = host.querySelector('[data-role="gate-blocked-list"]');
	const beforeOpen = blockedAcc ? !!blockedAcc.open : false;
	const hadBlocked = blockedAcc && blockedAcc.dataset.wasPopulated === "1";
	const blocked = Array.isArray(gateStatus().blocked) ? gateStatus().blocked : [];
	fillGateBlockedList(blockedList);
	if (blockedAcc) {
		// Keep the player's open/closed choice; auto-open only when the list newly gains entries.
		if (blocked.length > 0 && !hadBlocked) {
			blockedAcc.open = true;
		} else {
			blockedAcc.open = beforeOpen;
		}
		blockedAcc.dataset.wasPopulated = blocked.length > 0 ? "1" : "";
	}
};

window.CogMountGateSettings = function CogMountGateSettings(host, gid) {
	if (!host) {
		return;
	}
	host.replaceChildren();
	const gizmo = typeof gizmoFor === "function" ? gizmoFor(gid) : null;
	if (!gizmo) {
		return;
	}
	ensureGateGizmo(gizmo);
	makeGateEndpointSection(host);
	const rule1 = document.createElement("hr");
	rule1.className = "editor-rule";
	host.appendChild(rule1);
	makeGateSuppressHudToggle(host, gizmo);
	const ruleSuppress = document.createElement("hr");
	ruleSuppress.className = "editor-rule";
	host.appendChild(ruleSuppress);
	makeGateGearListEditor(host, gizmo);
	const rule2 = document.createElement("hr");
	rule2.className = "editor-rule";
	host.appendChild(rule2);
	makeGateConnectionsSection(host);
	const rule3 = document.createElement("hr");
	rule3.className = "editor-rule";
	host.appendChild(rule3);
	makeGateBlockedSection(host);
	const blockedAcc = host.querySelector('[data-role="gate-blocked"]');
	if (blockedAcc) {
		const blocked = Array.isArray(gateStatus().blocked) ? gateStatus().blocked : [];
		blockedAcc.dataset.wasPopulated = blocked.length > 0 ? "1" : "";
	}
	if (typeof enhanceSelects === "function") {
		enhanceSelects(host);
	}
};

window.CogRegisterGizmoRenderer("cog-gate", {
	create() {
		return defaultGateGizmo(nextGizmoTypeIndex("cog-gate"));
	},
	ensure: ensureGateGizmo,
	build: buildGizmoGateEl,
	layout: layoutHudGizmoGate,
	paint: paintGizmoGate
});
