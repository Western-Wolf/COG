// COG overlay - Groups (type-level: all groups)
// Classic script; shares globals with _Core.js (this file loads before _Core.js).

const DEFAULT_GROUP_ID = "default";

const DEFAULT_GEAR_SIZE = 50;

const DEFAULT_SPACING = 25;

let openGroupId = DEFAULT_GROUP_ID;

function defaultGroupSettings() {
	return {
		displayName: "",
		showLabel: false,
		showIcon: true,
		showNumber: true,
		showLimiter: false,
		barTrough: true,
		fillFromHidden: "",
		numberFormat: "barPercent",
		useGroupColors: false,
		iconColor: "",
		barColor: "",
		borderColor: "",
		gearSize: DEFAULT_GEAR_SIZE,
		spacing: DEFAULT_SPACING,
		stack: "below",
		gearIds: []
	};
}

/** Normalize entry theme: only "exempt" / "invert"; else "" (Use). */
function normalizeGroupGearThemeMode(raw) {
	const mode = String(raw || "")
		.trim()
		.toLowerCase();
	if (mode === "exempt" || mode === "invert") {
		return mode;
	}
	return "";
}

/** Coerce string | { id, groupTheme? } → { id, groupTheme } (empty theme = Use). */
function normalizeGroupGearRef(raw) {
	if (raw == null) {
		return null;
	}
	if (typeof raw === "string") {
		const id = String(raw).trim();
		return id ? { id, groupTheme: "" } : null;
	}
	if (typeof raw === "object" && !Array.isArray(raw)) {
		const id = String(raw.id || "").trim();
		if (!id) {
			return null;
		}
		return { id, groupTheme: normalizeGroupGearThemeMode(raw.groupTheme) };
	}
	return null;
}

function normalizeGroupGearIds(raw) {
	if (!Array.isArray(raw)) {
		return [];
	}
	const out = [];
	for (const item of raw) {
		const ref = normalizeGroupGearRef(item);
		if (ref) {
			out.push(ref);
		}
	}
	return out;
}

function findGroupGearRef(settings, gearId) {
	if (!settings || !gearId || !Array.isArray(settings.gearIds)) {
		return null;
	}
	return settings.gearIds.find((ref) => ref && ref.id === gearId) || null;
}

function groupGearIdList(settings) {
	if (!settings || !Array.isArray(settings.gearIds)) {
		return [];
	}
	return settings.gearIds.map((ref) => (ref && ref.id) || "").filter(Boolean);
}

/** @returns {"use"|"exempt"|"invert"} */
function gearGroupThemeMode(group, gearId) {
	if (!group || !gearId) {
		return "use";
	}
	const ref = findGroupGearRef(ensureGroupSettings(group), gearId);
	const mode = ref && ref.groupTheme;
	if (mode === "exempt" || mode === "invert") {
		return mode;
	}
	return "use";
}

function setGearGroupThemeMode(group, gearId, mode) {
	if (!group || !gearId) {
		return;
	}
	ensureGroupLine(group);
	const settings = ensureGroupSettings(group);
	const ref = findGroupGearRef(settings, gearId);
	if (!ref) {
		return;
	}
	ref.groupTheme = normalizeGroupGearThemeMode(mode);
}

/** Group line / title keys nested under settings (also accepted flat on patch). */
const GROUP_LINE_SETTINGS_KEYS = new Set(["displayName", "gearSize", "spacing", "stack", "gearIds"]);

const FILL_FROM_HIDDEN_MODES = ["", "alpha", "up", "down", "alphaUp", "alphaDown"];

/** Unfilled icon opacity for Alpha & Up / Alpha & Down — matches gear bar trough. */
const FILL_FROM_HIDDEN_TROUGH_ALPHA = 0.55;

const FILL_FROM_HIDDEN_GREY = "#9a9a9a";

function normalizeFillFromHidden(value) {
	const raw = String(value || "").trim();
	const lower = raw.toLowerCase();
	if (lower === "alphaup") {
		return "alphaUp";
	}
	if (lower === "alphadown") {
		return "alphaDown";
	}
	if (FILL_FROM_HIDDEN_MODES.includes(raw)) {
		return raw;
	}
	if (FILL_FROM_HIDDEN_MODES.includes(lower)) {
		return lower;
	}
	return "";
}

function normalizeStack(value) {
	const v = String(value || "").toLowerCase();
	if (v === "left" || v === "right" || v === "above" || v === "below") {
		return v;
	}
	if (v === "top") {
		return "above";
	}
	if (v === "bottom") {
		return "below";
	}
	return "below";
}

function usesRatio(src) {
	return src && (src.type === "percent" || src.type === "timer");
}

function ensureGroupSettings(group) {
	const gid = (group && group.id) || "?";
	// Migration Code for Transition from v1.01 or earlier to v1.1:
	// Legacy group options bag "style" becomes "settings" (never written back on save).
	let bag =
		group.settings && typeof group.settings === "object" && !Array.isArray(group.settings)
			? group.settings
			: null;
	if (!bag && group.style && typeof group.style === "object" && !Array.isArray(group.style)) {
		bag = group.style;
		noteMigration(`group ${gid} style → settings`);
	}
	bag = bag || {};
	delete group.style;
	const knownSettings = new Set([
		"displayName",
		"showLabel",
		"showIcon",
		"showNumber",
		"showLimiter",
		"barTrough",
		"fillFromHidden",
		"numberFormat",
		"useGroupColors",
		"iconColor",
		"barColor",
		"borderColor",
		"gearSize",
		"spacing",
		"stack",
		"gearIds"
	]);
	stripUnknownKeys(bag, knownSettings, "group.settings", {
		id: gid,
		legacySet: ["startColor", "endColor", "neutralIconMode", "exemptFromGroupColors", "groupTheme"],
		deleteUnknown: false
	});
	// Migration Code for Transition from v1.01 or earlier to v1.1:
	// Neutral icon colour removed — counts sample iconColor ramps; drop dead key (allowlist no longer keeps it, but deleteUnknown is false).
	if (Object.prototype.hasOwnProperty.call(bag, "neutralIconMode")) {
		delete bag.neutralIconMode;
		noteMigration(`group ${gid} drop neutralIconMode`);
	}
	// 1.20 WIP sibling settings.groupTheme map — drop without migrating (Invert may reset).
	if (Object.prototype.hasOwnProperty.call(bag, "groupTheme")) {
		delete bag.groupTheme;
	}
	noteMigrationIf(
		(Object.prototype.hasOwnProperty.call(bag, "startColor") ||
			Object.prototype.hasOwnProperty.call(bag, "endColor")) &&
			!String(bag.iconColor || "").trim(),
		`group ${gid} startColor/endColor → iconColor`
	);
	// Migration Code for Transition from v1.01 or earlier to v1.1:
	// Legacy root displayName (and older title key name) move under nested settings.displayName (never written on root again).
	// Prefer settings.displayName; else root displayName; else legacy root name.
	let displayName = "";
	if (Object.prototype.hasOwnProperty.call(bag, "displayName") && String(bag.displayName || "").trim()) {
		displayName = String(bag.displayName).trim();
	} else if (String(group.displayName || "").trim()) {
		displayName = String(group.displayName).trim();
		noteMigration(`group ${gid} root displayName → settings.displayName`);
	} else if (String(group.name || "").trim()) {
		displayName = String(group.name).trim();
		noteMigration(`group ${gid} root name → settings.displayName`);
	}
	delete group.displayName;
	delete group.name;
	// Migration Code for Transition from v1.01 or earlier to v1.1:
	// Legacy flat group line keys gearSize/spacing/stack move under nested "settings" (never written back flat on save).
	// Prefer settings.*; if missing, fall back to flat root keys.
	const gearSizeRaw = Object.prototype.hasOwnProperty.call(bag, "gearSize") ? bag.gearSize : group.gearSize;
	const spacingRaw = Object.prototype.hasOwnProperty.call(bag, "spacing") ? bag.spacing : group.spacing;
	const stackRaw = Object.prototype.hasOwnProperty.call(bag, "stack") ? bag.stack : group.stack;
	noteMigrationIf(
		!Object.prototype.hasOwnProperty.call(bag, "gearSize") && group.gearSize != null,
		`group ${gid} root gearSize → settings.gearSize`
	);
	noteMigrationIf(
		!Object.prototype.hasOwnProperty.call(bag, "spacing") && group.spacing != null,
		`group ${gid} root spacing → settings.spacing`
	);
	noteMigrationIf(
		!Object.prototype.hasOwnProperty.call(bag, "stack") && group.stack != null,
		`group ${gid} root stack → settings.stack`
	);
	delete group.gearSize;
	delete group.spacing;
	delete group.stack;
	// Migration Code for Transition from v1.01 or earlier to v1.1:
	// Legacy root gearIds move under nested settings.gearIds (never written on root again).
	// Prefer settings.gearIds; else root gearIds.
	// Accepts string[] or { id, groupTheme? }[] (bare strings coerced to { id }).
	let gearIds = [];
	if (Array.isArray(bag.gearIds)) {
		gearIds = normalizeGroupGearIds(bag.gearIds);
	} else if (Array.isArray(group.gearIds)) {
		gearIds = normalizeGroupGearIds(group.gearIds);
		noteMigration(`group ${gid} root gearIds → settings.gearIds`);
	}
	delete group.gearIds;
	// Migration Code for Transition from v1.01 or earlier to v1.1:
	// Builtin Vampiric Hunger gear id COG_Builtin_Bloodlust → COG_Builtin_VampiricHunger in gearIds.
	const oldBloodlustId =
		typeof gearIdFor === "function" ? gearIdFor("COG.Builtin", "Bloodlust") : "COG_Builtin_Bloodlust";
	const newVampiricId =
		typeof gearIdFor === "function" ? gearIdFor("COG.Builtin", "VampiricHunger") : "COG_Builtin_VampiricHunger";
	let remappedBloodlust = false;
	gearIds = gearIds.map((ref) => {
		if (String(ref.id || "").toLowerCase() === oldBloodlustId.toLowerCase()) {
			remappedBloodlust = true;
			return { id: newVampiricId, groupTheme: ref.groupTheme || "" };
		}
		return ref;
	});
	// Migration Code for Transition from v1.11 or earlier to v1.2:
	// Per-gear exemptFromGroupColors bool map → nested gearIds[].groupTheme = "exempt".
	if (Object.prototype.hasOwnProperty.call(bag, "exemptFromGroupColors")) {
		const legacy = bag.exemptFromGroupColors;
		let migrated = false;
		if (legacy && typeof legacy === "object" && !Array.isArray(legacy)) {
			for (const [id, on] of Object.entries(legacy)) {
				if (on !== true || !id) {
					continue;
				}
				const foldId =
					String(id).toLowerCase() === oldBloodlustId.toLowerCase() ? newVampiricId : id;
				if (String(id).toLowerCase() === oldBloodlustId.toLowerCase()) {
					remappedBloodlust = true;
				}
				const existing = gearIds.find((ref) => ref.id === foldId);
				if (existing) {
					if (!existing.groupTheme) {
						existing.groupTheme = "exempt";
						migrated = true;
					}
				} else {
					gearIds.push({ id: foldId, groupTheme: "exempt" });
					migrated = true;
				}
			}
		}
		delete bag.exemptFromGroupColors;
		if (migrated) {
			noteMigration(`group ${gid} exemptFromGroupColors → gearIds[].groupTheme`);
		}
	}
	if (remappedBloodlust) {
		noteMigration(`group ${gid} COG_Builtin_Bloodlust → COG_Builtin_VampiricHunger`);
	}
	group.settings = {
		displayName,
		showLabel: bag.showLabel === true,
		showIcon: bag.showIcon !== false,
		showNumber: bag.showNumber !== false,
		showLimiter: bag.showLimiter === true,
		barTrough: bag.barTrough === true,
		fillFromHidden: normalizeFillFromHidden(bag.fillFromHidden),
		numberFormat: normalizeNumberFormat(bag.numberFormat, "barPercent"),
		useGroupColors: bag.useGroupColors === true,
		iconColor: normalizeColorRampValue(bag.iconColor, bag.startColor, bag.endColor),
		barColor: normalizeColorRampValue(bag.barColor, "", ""),
		borderColor: String(bag.borderColor || ""),
		gearSize: gearSizeRaw,
		spacing: spacingRaw,
		stack: stackRaw,
		gearIds
	};
	return group.settings;
}

function ensureGroup(group) {
	if (!group) {
		return;
	}
	ensureGroupSettings(group);
	// Migration Code for Transition from v1.01 or earlier to v1.1:
	// Legacy root bool "visible" → visibility ""|"hud"|… (never kept as bool).
	if (typeof ensureEntityVisibility === "function") {
		ensureEntityVisibility(group);
	} else {
		group.visibility = group.visibility == null ? "hud" : group.visibility;
		delete group.visible;
	}
	// Migration Code for Transition from v1.01 or earlier to v1.1:
	// Legacy flat placement keys x/y/rotation move under nested "display" (never written back flat on save).
	migrateEntityDisplay(group, { x: DEFAULT_HUD_X, y: DEFAULT_HUD_Y, rotation: 0 });
}

function ensureGroupLine(group) {
	ensureGroup(group);
	const settings = ensureGroupSettings(group);
	if (group.display.rotation == null) {
		group.display.rotation = 0;
	}
	const size = Number(settings.gearSize);
	if (!Number.isFinite(size) || size <= 1) {
		settings.gearSize = DEFAULT_GEAR_SIZE;
	}
	const gap = Number(settings.spacing);
	if (!Number.isFinite(gap) || gap < 0 || (gap > 0 && gap <= 1)) {
		settings.spacing = DEFAULT_SPACING;
	}
	settings.stack = normalizeStack(settings.stack);
	settings.gearIds = normalizeGroupGearIds(settings.gearIds);
}

function groupFor(id) {
	return snapshot.groups.find((g) => g.id === id);
}

function groupIdForGear(gear) {
	if (!gear) {
		return "";
	}
	for (const group of snapshot.groups || []) {
		ensureGroupLine(group);
		if (findGroupGearRef(ensureGroupSettings(group), gear.id)) {
			return group.id;
		}
	}
	return "";
}

function removeGearFromAllGroups(gearId) {
	for (const group of snapshot.groups || []) {
		ensureGroupLine(group);
		const settings = ensureGroupSettings(group);
		settings.gearIds = settings.gearIds.filter((ref) => ref && ref.id !== gearId);
	}
}

function addGearToGroup(gearId, groupId) {
	if (!gearId || !groupId) {
		return;
	}
	removeGearFromAllGroups(gearId);
	const group = groupFor(groupId);
	if (!group) {
		return;
	}
	ensureGroupLine(group);
	const settings = ensureGroupSettings(group);
	if (!findGroupGearRef(settings, gearId)) {
		settings.gearIds.push({ id: gearId, groupTheme: "" });
	}
}

function pruneGroupMembership() {
	const gears = snapshot.gears || [];
	// Empty gear list would wipe every group's membership — refuse (bad/partial snapshot).
	if (!gears.length) {
		return;
	}
	const known = new Set(gears.map((g) => g.id));
	const placed = new Set();
	for (const group of snapshot.groups || []) {
		ensureGroupLine(group);
		const settings = ensureGroupSettings(group);
		settings.gearIds = settings.gearIds.filter((ref) => {
			const id = ref && ref.id;
			if (!id || !known.has(id) || placed.has(id)) {
				return false;
			}
			if (ref.groupTheme !== "exempt" && ref.groupTheme !== "invert") {
				ref.groupTheme = "";
			}
			placed.add(id);
			return true;
		});
	}
}

function ensureDefaultGroup() {
	if (!Array.isArray(snapshot.groups)) {
		snapshot.groups = [];
	}
	if (!snapshot.groups.some((g) => g.id === DEFAULT_GROUP_ID)) {
		const settings = defaultGroupSettings();
		settings.displayName = "Default Group";
		snapshot.groups.unshift({
			id: DEFAULT_GROUP_ID,
			locked: true,
			visibility: snapshot.general && snapshot.general.showDefaultGroup ? "hud" : "",
			display: { x: DEFAULT_HUD_X, y: DEFAULT_HUD_Y, rotation: 0, maxAlpha: 100 },
			settings
		});
	}
	const defaultGroup = snapshot.groups.find((g) => g.id === DEFAULT_GROUP_ID);
	defaultGroup.locked = true;
	ensureGroupSettings(defaultGroup).displayName = "Default Group";
	defaultGroup.visibility = snapshot.general && snapshot.general.showDefaultGroup ? "hud" : "";
	delete defaultGroup.visible;
}

function normalizeGroupsSnapshot() {
	ensureDefaultGroup();
	for (const group of snapshot.groups) {
		ensureGroup(group);
		ensureGroupSettings(group);
		ensureGroupLine(group);
	}
	pruneGroupMembership();
	// Migration Code for Transition from v1.01 or earlier to v1.1:
	// Legacy gear-root exemptFromGroupColors moves onto the owning group's gearIds entry
	// groupTheme = "exempt" (never written on the gear again). Legacy gear-root enabled is ignored.
	for (const gear of snapshot.gears || []) {
		const gearLabel = (gear && (gear.id || gear.varName)) || "?";
		if (gear && Object.prototype.hasOwnProperty.call(gear, "enabled")) {
			noteMigration(`gear ${gearLabel} ignored legacy root enabled`);
			delete gear.enabled;
		}
		if (!gear || !gear.exemptFromGroupColors) {
			if (gear) {
				delete gear.exemptFromGroupColors;
			}
			continue;
		}
		const gid = groupIdForGear(gear);
		const group = gid ? groupFor(gid) : null;
		if (group) {
			setGearGroupThemeMode(group, gear.id, "exempt");
			noteMigration(`gear ${gearLabel} exemptFromGroupColors → group ${group.id} gearIds[].groupTheme`);
		}
		delete gear.exemptFromGroupColors;
	}
}

function effectiveGroupId(gear) {
	return groupIdForGear(gear);
}

function gearsInGroup(groupId) {
	const group = groupFor(groupId);
	if (!group) {
		return [];
	}
	ensureGroupLine(group);
	return groupGearIdList(ensureGroupSettings(group))
		.map((id) => gearFor(id))
		.filter((g) => g);
}

/**
 * Effective visibility flags for mount.
 * Default Group is intentional: Show Default Group owns it (on → "hud", off → none).
 * Disk/editor `visibility` (including menu-only) is ignored for that locked line.
 */
function groupVisibility(group) {
	if (!group) {
		return "";
	}
	if (group.id === DEFAULT_GROUP_ID) {
		return snapshot.general && snapshot.general.showDefaultGroup ? "hud" : "";
	}
	return typeof normalizeVisibility === "function"
		? normalizeVisibility(group.visibility)
		: "hud";
}

function isGroupVisible(group) {
	return !visibilityIsNone(groupVisibility(group));
}

function pixelSize(group) {
	const v = Number(ensureGroupSettings(group).gearSize);
	if (!Number.isFinite(v) || v <= 1) {
		return 20;
	}
	return Math.max(4, Math.round(v));
}

function pixelSpacing(group) {
	const v = Number(ensureGroupSettings(group).spacing);
	if (!Number.isFinite(v) || v < 0) {
		return 10;
	}
	return Math.round(v);
}

function hudMembers(group, preview) {
	return gearsInGroup(group.id).filter((gear) => {
		const src = sourceFor(gear.sourceMod, gear.varName);
		if (!src) {
			return false;
		}
		if (isHudHidden(src, gear, group) && !preview) {
			return false;
		}
		return true;
	});
}

function groupLengthPx(group, count) {
	const size = pixelSize(group);
	const gap = pixelSpacing(group);
	const n = Math.max(0, count);
	if (n <= 0) {
		return size;
	}
	return n * size + (n - 1) * gap;
}

function groupMetrics(group, count) {
	const sizePx = pixelSize(group);
	return {
		lengthPx: groupLengthPx(group, count),
		sizePx,
		gapPx: pixelSpacing(group),
		rot: Number(group.display.rotation) || 0
	};
}

function hudGroupSelector(id) {
	return `.hud-group[data-id="${cssAttr(id)}"]`;
}

function findHudGroupEl(id, preferredHost) {
	const sel = hudGroupSelector(id);
	if (preferredHost) {
		const here = preferredHost.querySelector(sel);
		if (here) {
			return here;
		}
	}
	const frontRoot = document.getElementById("hud-front");
	const root = document.getElementById("hud");
	for (const host of [frontRoot, root]) {
		if (!host || host === preferredHost) {
			continue;
		}
		const el = host.querySelector(sel);
		if (el) {
			return el;
		}
	}
	return null;
}

function layoutHudGroup(el, group, count) {
	const n = count == null ? hudMembers(group, document.body.classList.contains("is-focused")).length : count;
	const m = groupMetrics(group, n);
	const left = `${(group.display.x ?? DEFAULT_HUD_X) * 100}%`;
	const top = `${(group.display.y ?? DEFAULT_HUD_Y) * 100}%`;
	const minW = n <= 0 ? `${m.sizePx}px` : "";
	const minH = `${m.sizePx}px`;
	const fontSize = `${Math.max(8, m.sizePx * 0.32)}px`;
	const rot = `${m.rot}deg`;
	const counter = `${-m.rot}deg`;
	const size = `${m.sizePx}px`;
	const gap = `${m.gapPx}px`;
	const maxA = String(maxAlphaFrac(group));
	const sig = `${left}|${top}|${minW}|${minH}|${fontSize}|${rot}|${size}|${gap}|${n}|${maxA}`;
	if (el.dataset.layoutSig === sig) {
		return;
	}
	el.dataset.layoutSig = sig;
	el.style.left = left;
	el.style.top = top;
	el.style.width = "";
	el.style.height = "";
	el.style.minWidth = minW;
	el.style.minHeight = minH;
	el.style.fontSize = fontSize;
	el.style.setProperty("--gear-size", size);
	el.style.setProperty("--gear-gap", gap);
	el.style.setProperty("--group-rot", rot);
	el.style.setProperty("--counter-rot", counter);
	applyHostMaxAlpha(el, group);
	// Prefer CSS vars over inline transform — Ultralight often drops the latter on first paint.
	el.style.transform = "";
}

function syncHudGroup(group) {
	const el = findHudGroupEl(group.id);
	if (el) {
		layoutHudGroup(el, group);
	}
}

/**
 * Ensure a .hud-group host (line + slots) exists in dest for this group.
 * Returns { groupEl, slots, created }.
 */
function ensureHudGroupHost(group, dest, visibility, isFront) {
	let groupEl = findHudGroupEl(group.id, dest);
	let created = false;
	if (!groupEl) {
		groupEl = document.createElement("div");
		groupEl.className = "hud-group";
		groupEl.dataset.id = group.id;
		const line = document.createElement("div");
		line.className = "hud-line";
		groupEl.appendChild(line);
		const slots = document.createElement("div");
		slots.className = "hud-slots";
		groupEl.appendChild(slots);
		dest.appendChild(groupEl);
		created = true;
	} else if (groupEl.parentElement !== dest) {
		dest.appendChild(groupEl);
		created = true;
	}
	groupEl.classList.toggle("is-preview", visibilityIsNone(visibility));
	groupEl.classList.toggle("is-front", isFront);
	groupEl.dataset.visibility = visibility;
	if (visibilityHasMenu(visibility)) {
		groupEl.dataset.visibilityMenu = "1";
	} else {
		delete groupEl.dataset.visibilityMenu;
	}
	let slots = groupEl.querySelector(".hud-slots");
	if (!slots) {
		slots = document.createElement("div");
		slots.className = "hud-slots";
		groupEl.appendChild(slots);
	}
	return { groupEl, slots, created };
}

/** Editor preview drag handles on a group host (or strip them in play). */
function syncHudGroupEditHandles(groupEl, preview) {
	if (!groupEl) {
		return;
	}
	if (preview) {
		if (!groupEl.querySelector(".hud-handle-rotate")) {
			const rotateHandle = document.createElement("div");
			rotateHandle.className = "hud-handle hud-handle-rotate";
			rotateHandle.addEventListener("pointerdown", (ev) => beginGroupDrag(ev, groupEl.dataset.id, "rotate"));
			groupEl.appendChild(rotateHandle);
			groupEl.addEventListener("pointerdown", (ev) => {
				if (ev.target.closest(".hud-handle")) {
					return;
				}
				beginGroupDrag(ev, groupEl.dataset.id, "move");
			});
		}
	} else {
		for (const handle of groupEl.querySelectorAll(".hud-handle")) {
			handle.remove();
		}
	}
}

/** Drop stale group hosts and keep root order aligned with snapshot.groups. */
function reconcileHudGroupHosts(root, frontRoot, keepGroups, preview) {
	const knownIds = new Set((snapshot.groups || []).map((g) => g.id));
	for (const host of [root, frontRoot]) {
		if (!host) {
			continue;
		}
		for (const groupEl of [...host.querySelectorAll(".hud-group")]) {
			const id = groupEl.dataset.id;
			if (!keepGroups.has(id)) {
				// Leave CSS-hidden HUD groups mounted across brief menu/load flashes.
				if (!hudVisible && !preview && knownIds.has(id)) {
					continue;
				}
				groupEl.remove();
				continue;
			}
			const isFront = preview && activeTab === "groups" && openGroupId === id;
			const belongsInFront = !!(isFront && frontRoot);
			const belongsHere = belongsInFront ? host === frontRoot : host === root;
			if (!belongsHere) {
				groupEl.remove();
			}
		}
	}
	// Groups are created as they first gain visible gears; keep DOM order = snapshot order.
	if (!root) {
		return;
	}
	let hostIndex = 0;
	for (const group of snapshot.groups) {
		if (!keepGroups.has(group.id)) {
			continue;
		}
		const isFront = preview && activeTab === "groups" && openGroupId === group.id;
		if (isFront && frontRoot) {
			continue;
		}
		const groupEl = findHudGroupEl(group.id, root);
		if (!groupEl || groupEl.parentElement !== root) {
			continue;
		}
		if (root.children[hostIndex] !== groupEl) {
			root.insertBefore(groupEl, root.children[hostIndex] || null);
		}
		hostIndex += 1;
	}
}

function beginGroupDrag(ev, groupId, mode) {
	ev.preventDefault();
	ev.stopPropagation();
	const group = groupFor(groupId);
	if (!group) {
		return;
	}
	const w = window.innerWidth || 1;
	selectEditorItem("group", group.id, { skipHud: true });
	const h = window.innerHeight || 1;
	drag = {
		kind: "group",
		id: group.id,
		mode,
		grabX: ev.clientX / w - (group.display.x ?? DEFAULT_HUD_X),
		grabY: ev.clientY / h - (group.display.y ?? DEFAULT_HUD_Y)
	};
	if (ev.currentTarget && ev.pointerId != null && ev.currentTarget.setPointerCapture) {
		ev.currentTarget.setPointerCapture(ev.pointerId);
	}
}

function onGroupPointerMove(ev) {
	const group = groupFor(drag.id);
	if (!group) {
		return;
	}
	if (drag.mode === "move") {
		group.display.x = clampPct((ev.clientX / window.innerWidth - drag.grabX) * 100, 0, 100) / 100;
		group.display.y = clampPct((ev.clientY / window.innerHeight - drag.grabY) * 100, 0, 100) / 100;
	} else if (drag.mode === "rotate") {
		const sx = (group.display.x ?? DEFAULT_HUD_X) * window.innerWidth;
		const sy = (group.display.y ?? DEFAULT_HUD_Y) * window.innerHeight;
		group.display.rotation = Math.atan2(ev.clientY - sy, ev.clientX - sx) * (180 / Math.PI);
	}
	syncHudGroup(group);
}

function patchGroup(id, patch, skipHud, live) {
	const group = groupFor(id);
	if (!group) {
		return;
	}
	if (group.locked && patch.id && patch.id !== DEFAULT_GROUP_ID) {
		return;
	}
	const settings = ensureGroupSettings(group);
	let changed = false;
	for (const [key, value] of Object.entries(patch)) {
		if (key === "settings" && value && typeof value === "object" && !Array.isArray(value)) {
			for (const [sk, sv] of Object.entries(value)) {
				if (settings[sk] !== sv) {
					changed = true;
					settings[sk] = sv;
				}
			}
			continue;
		}
		if (key === "display" && value && typeof value === "object" && !Array.isArray(value)) {
			const pos = entityDisplay(group);
			for (const [pk, pv] of Object.entries(value)) {
				if (pos[pk] !== pv) {
					changed = true;
					pos[pk] = pv;
				}
			}
			continue;
		}
		if (GROUP_LINE_SETTINGS_KEYS.has(key)) {
			if (settings[key] !== value) {
				changed = true;
				settings[key] = value;
			}
			continue;
		}
		if (group[key] !== value) {
			changed = true;
			group[key] = value;
		}
	}
	if (!changed) {
		if (live === false) {
			scheduleSave(true);
		}
		return;
	}
	group.settings = settings;
	ensureGroupLine(group);
	if (id === DEFAULT_GROUP_ID) {
		group.locked = true;
		settings.displayName = "Default Group";
		group.visibility = snapshot.general.showDefaultGroup ? "hud" : "";
		delete group.visible;
	}
	if (live === true) {
		if (!skipHud) {
			syncHudGroup(group);
		}
		return;
	}
	scheduleSave(true);
	if (!skipHud) {
		syncHudGroup(group);
		// live === false: colour commit — this group only (already synced).
		if (live !== false && !drag) {
			renderGears();
		}
	}
	if (Object.prototype.hasOwnProperty.call(patch, "displayName")) {
		renderEditor(true);
	}
}

function addGroup() {
	const n = snapshot.groups.filter((g) => g.id !== DEFAULT_GROUP_ID).length + 1;
	const id = `group_${Date.now().toString(36)}`;
	openGroupId = id;
	const settings = defaultGroupSettings();
	settings.displayName =
		typeof formatStockName === "function"
			? formatStockName("Group {num}", { num: n })
			: `Group ${n}`;
	snapshot.groups.push({
		id,
		locked: false,
		visibility: "hud",
		display: { x: DEFAULT_HUD_X, y: DEFAULT_HUD_Y, rotation: 0, maxAlpha: 100 },
		settings
	});
	selectEditorItem("group", id);
	renderGears();
	renderEditor(true);
}

function removeGroup(id) {
	if (id === DEFAULT_GROUP_ID) {
		return;
	}
	if (openGroupId === id) {
		openGroupId = DEFAULT_GROUP_ID;
	}
	snapshot.groups = snapshot.groups.filter((g) => g.id !== id);
	scheduleSave();
	renderGears();
	renderEditor(true);
}

function groupDisplayName(groupId) {
	const group = groupFor(groupId) || groupFor(DEFAULT_GROUP_ID);
	if (!group) {
		return typeof tName === "function" ? tName("Default Group") : "Default Group";
	}
	const settings = ensureGroupSettings(group);
	// Default Group is locked / uneditable — keep English on disk, translate at display time only
	// (pushStockEntityTitles skips id === "default" on purpose).
	if (group.id === DEFAULT_GROUP_ID) {
		const key = "Default Group";
		if (typeof resolveStockDisplayName === "function") {
			return resolveStockDisplayName(settings.displayName || key, key, {
				defaultsDisplayName: key
			});
		}
		return typeof tName === "function" ? tName(key) : key;
	}
	return settings.displayName || "Default Group";
}

function sourcesNotInGroup(groupId) {
	return (snapshot.sources || []).filter((src) => {
		const gear = gearBySource(src.sourceMod, src.varName);
		return !gear || effectiveGroupId(gear) !== groupId;
	});
}

function bindGroupPicker(card, groupId) {
	const addBtn = card.querySelector(".add-gear");
	if (addBtn) {
		addBtn.addEventListener("click", () => {
			const picker = card.querySelector(".group-picker");
			if (!picker || picker.hidden || pickerRoot !== card) {
				openPicker(card, groupId);
			} else {
				closePicker();
			}
		});
	}
	bindGearFilters(card);
}

function moveGearInGroup(id, dir) {
	const groupId = groupIdForGear(gearFor(id));
	const group = groupFor(groupId);
	if (!group) {
		return;
	}
	ensureGroupLine(group);
	const settings = ensureGroupSettings(group);
	const i = settings.gearIds.findIndex((ref) => ref && ref.id === id);
	const j = i + dir;
	if (i < 0 || j < 0 || j >= settings.gearIds.length) {
		return;
	}
	const next = settings.gearIds.slice();
	const tmp = next[i];
	next[i] = next[j];
	next[j] = tmp;
	settings.gearIds = next;
	scheduleSave();
	renderGears();
	renderEditor(true);
}

function renderGroups(body) {
	const bar = document.createElement("div");
	bar.className = "toolbar";
	const add = document.createElement("button");
	add.type = "button";
	add.className = "action";
	if (typeof setTranslatedText === "function") {
		setTranslatedText(add, "cog-add-group", "Add group");
	} else {
		add.textContent = "Add group";
	}
	add.addEventListener("click", addGroup);
	bar.appendChild(add);
	body.appendChild(bar);
	const intro = document.createElement("p");
	intro.className = "lede";
	if (typeof setTranslatedText === "function") {
		setTranslatedText(
			intro,
			"cog-groups-intro",
			"A group is a line that starts at X/Y. Size is the icon square, or the gear height when icons are off. Title and numbers sit away from the icon; the bar stays next to it. Stack chooses which side of the icon they sit on. Up/Down reorder the list — later groups draw on top of earlier ones."
		);
	} else {
		intro.textContent =
			"A group is a line that starts at X/Y. Size is the icon square, or the gear height when icons are off. Title and numbers sit away from the icon; the bar stays next to it. Stack chooses which side of the icon they sit on. Up/Down reorder the list — later groups draw on top of earlier ones.";
	}
	body.appendChild(intro);
	if (openGroupId && !snapshot.groups.some((g) => g.id === openGroupId)) {
		openGroupId = DEFAULT_GROUP_ID;
	}
	for (const group of snapshot.groups) {
		const members = gearsInGroup(group.id);
		const canRename = group.id !== DEFAULT_GROUP_ID;
		const details = document.createElement("details");
		details.className = "accordion group-acc";
		details.dataset.groupId = group.id;
		details.setAttribute("name", "cog-groups");
		details.open = openGroupId === group.id;
		details.classList.toggle("is-selected", openGroupId === group.id);
		details.innerHTML = `
			<summary>
				<span class="group-title"></span>
				<input class="name-field" data-role="displayName" spellcheck="false" hidden>
				<span class="end"></span>
			</summary>
			<div class="accordion-body">
				<label class="section-label">Group settings</label>
				<p class="lede" data-role="displayLede">Display</p>
				<div class="pos-row">
					<label class="pos-field"><span>X</span><input type="number" min="0" max="100" step="0.001" data-role="x"></label>
					<label class="pos-field"><span>Y</span><input type="number" min="0" max="100" step="0.001" data-role="y"></label>
					<label class="pos-field"><span>Rotation</span><input type="number" min="-180" max="180" step="1" data-role="rotation"></label>
					<label class="pos-field"><span>Size</span><input type="number" min="4" max="256" step="1" data-role="gearSize"></label>
					<label class="pos-field"><span>Spacing</span><input type="number" min="0" max="256" step="1" data-role="spacing"></label>
				</div>
				<div class="style-row">
					<label class="pos-field compact mid"><span>Stack</span>
						<select data-role="stack">
							<option value="right">Right of icon</option>
							<option value="left">Left of icon</option>
							<option value="above">Above icon</option>
							<option value="below">Below icon</option>
						</select>
					</label>
					<label class="pos-field compact wide"><span>Number Format</span>
						<select data-role="numberFormat">
							<option value="bar">Show bar</option>
							<option value="barPercent">Show bar and percentage</option>
							<option value="barTotal">Show bar and total</option>
							<option value="percent">Show percentage</option>
							<option value="total">Show total</option>
						</select>
					</label>
					<label class="pos-field compact mid" data-role="fillFromHiddenRow">
						<span class="field-title-row" data-role="fillFromHiddenTitle"><span>Fill from Hidden</span></span>
						<select data-role="fillFromHidden">
							<option value="">Off</option>
							<option value="alpha">Alpha</option>
							<option value="up">Up</option>
							<option value="down">Down</option>
							<option value="alphaUp">Alpha &amp; Up</option>
							<option value="alphaDown">Alpha &amp; Down</option>
						</select>
					</label>
					<label class="pos-field compact mid"><span>Max Alpha</span><input type="number" min="0" max="100" step="0.001" data-role="maxAlpha"></label>
					<label class="color-field compact" data-role="borderColorHost"></label>
				</div>
				<div class="style-row group-checks-row">
					<label class="check-row"><input type="checkbox" data-role="showLabel"> <span>Title</span></label>
					<label class="check-row"><input type="checkbox" data-role="showIcon"> <span>Icon</span></label>
					<label class="check-row"><input type="checkbox" data-role="showNumber"> <span>Show Number</span></label>
					<label class="check-row"><input type="checkbox" data-role="showLimiter"> <span>Show Limiter</span></label>
					<label class="check-row"><input type="checkbox" data-role="barTrough"> <span>Bar trough</span></label>
					<label class="check-row" data-role="useGroupColorsRow"><input type="checkbox" data-role="useGroupColors"> <span>Use Group Theme</span></label>
				</div>
				<div class="group-color-section" data-role="groupColors" hidden>
					<div class="color-row" data-role="groupColorFields"></div>
				</div>
				<hr class="editor-rule">
				<details class="accordion nested-acc" open>
					<summary>Gears (${members.length})</summary>
					<div class="accordion-body">
						<div class="toolbar group-add">
							<button type="button" class="action add-gear">Add gear</button>
						</div>
						<div class="group-picker" hidden>
							<div class="picker-filters">
								<label class="pos-field"><span>Type</span>
									<select class="filter-type">
										<option value="">All types</option>
										<option value="percent">Percent</option>
										<option value="count">Count</option>
										<option value="timer">Timer</option>
									</select>
								</label>
								<label class="pos-field"><span>Category</span>
									<select class="filter-category">
										<option value="">All categories</option>
									</select>
								</label>
							</div>
							<input class="picker-filter" type="text" placeholder="Filter by name…" autocomplete="off" spellcheck="false">
							<ul class="picker-list"></ul>
						</div>
						<div class="gear-list"></div>
					</div>
				</details>
			</div>`;
		const title = details.querySelector(".group-title");
		const nameInput = details.querySelector('[data-role="displayName"]');
		const groupSettings = ensureGroupSettings(group);
		nameInput.value = groupSettings.displayName || "";
		const end = details.querySelector(".end");
		title.textContent = groupDisplayName(group.id);
		if (canRename) {
			const edit = document.createElement("button");
			edit.type = "button";
			edit.className = "tiny";
			if (typeof setTranslatedText === "function") {
				setTranslatedText(edit, "cog-edit", "Edit");
			} else {
				edit.textContent = "Edit";
			}
			end.appendChild(edit);
			const finishRename = (save) => {
				if (!details.classList.contains("is-renaming")) {
					return;
				}
				details.classList.remove("is-renaming");
				restoreRenameField(nameInput);
				nameInput.hidden = true;
				title.hidden = false;
				if (save) {
					const next = nameInput.value.trim() || ensureGroupSettings(group).displayName;
					patchGroup(group.id, { displayName: next });
					title.textContent = groupDisplayName(group.id);
				} else {
					nameInput.value = ensureGroupSettings(group).displayName || "";
				}
			};
			edit.addEventListener("click", () => {
				selectEditorItem("group", group.id);
				details.classList.add("is-renaming");
				title.hidden = true;
				nameInput.hidden = false;
				nameInput.value = ensureGroupSettings(group).displayName || "";
				parkRenameFieldForEdit(details, nameInput);
				nameInput.focus();
				nameInput.select();
			});
			bindAccordionRenameKeys(nameInput, finishRename);
			stopHeaderToggle(edit);
			nameInput.addEventListener("pointerdown", (ev) => ev.stopPropagation());
			nameInput.addEventListener("click", (ev) => ev.stopPropagation());
		}
		if (group.id !== DEFAULT_GROUP_ID) {
			const groupIndex = snapshot.groups.findIndex((g) => g.id === group.id);
			appendStackOrderButtons(end, {
				upDisabled: groupIndex <= 1,
				downDisabled: groupIndex < 0 || groupIndex >= snapshot.groups.length - 1,
				onUp: () => moveGroupInList(group.id, -1),
				onDown: () => moveGroupInList(group.id, 1)
			});
		}
		if (group.locked || group.id === DEFAULT_GROUP_ID) {
			const note = document.createElement("span");
			note.className = "locked-note";
			if (typeof setTranslatedText === "function") {
				setTranslatedText(note, "cog-cannot-delete", "Cannot delete");
			} else {
				note.textContent = "Cannot delete";
			}
			end.appendChild(note);
		} else {
			const del = document.createElement("button");
			del.type = "button";
			del.className = "remove";
			if (typeof setTranslatedText === "function") {
				setTranslatedText(del, "cog-delete", "Delete");
			} else {
				del.textContent = "Delete";
			}
			del.addEventListener("click", () => removeGroup(group.id));
			end.appendChild(del);
			stopHeaderToggle(del);
		}
		const sectionLabel = details.querySelector(".section-label");
		if (typeof setTranslatedText === "function") {
			setTranslatedText(sectionLabel, "cog-group-settings", "Group settings");
			setTranslatedText(details.querySelector('[data-role="displayLede"]'), "cog-display", "Display");
		}
		// X/Y are single letters — leave untagged.

		tagFieldLabel(details.querySelector('[data-role="rotation"]')?.closest("label"), "cog-rotation", "Rotation");
		tagFieldLabel(details.querySelector('[data-role="maxAlpha"]')?.closest("label"), "cog-max-alpha", "Max Alpha");
		tagFieldLabel(details.querySelector('[data-role="gearSize"]')?.closest("label"), "cog-size", "Size");
		tagFieldLabel(details.querySelector('[data-role="spacing"]')?.closest("label"), "cog-spacing", "Spacing");
		const stackField = details.querySelector('[data-role="stack"]')?.closest("label");
		tagFieldLabel(stackField, "cog-stack", "Stack");
		tagSelectOptions(details.querySelector('[data-role="stack"]'), {
			right: ["cog-right-of-icon", "Right of icon"],
			left: ["cog-left-of-icon", "Left of icon"],
			above: ["cog-above-icon", "Above icon"],
			below: ["cog-below-icon", "Below icon"]
		});
		const numberFormatField = details.querySelector('[data-role="numberFormat"]')?.closest("label");
		tagFieldLabel(numberFormatField, "cog-number-format", "Number Format");
		tagSelectOptions(details.querySelector('[data-role="numberFormat"]'), {
			bar: ["cog-number-format-bar", "Show bar"],
			barPercent: ["cog-number-format-bar-percent", "Show bar and percentage"],
			barTotal: ["cog-group-number-format-bar-total", "Show bar and total"],
			percent: ["cog-number-format-percent", "Show percentage"],
			total: ["cog-group-number-format-total", "Show total"]
		});
		const fillTitle = details.querySelector('[data-role="fillFromHiddenTitle"]');
		const fillTitleLabel = fillTitle && fillTitle.querySelector(":scope > span");
		if (typeof setTranslatedText === "function") {
			setTranslatedText(fillTitleLabel, "cog-fill-from-hidden", "Fill from Hidden");
		}
		tagSelectOptions(details.querySelector('[data-role="fillFromHidden"]'), {
			"": ["cog-off", "Off"],
			alpha: ["cog-alpha", "Alpha"],
			up: ["cog-up", "Up"],
			down: ["cog-down", "Down"],
			alphaUp: ["cog-alpha-up", "Alpha & Up"],
			alphaDown: ["cog-alpha-down", "Alpha & Down"]
		});
		const tagCheckSpan = (role, tag, fallback) => {
			const input = details.querySelector(`[data-role="${role}"]`);
			const span = input && input.parentElement && input.parentElement.querySelector(":scope > span");
			if (typeof setTranslatedText === "function") {
				setTranslatedText(span, tag, fallback);
			} else if (span) {
				span.textContent = fallback;
			}
		};
		tagCheckSpan("showLabel", "cog-title", "Title");
		tagCheckSpan("showIcon", "cog-icon", "Icon");
		tagCheckSpan("showNumber", "cog-show-number", "Show Number");
		tagCheckSpan("showLimiter", "cog-show-limiter", "Show Limiter");
		tagCheckSpan("barTrough", "cog-bar-trough", "Bar trough");
		tagCheckSpan("useGroupColors", "cog-use-group-colours", "Use Group Theme");
		const gearsSummary = details.querySelector(".nested-acc > summary");
		const gearsCountVars = { count: members.length };
		if (typeof setTranslatedText === "function") {
			setTranslatedText(gearsSummary, "cog-gears-count", "Gears ({count})");
			gearsSummary.setAttribute("data-translation-vars", JSON.stringify(gearsCountVars));
			gearsSummary.textContent =
				typeof tf === "function"
					? tf("cog-gears-count", "Gears ({count})", gearsCountVars)
					: `Gears (${members.length})`;
		} else if (gearsSummary) {
			gearsSummary.textContent = `Gears (${members.length})`;
		}
		const addGearBtn = details.querySelector(".add-gear");
		if (typeof setTranslatedText === "function") {
			setTranslatedText(addGearBtn, "cog-add-gear", "Add gear");
		}
		tagFieldLabel(details.querySelector(".filter-type")?.closest("label"), "cog-type", "Type");
		tagSelectOptions(details.querySelector(".filter-type"), {
			"": ["cog-all-types", "All types"],
			percent: ["cog-percent", "Percent"],
			count: ["cog-count", "Count"],
			timer: ["cog-timer", "Timer"]
		});
		tagFieldLabel(details.querySelector(".filter-category")?.closest("label"), "cog-category", "Category");
		tagSelectOptions(details.querySelector(".filter-category"), {
			"": ["cog-all-categories", "All categories"]
		});
		const pickerFilter = details.querySelector(".picker-filter");
		if (typeof setTranslatedPlaceholder === "function") {
			setTranslatedPlaceholder(pickerFilter, "cog-filter-by-name", "Filter by name…");
		}
		bindExclusiveGroup(details);
		bindNumberField(details.querySelector('[data-role="x"]'), {
			suffix: "%",
			parse: (raw) => {
				if (String(raw).trim() === "" || raw === "." || raw === "-") {
					return null;
				}
				const v = Number(raw);
				return Number.isFinite(v) ? clampPct(v, 0, 100) : null;
			},
			apply: (v) => patchGroup(group.id, { display: { x: v / 100 } }),
			current: () => (groupFor(group.id)?.display?.x ?? DEFAULT_HUD_X) * 100
		});
		bindNumberField(details.querySelector('[data-role="y"]'), {
			suffix: "%",
			parse: (raw) => {
				if (String(raw).trim() === "" || raw === "." || raw === "-") {
					return null;
				}
				const v = Number(raw);
				return Number.isFinite(v) ? clampPct(v, 0, 100) : null;
			},
			apply: (v) => patchGroup(group.id, { display: { y: v / 100 } }),
			current: () => (groupFor(group.id)?.display?.y ?? DEFAULT_HUD_Y) * 100
		});
		bindNumberField(details.querySelector('[data-role="rotation"]'), {
			suffix: "°",
			parse: (raw) => {
				if (String(raw).trim() === "" || raw === "-" || raw === "." || raw === "-.") {
					return null;
				}
				const v = Number(raw);
				return Number.isFinite(v) ? v : null;
			},
			apply: (v) => patchGroup(group.id, { display: { rotation: v } }),
			format: (v) => (Number(v) || 0).toFixed(1),
			current: () => groupFor(group.id)?.display?.rotation || 0
		});
		bindNumberField(details.querySelector('[data-role="maxAlpha"]'), {
			suffix: "%",
			parse: (raw) => {
				if (String(raw).trim() === "" || raw === "." || raw === "-") {
					return null;
				}
				const v = Number(raw);
				return Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : null;
			},
			apply: (v) => patchGroup(group.id, { display: { maxAlpha: v } }),
			current: () => {
				const a = Number(groupFor(group.id)?.display?.maxAlpha);
				return Number.isFinite(a) ? a : 100;
			}
		});
		bindNumberField(details.querySelector('[data-role="gearSize"]'), {
			suffix: "px",
			parse: (raw) => (String(raw).trim() === "" ? null : clampPx(raw, 4, 256)),
			apply: (v) => patchGroup(group.id, { gearSize: v }),
			decimals: 0,
			current: () => pixelSize(groupFor(group.id) || group)
		});
		bindNumberField(details.querySelector('[data-role="spacing"]'), {
			suffix: "px",
			parse: (raw) => (String(raw).trim() === "" ? null : clampPx(raw, 0, 256)),
			apply: (v) => patchGroup(group.id, { spacing: v }),
			decimals: 0,
			current: () => pixelSpacing(groupFor(group.id) || group)
		});
		const stackSel = details.querySelector('[data-role="stack"]');
		stackSel.value = normalizeStack(ensureGroupSettings(group).stack);
		stackSel.addEventListener("change", () => patchGroup(group.id, { stack: normalizeStack(stackSel.value) }));
		const xInput = details.querySelector('[data-role="x"]');
		const yInput = details.querySelector('[data-role="y"]');
		const rotInput = details.querySelector('[data-role="rotation"]');
		const maxAlphaInput = details.querySelector('[data-role="maxAlpha"]');
		const sizeInput = details.querySelector('[data-role="gearSize"]');
		const gapInput = details.querySelector('[data-role="spacing"]');
		xInput.value = fmtPct((group.display.x ?? DEFAULT_HUD_X) * 100);
		yInput.value = fmtPct((group.display.y ?? DEFAULT_HUD_Y) * 100);
		rotInput.value = (Number(group.display.rotation) || 0).toFixed(1);
		{
			const a = Number(group.display.maxAlpha);
			maxAlphaInput.value = fmtPct(Number.isFinite(a) ? a : 100);
		}
		sizeInput.value = String(pixelSize(group));
		gapInput.value = String(pixelSpacing(group));
		const catSel = details.querySelector(".filter-category");
		refreshCategorySelects(details);
		const style = ensureGroupSettings(group);
		const labelBox = details.querySelector('[data-role="showLabel"]');
		const iconBox = details.querySelector('[data-role="showIcon"]');
		const numberBox = details.querySelector('[data-role="showNumber"]');
		const limiterBox = details.querySelector('[data-role="showLimiter"]');
		const troughBox = details.querySelector('[data-role="barTrough"]');
		const fadeSel = details.querySelector('[data-role="fillFromHidden"]');
		const fadeRow = details.querySelector('[data-role="fillFromHiddenRow"]');
		const modeSel = details.querySelector('[data-role="numberFormat"]');
		const useColorsBox = details.querySelector('[data-role="useGroupColors"]');
		const useColorsRow = details.querySelector('[data-role="useGroupColorsRow"]');
		const colorSection = details.querySelector('[data-role="groupColors"]');
		const colorFields = details.querySelector('[data-role="groupColorFields"]');
		labelBox.checked = style.showLabel;
		iconBox.checked = style.showIcon;
		numberBox.checked = style.showNumber;
		if (limiterBox) {
			limiterBox.checked = style.showLimiter === true;
		}
		troughBox.checked = style.barTrough;
		fadeSel.value = style.fillFromHidden || "";
		modeSel.value = style.numberFormat;
		useColorsBox.checked = style.useGroupColors;
		colorSection.hidden = !style.useGroupColors;
		if (fadeRow) {
			const fadeTitle = details.querySelector('[data-role="fillFromHiddenTitle"]') || fadeRow;
			fadeTitle.appendChild(
				makeInfoTip(
					"How percent/timer gears look while shown under Hide when. Hide when still removes the gear when its condition is met. Off = hard hide only. Alpha fades opacity toward the threshold. Up/Down fill a greyscale icon from the bottom or top (soft seam). Alpha & Up/Down also fade the unfilled area to bar-trough opacity. GIF/WebP fill uses native colours when icon ends are blank. Counts still hard-hide.",
					"cog-group-fill-from-hidden-tip"
				)
			);
		}
		if (useColorsRow) {
			useColorsRow.appendChild(
				makeInfoTip(
					"When on, gears in this group use the icon and bar colour maps below. Per-gear Group Theme can Use the maps, Exempt to the gear's own palette, or Invert the colour order (good-at-0% vs good-at-100%). Empty stops fall back to General (GIF/WebP icons stay native when icon colour is empty).",
					"cog-group-use-colours-tip"
				)
			);
		}
		const borderHost = details.querySelector('[data-role="borderColorHost"]');
		if (borderHost) {
			const borderField = makeGroupColorField(
				"Border & Text",
				group.id,
				"borderColor",
				style.borderColor,
				themeBorder()
			);
			borderField.classList.add("compact");
			tagFieldLabel(borderField, "cog-border-and-text", "Border & Text");
			borderHost.replaceWith(borderField);
		}
		const currentStyle = () => {
			const live = ensureGroupSettings(groupFor(group.id) || group);
			return { ...live };
		};
		const writeStyle = (patch) => {
			const live = currentStyle();
			patchGroup(group.id, {
				settings: {
					...live,
					showLabel: labelBox.checked,
					showIcon: iconBox.checked,
					showNumber: numberBox.checked,
					showLimiter: !!(limiterBox && limiterBox.checked),
					barTrough: troughBox.checked,
					fillFromHidden: normalizeFillFromHidden(fadeSel.value),
					numberFormat: normalizeNumberFormat(modeSel.value, "barPercent"),
					useGroupColors: useColorsBox.checked,
					...(patch || {})
				}
			});
		};
		labelBox.addEventListener("change", () => writeStyle());
		iconBox.addEventListener("change", () => writeStyle());
		numberBox.addEventListener("change", () => writeStyle());
		if (limiterBox) {
			limiterBox.addEventListener("change", () => writeStyle());
		}
		troughBox.addEventListener("change", () => writeStyle());
		fadeSel.addEventListener("change", () => writeStyle());
		modeSel.addEventListener("change", () => writeStyle());
		useColorsBox.addEventListener("change", () => {
			colorSection.hidden = !useColorsBox.checked;
			writeStyle();
			renderEditor(true);
		});
		colorFields.classList.add("color-ramp-stack");
		const groupIconRampTip =
			"Icon stop values are shared by every gear on this line. Percent and timer gears only use stops up to 100 (at 100% they take the last stop at or below 100). Count gears use the same map past 100. Empty inherits the General backup.";
		const groupBarRampTip =
			"Bar stops are always percentages (0–100). Percent and timer gears sample by fill; counts do not show a bar. Empty inherits the General backup.";
		const groupIconRampOpts = { axis: "count", hideHint: true };
		const groupBarRampOpts = { axis: "percent", hideHint: true };
		const tagColorRamp = (editor, headingTag, headingFallback, tipText, tipTag) => {
			const heading = editor.querySelector(".color-ramp-heading");
			if (heading && typeof setTranslatedText === "function") {
				setTranslatedText(heading, headingTag, headingFallback);
			}
			if (heading) {
				const headingRow = document.createElement("div");
				headingRow.className = "color-ramp-heading-row";
				heading.replaceWith(headingRow);
				headingRow.appendChild(heading);
				headingRow.appendChild(makeInfoTip(tipText, tipTag));
			}
			return editor;
		};
		colorFields.appendChild(
			tagColorRamp(
				makeColorRampEditor(
					"Icon colours",
					style.iconColor,
					themeIconColor(),
					(ramp, live) => {
						const liveGroup = groupFor(group.id);
						if (!liveGroup) {
							return;
						}
						patchGroup(
							group.id,
							{ settings: { ...ensureGroupSettings(liveGroup), iconColor: ramp } },
							false,
							live
						);
					},
					groupIconRampOpts
				),
				"cog-icon-colours",
				"Icon colours",
				groupIconRampTip,
				"cog-group-icon-colour-ramp-tip"
			)
		);
		colorFields.appendChild(
			tagColorRamp(
				makeColorRampEditor(
					"Bar colours",
					style.barColor,
					themeFill(),
					(ramp, live) => {
						const liveGroup = groupFor(group.id);
						if (!liveGroup) {
							return;
						}
						patchGroup(
							group.id,
							{ settings: { ...ensureGroupSettings(liveGroup), barColor: ramp } },
							false,
							live
						);
					},
					groupBarRampOpts
				),
				"cog-bar-colours",
				"Bar colours",
				groupBarRampTip,
				"cog-group-bar-colour-ramp-tip"
			)
		);
		enhanceSelects(details);
		const list = details.querySelector(".gear-list");
		if (!members.length) {
			const empty = document.createElement("p");
			empty.className = "lede";
			if (typeof setTranslatedText === "function") {
				setTranslatedText(empty, "cog-no-gears-on-line", "No gears on this line yet.");
			} else {
				empty.textContent = "No gears on this line yet.";
			}
			list.appendChild(empty);
		}
		members.forEach((gear, index) => {
			const src = sourceFor(gear.sourceMod, gear.varName);
			const row = document.createElement("div");
			row.className = "gear-item";
			row.innerHTML = `
				<div class="gear-copy">
					<strong></strong>
					<div class="meta"></div>
				</div>
				<label class="pos-field compact gear-group-theme">
					<span>Group Theme</span>
					<select data-role="groupTheme">
						<option value="use">Use</option>
						<option value="exempt">Exempt</option>
						<option value="invert">Invert</option>
					</select>
				</label>
				<button type="button" class="tiny" data-role="up">Up</button>
				<button type="button" class="tiny" data-role="down">Down</button>
				<button type="button" class="tiny" data-role="remove">Remove</button>`;
			row.querySelector("strong").textContent = sourceTitle(src, gear.varName, gear);
			row.querySelector(".meta").textContent = sourceMeta(src);
			const themeLabel = row.querySelector(".gear-group-theme > span");
			const themeSel = row.querySelector('[data-role="groupTheme"]');
			if (typeof setTranslatedText === "function") {
				setTranslatedText(themeLabel, "cog-gear-group-theme", "Group Theme");
				setTranslatedText(themeSel.querySelector('option[value="use"]'), "cog-gear-group-theme-use", "Use");
				setTranslatedText(
					themeSel.querySelector('option[value="exempt"]'),
					"cog-gear-group-theme-exempt",
					"Exempt"
				);
				setTranslatedText(
					themeSel.querySelector('option[value="invert"]'),
					"cog-gear-group-theme-invert",
					"Invert"
				);
				setTranslatedText(row.querySelector('[data-role="up"]'), "cog-up", "Up");
				setTranslatedText(row.querySelector('[data-role="down"]'), "cog-down", "Down");
				setTranslatedText(row.querySelector('[data-role="remove"]'), "cog-remove", "Remove");
			}
			themeSel.value = gearGroupThemeMode(group, gear.id);
			themeSel.disabled = !style.useGroupColors;
			themeSel.addEventListener("change", () => {
				const liveGroup = groupFor(group.id) || group;
				setGearGroupThemeMode(liveGroup, gear.id, themeSel.value);
				patchGroup(group.id, {
					settings: {
						gearIds: ensureGroupSettings(liveGroup).gearIds.map((ref) => ({
							id: ref.id,
							...(ref.groupTheme === "exempt" || ref.groupTheme === "invert"
								? { groupTheme: ref.groupTheme }
								: {})
						}))
					}
				});
			});
			row.querySelector('[data-role="up"]').disabled = index === 0;
			row.querySelector('[data-role="down"]').disabled = index === members.length - 1;
			row.querySelector('[data-role="up"]').addEventListener("click", () => moveGearInGroup(gear.id, -1));
			row.querySelector('[data-role="down"]').addEventListener("click", () => moveGearInGroup(gear.id, 1));
			row.querySelector('[data-role="remove"]').addEventListener("click", () => removeGear(gear.id));
			list.appendChild(row);
		});
		if (typeof enhanceSelects === "function") {
			enhanceSelects(list);
		}
		bindGroupPicker(details, group.id);
		body.appendChild(details);
	}
}

function makeGroupColorField(label, groupId, key, value, fallback) {
	return makeOptionalColorField(label, value, fallback, (hex, live) => {
		const group = groupFor(groupId);
		if (!group) {
			return;
		}
		const settings = { ...ensureGroupSettings(group), [key]: hex };
		patchGroup(groupId, { settings }, false, live);
	});
}

function bindExclusiveGroup(details) {
	details.addEventListener("toggle", () => {
		if (selectionSyncLock) {
			return;
		}
		if (!details.open) {
			if (details.classList.contains("is-renaming")) {
				details.open = true;
				return;
			}
			if (openGroupId === details.dataset.groupId) {
				selectEditorItem("", "");
			}
			if (pickerRoot && details.contains(pickerRoot)) {
				closePicker();
			}
			return;
		}
		selectEditorItem("group", details.dataset.groupId || "");
	});
}

