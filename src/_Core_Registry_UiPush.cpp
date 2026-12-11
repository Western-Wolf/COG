#include "pch.h"
#include "_Core_Registry.h"
#include "_Core_Registry_Json.h"
#include "_Core_HudSuppress.h"
#include "_Gears_LiveStats.h"
#include "_Gizmo_Feed.h"
#include "_Gizmo_Feed_SourceActiveEffects.h"
#include "_Gizmo_Feed_SourceSkills.h"
#include "_Gizmo_Feed_SourceInventory.h"
#include "_Gizmo_Feed_Sources.h"
#include "_Gizmo_Storage.h"
#include "_UI_CogUi.h"
#include "_Core_Json.h"
#include "_Core_ProductVersion.h"
#include "_Gate_Server.h"

#include <chrono>

#include "RE/C/Calendar.h"
#include "RE/S/Sky.h"
#include "RE/T/TESClimate.h"

#include <algorithm>
#include <cctype>
#include <filesystem>
#include <fstream>
#include <iterator>
#include <sstream>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

using CogRegistryJson::AppendGauge;
using CogRegistryJson::AppendGear;
using CogRegistryJson::AppendGizmo;
using CogRegistryJson::AppendGroup;
using CogRegistryJson::EscapeJson;
using CogRegistryJson::Lower;
using CogRegistryJson::NormalizeGizmoVisibility;

namespace
{
	std::string SkyModeKey(RE::Sky::Mode mode)
	{
		switch (mode) {
		case RE::Sky::Mode::kInterior:
			return "interior";
		case RE::Sky::Mode::kSkyDomeOnly:
			return "skydome";
		case RE::Sky::Mode::kFull:
			return "full";
		default:
			return "none";
		}
	}

	float ClimateHour(std::uint8_t timingByte)
	{
		return static_cast<float>(timingByte) / 6.0f;
	}

	float WrapHours(float hour)
	{
		while (hour < 0.0f) {
			hour += 24.0f;
		}
		while (hour >= 24.0f) {
			hour -= 24.0f;
		}
		return hour;
	}

	float HoursBetween(float fromHour, float toHour)
	{
		return WrapHours(toHour - fromHour);
	}

	float BodyArcFromHour(float hour, float riseBegin, float setEnd)
	{
		if (hour < riseBegin || hour >= setEnd) {
			return -1.0f;
		}
		const auto span = setEnd - riseBegin;
		if (span <= 0.0f) {
			return 0.5f;
		}
		return std::clamp((hour - riseBegin) / span, 0.0f, 1.0f);
	}

	float MoonArcFromHour(float hour, float orbitHours)
	{
		if (orbitHours <= 0.0f) {
			return 0.0f;
		}
		const auto wrapped = std::fmod(hour, orbitHours);
		return static_cast<float>(wrapped / orbitHours);
	}

	void WriteCelestialJson(std::ostringstream& o, const RE::Calendar* cal, const RE::Sky* sky)
	{
		bool sunActive = false;
		bool masserActive = false;
		bool secundaActive = false;
		int masserPhase = 0;
		int secundaPhase = 0;
		float sunArc = -1.0f;
		float masserArc = -1.0f;
		float secundaArc = -1.0f;
		std::string skyMode = "none";

		if (sky) {
			skyMode = SkyModeKey(sky->mode.get());
		}

		if (cal) {
			const auto dayIndex = static_cast<int>(std::floor(cal->GetDaysPassed()));
			auto phaseLen = 3;
			if (sky && sky->currentClimate) {
				phaseLen = (std::max)(1, static_cast<int>(sky->currentClimate->timing.GetPhaseLength()));
			}
			masserPhase = (dayIndex / phaseLen) % 8;
			secundaPhase = masserPhase;

			const auto hour = cal->GetHour();
			const auto& timing = sky && sky->currentClimate ? sky->currentClimate->timing : RE::TESClimate::Timing{};
			const auto sunriseBegin = ClimateHour(timing.sunrise.begin);
			const auto sunsetEnd = ClimateHour(timing.sunset.end);
			sunActive = hour >= sunriseBegin && hour < sunsetEnd;
			sunArc = BodyArcFromHour(hour, sunriseBegin, sunsetEnd);
			if (!sunActive) {
				sunArc = -1.0f;
			}

			const bool nighttime = hour < sunriseBegin || hour >= sunsetEnd;
			const bool includesMasser = sky && sky->currentClimate && sky->currentClimate->timing.IncludesMasser();
			const bool includesSecunda = sky && sky->currentClimate && sky->currentClimate->timing.IncludesSecunda();
			masserActive = includesMasser && nighttime;
			secundaActive = includesSecunda && nighttime;
			if (masserActive) {
				masserArc = MoonArcFromHour(hour, 24.0f);
			}
			if (secundaActive) {
				secundaArc = MoonArcFromHour(hour, 20.0f);
			}
		}

		o << "\"celestial\":{"
		  << "\"skyMode\":\"" << EscapeJson(skyMode) << "\""
		  << ",\"sunActive\":" << (sunActive ? "true" : "false")
		  << ",\"masserActive\":" << (masserActive ? "true" : "false")
		  << ",\"secundaActive\":" << (secundaActive ? "true" : "false")
		  << ",\"sunVisible\":" << (sunActive ? "true" : "false")
		  << ",\"masserVisible\":" << (masserActive ? "true" : "false")
		  << ",\"secundaVisible\":" << (secundaActive ? "true" : "false")
		  << ",\"masserPhase\":" << masserPhase << ",\"secundaPhase\":" << secundaPhase
		  << ",\"sunArc\":" << sunArc << ",\"masserArc\":" << masserArc << ",\"secundaArc\":" << secundaArc
		  << "}";
	}

	void WriteGameTimeJson(std::ostringstream& o, const RE::Calendar* cal, const RE::Sky* sky)
	{
		o << "\"gameTime\":{";
		if (cal) {
			o << "\"value\":" << cal->GetCurrentGameTime() << ",\"year\":" << cal->GetYear()
			  << ",\"month\":" << cal->GetMonth() << ",\"day\":" << cal->GetDay()
			  << ",\"hour\":" << cal->GetHour() << ",\"minute\":" << cal->GetMinutes()
			  << ",\"monthName\":\"" << EscapeJson(cal->GetMonthName()) << "\",\"dayName\":\""
			  << EscapeJson(cal->GetDayName()) << "\",\"ordinalSuffix\":\""
			  << EscapeJson(cal->GetOrdinalSuffix()) << "\",";
		} else {
			o << "\"value\":0,\"year\":0,\"month\":0,\"day\":0,\"hour\":0,\"minute\":0,"
			  << "\"monthName\":\"\",\"dayName\":\"\",\"ordinalSuffix\":\"\",";
		}
		WriteCelestialJson(o, cal, sky);
		o << "}";
	}
}

void CogRegistry::PushImportedIconsToUi()
{
	if (!CogUi::HasView()) {
		return;
	}
	std::string json;
	{
		std::lock_guard lock(_mutex);
		std::vector<std::pair<std::string, std::string>> sorted(_importedIcons.begin(), _importedIcons.end());
		std::sort(sorted.begin(), sorted.end(), [](const auto& a, const auto& b) {
			if (a.second != b.second) {
				return a.second < b.second;
			}
			return a.first < b.first;
		});
		std::ostringstream o;
		o << "{\"icons\":[";
		bool first = true;
		for (const auto& [path, section] : sorted) {
			if (!first) {
				o << ",";
			}
			first = false;
			o << "{\"path\":\"" << EscapeJson(path) << "\",\"section\":\"" << EscapeJson(section) << "\"}";
		}
		o << "]}";
		json = o.str();
	}
	CogUi::Interop("applyImportedIcons", json);
}

std::string CogRegistry::BuildSnapshotJson()
{
	std::lock_guard lock(_mutex);
	EnsureDefaultGroup();
	RefreshLiveUnlocked();
	const bool emitCatalog = _catalogDirty;
	if (emitCatalog) {
		_catalogDirty = false;
	}
	_layoutDirty = false;
	const auto* sky = RE::Sky::GetSingleton();
	const auto* cal = RE::Calendar::GetSingleton();
	std::ostringstream o;
	// languages early (en-CA + codes discovered from loaded translation JSON). Full
	// catalogs go via applyTranslationCatalogs — keep them out of this payload so
	// Interop size limits cannot drop locales when the entity snapshot is huge.
	{
		std::vector<std::string> languages;
		languages.push_back("en-CA");
		CogTranslations::CollectLanguages(_translations, languages);
		for (const auto& [typeId, cat] : _gizmoTranslations) {
			(void)typeId;
			CogTranslations::CollectLanguages(cat, languages);
		}
		std::sort(languages.begin(), languages.end());
		languages.erase(std::unique(languages.begin(), languages.end()), languages.end());
		o << "{\"version\":\"" << EscapeJson(CogProductVersionString()) << "\",\"languages\":[";
		bool firstLang = true;
		for (const auto& lang : languages) {
			if (!firstLang) {
				o << ",";
			}
			firstLang = false;
			o << "\"" << EscapeJson(lang) << "\"";
		}
		o << "],\"sources\":[";
	}
	bool first = true;
	for (const auto receipt : _order) {
		auto srcIt = _sources.find(receipt);
		if (srcIt == _sources.end()) {
			continue;
		}
		const auto& src = srcIt->second;
		if (!first) {
			o << ",";
		}
		first = false;
		o << "{\"receipt\":" << src.receipt << ",\"sourceMod\":\"" << EscapeJson(src.sourceMod) << "\",\"varName\":\""
		  << EscapeJson(src.varName) << "\",\"displayName\":\"" << EscapeJson(src.displayName) << "\",\"category\":\""
		  << EscapeJson(src.category) << "\",";
		CogRegistryJson::AppendIconJson(o, "icon", src.icon);
		o << ",";
		CogRegistryJson::AppendColorRampJson(o, "iconColor", src.iconColor);
		o << ",";
		CogRegistryJson::AppendColorRampJson(o, "barColor", src.barColor);
		o << ",\"hideAt\":\"" << EscapeJson(src.hideAt)
		  << "\",\"hudLinkedElement\":\"" << EscapeJson(src.hudLinkedElement)
		  << "\",\"hudHideDuplicate\":" << (src.hudHideDuplicate ? "true" : "false") << ",\"type\":\""
		  << TypeKey(src.type) << "\",\"value\":" << src.value;
		if (src.type == CogVarType::Percent || src.type == CogVarType::Timer) {
			o << ",\"current\":" << src.current << ",\"maximum\":" << src.maximum
			  << ",\"capacity\":" << (src.capacity > 0.0 ? src.capacity : src.maximum);
		}
		o << "}";
	}
	o << "],";
	WriteGameTimeJson(o, cal, sky);
	o << ",";
	CogLive::WriteShoutMeterSnapshotJson(o);
	o << ",\"general\":{\"showDefaultGroup\":" << (_general.showDefaultGroup ? "true" : "false")
	  << ",\"editorKey\":\"" << EscapeJson(_general.editorKey) << "\",\"hideToggleKey\":\""
	  << EscapeJson(_general.hideToggleKey) << "\",\"hideIncludesFlash\":"
	  << (_general.hideIncludesFlash ? "true" : "false") << ",\"uiHidden\":" << (_uiHidden ? "true" : "false")
	  << ",\"fillColor\":\"" << EscapeJson(_general.fillColor) << "\",\"borderColor\":\""
	  << EscapeJson(_general.borderColor) << "\",\"iconColor\":\"" << EscapeJson(_general.iconColor)
	  << "\",\"gadgetFont\":\"" << EscapeJson(_general.gadgetFont) << "\",\"language\":\""
	  << EscapeJson(_general.language.empty() ? "en-CA" : _general.language)
	  << "\",\"highlightMissingTranslations\":"
	  << (_general.highlightMissingTranslations ? "true" : "false")
	  << ",\"updateStockTitlesOnTranslation\":"
	  << (_general.updateStockTitlesOnTranslation ? "true" : "false") << "},\"groups\":[";
	first = true;
	for (const auto& g : _groups) {
		if (!first) {
			o << ",";
		}
		first = false;
		CogJson::Writer w(false);
		AppendGroup(w, g);
		o << w.str();
	}
	o << "],\"gears\":[";
	first = true;
	for (const auto& g : _gears) {
		if (!first) {
			o << ",";
		}
		first = false;
		CogJson::Writer w(false);
		AppendGear(w, g);
		o << w.str();
	}
	o << "],\"gauges\":[";
	first = true;
	for (const auto& g : _gauges) {
		if (!first) {
			o << ",";
		}
		first = false;
		CogJson::Writer w(false);
		AppendGauge(w, g);
		o << w.str();
	}
	o << "],\"gizmos\":[";
	first = true;
	for (const auto& g : _gizmos) {
		if (!first) {
			o << ",";
		}
		first = false;
		CogJson::Writer w(false);
		AppendGizmo(w, g);
		auto s = w.str();
		if (!s.empty() && s.back() == '}') {
			s.pop_back();
			s += ",\"livePayload\":";
			s += g.livePayloadJson.empty() ? "null" : g.livePayloadJson;
			s.push_back('}');
		}
		o << s;
	}
	o << "],\"gizmoTypes\":[";
	first = true;
	for (const auto& t : _gizmoTypes) {
		if (!first) {
			o << ",";
		}
		first = false;
		const bool htmlMode = t.settingsMode == "html";
		o << "{\"sourceMod\":\"" << EscapeJson(t.sourceMod) << "\",\"typeId\":\"" << EscapeJson(t.typeId)
		  << "\",\"displayName\":\"" << EscapeJson(t.displayName) << "\",\"galleryIcon\":\""
		  << EscapeJson(t.galleryIcon) << "\",\"defaultWidth\":" << t.defaultWidth
		  << ",\"defaultHeight\":" << t.defaultHeight << ",\"defaultVisibility\":\""
		  << EscapeJson(NormalizeGizmoVisibility(t.defaultVisibility)) << "\",\"viewScript\":\""
		  << EscapeJson(t.viewScript) << "\",\"settingsMode\":\"" << EscapeJson(htmlMode ? "html" : "schema")
		  << "\"";
		if (htmlMode) {
			o << ",\"settingsHtmlSourcePath\":\"" << EscapeJson(t.settingsHtmlSourcePath) << "\"";
			o << ",\"settingsSchema\":[]";
			// settingsHtml body only on catalog/dirty pushes — lean ticks omit it; JS preserves last-seen.
			if (emitCatalog) {
				const auto htmlPath = CogGizmoStorage::EnsureDir(t.typeId) / "settings.html";
				std::string htmlBody;
				{
					std::ifstream in(htmlPath, std::ios::binary);
					if (in) {
						htmlBody.assign(
							std::istreambuf_iterator<char>(in), std::istreambuf_iterator<char>());
					}
				}
				o << ",\"settingsHtml\":\"" << EscapeJson(htmlBody) << "\"";
			}
		} else {
			o << ",\"settingsSchema\":"
			  << (t.settingsSchemaJson.empty() ? "[]" : t.settingsSchemaJson);
		}
		o << "}";
	}
	if (emitCatalog) {
		o << "],\"fonts\":[";
		{
			struct FontEntry {
				std::string file;
				std::string root;
			};
			std::vector<FontEntry> fonts;
			const auto assetsRoot =
				std::filesystem::current_path() / "Data" / "PrismaUI" / "views" / "COG" / "assets";
			const std::pair<std::filesystem::path, std::string_view> fontRoots[] = {
				{ assetsRoot / "fonts", "fonts" },
				{ assetsRoot / "imports" / "fonts", "imports/fonts" },
			};
			for (const auto& [rootPath, rootTag] : fontRoots) {
				std::error_code existsEc;
				if (!std::filesystem::exists(rootPath, existsEc)) {
					continue;
				}
				std::error_code iterEc;
				for (const auto& entry : std::filesystem::directory_iterator(rootPath, iterEc)) {
					if (iterEc) {
						break;
					}
					std::error_code fileEc;
					if (!entry.is_regular_file(fileEc)) {
						continue;
					}
					auto ext = Lower(entry.path().extension().string());
					if (ext != ".ttf" && ext != ".otf" && ext != ".woff" && ext != ".woff2") {
						continue;
					}
					auto name = entry.path().filename().string();
					if (name.empty() || name.find("..") != std::string::npos) {
						continue;
					}
					fonts.push_back(FontEntry{ std::move(name), std::string(rootTag) });
				}
			}
			std::sort(fonts.begin(), fonts.end(), [](const FontEntry& a, const FontEntry& b) {
				if (a.root != b.root) {
					return a.root < b.root;
				}
				return a.file < b.file;
			});
			first = true;
			for (const auto& font : fonts) {
				if (!first) {
					o << ",";
				}
				first = false;
				o << "{\"file\":\"" << EscapeJson(font.file) << "\",\"root\":\"" << EscapeJson(font.root) << "\"}";
			}
		}
		o << "],\"icons\":[";
		{
			struct IconEntry {
				std::string path;
				std::string section;
				std::string root;
			};
			std::unordered_map<std::string, IconEntry> iconsByPath;
			const auto assetsRoot =
				std::filesystem::current_path() / "Data" / "PrismaUI" / "views" / "COG" / "assets";
			const std::pair<std::filesystem::path, std::string_view> iconRoots[] = {
				{ assetsRoot / "icons", "icons" },
				{ assetsRoot / "imports" / "icons", "imports/icons" },
			};
			for (const auto& [rootPath, rootTag] : iconRoots) {
				std::error_code existsEc;
				if (!std::filesystem::exists(rootPath, existsEc)) {
					continue;
				}
				std::error_code iterEc;
				std::filesystem::recursive_directory_iterator it(
					rootPath, std::filesystem::directory_options::skip_permission_denied, iterEc);
				if (iterEc) {
					continue;
				}
				for (; it != std::filesystem::recursive_directory_iterator(); it.increment(iterEc)) {
					if (iterEc) {
						iterEc.clear();
						continue;
					}
					std::error_code fileEc;
					if (!it->is_regular_file(fileEc)) {
						continue;
					}
					auto ext = Lower(it->path().extension().string());
					if (ext != ".svg" && ext != ".png" && ext != ".jpg" && ext != ".jpeg" && ext != ".gif" &&
						ext != ".webp" && ext != ".bmp") {
						continue;
					}
					std::error_code relEc;
					auto rel = std::filesystem::relative(it->path(), rootPath, relEc).generic_string();
					if (relEc || rel.empty() || rel.starts_with("..") || rel.find(':') != std::string::npos) {
						continue;
					}
					std::string section = "General";
					const auto slash = rel.find('/');
					if (slash != std::string::npos && slash > 0) {
						section = rel.substr(0, slash);
					}
					IconEntry entry{ rel, std::move(section), std::string(rootTag) };
					const auto [itInsert, inserted] = iconsByPath.try_emplace(rel, entry);
					if (!inserted && rootTag == "icons") {
						itInsert->second = std::move(entry);
					}
				}
			}
			for (const auto& [path, section] : _importedIcons) {
				if (Lower(path).ends_with(".json")) {
					continue;
				}
				IconEntry entry{ path, section.empty() ? "General" : section, "imports/icons" };
				iconsByPath.try_emplace(path, std::move(entry));
			}
			std::vector<IconEntry> icons;
			icons.reserve(iconsByPath.size());
			for (auto& [_, entry] : iconsByPath) {
				icons.push_back(std::move(entry));
			}
			std::sort(icons.begin(), icons.end(), [](const IconEntry& a, const IconEntry& b) {
				if (a.section != b.section) {
					if (a.section == "General") {
						return true;
					}
					if (b.section == "General") {
						return false;
					}
					return a.section < b.section;
				}
				return a.path < b.path;
			});
			first = true;
			for (const auto& icon : icons) {
				if (!first) {
					o << ",";
				}
				first = false;
				o << "{\"path\":\"" << EscapeJson(icon.path) << "\",\"section\":\"" << EscapeJson(icon.section)
				  << "\",\"root\":\"" << EscapeJson(icon.root) << "\"}";
			}
		}
		o << "],\"importedIcons\":[";
		{
			first = true;
			for (const auto& [path, section] : _importedIcons) {
				if (!first) {
					o << ",";
				}
				first = false;
				o << "{\"path\":\"" << EscapeJson(path) << "\",\"section\":\"" << EscapeJson(section) << "\"}";
			}
		}
		o << "]";
	} else {
		o << "]";
	}
	o << ",\"suppressions\":" << CogHudSuppress::SuppressionsJson(*this);
	// Metadata only here — HTML bodies go via applyFeedSourceCatalog (Interop size).
	o << ",\"feedSources\":" << CogFeedSources::CatalogJson(false);
	o << ",\"suppressionAliases\":" << CogHudSuppress::KnownAliasesJson();
	o << ",\"gate\":" << CogGateServer::StatusJson();
	o << "}";
	return o.str();
}

std::string CogRegistry::BuildTranslationCatalogsJson()
{
	std::lock_guard lock(_mutex);
	std::vector<std::string> languages;
	languages.push_back("en-CA");
	CogTranslations::CollectLanguages(_translations, languages);
	for (const auto& [typeId, cat] : _gizmoTranslations) {
		(void)typeId;
		CogTranslations::CollectLanguages(cat, languages);
	}
	std::sort(languages.begin(), languages.end());
	languages.erase(std::unique(languages.begin(), languages.end()), languages.end());
	std::ostringstream o;
	o << "{\"languages\":[";
	bool firstLang = true;
	for (const auto& lang : languages) {
		if (!firstLang) {
			o << ",";
		}
		firstLang = false;
		o << "\"" << EscapeJson(lang) << "\"";
	}
	o << "],\"translations\":" << CogTranslations::CatalogToJson(_translations);
	o << ",\"gizmoTranslations\":" << CogTranslations::GizmoCatalogsToJson(_gizmoTranslations);
	o << "}";
	return o.str();
}

std::string CogRegistry::BuildLivePatchJson()
{
	std::lock_guard lock(_mutex);
	EnsureDefaultGroup();
	RefreshLiveUnlocked();
	const auto* sky = RE::Sky::GetSingleton();
	const auto* cal = RE::Calendar::GetSingleton();
	std::ostringstream o;
	o << "{\"sources\":[";
	bool first = true;
	for (const auto receipt : _order) {
		auto srcIt = _sources.find(receipt);
		if (srcIt == _sources.end()) {
			continue;
		}
		const auto& src = srcIt->second;
		if (!first) {
			o << ",";
		}
		first = false;
		o << "{\"receipt\":" << src.receipt << ",\"sourceMod\":\"" << EscapeJson(src.sourceMod) << "\",\"varName\":\""
		  << EscapeJson(src.varName) << "\",\"displayName\":\"" << EscapeJson(src.displayName) << "\",\"category\":\""
		  << EscapeJson(src.category) << "\",";
		CogRegistryJson::AppendIconJson(o, "icon", src.icon);
		o << ",";
		CogRegistryJson::AppendColorRampJson(o, "iconColor", src.iconColor);
		o << ",";
		CogRegistryJson::AppendColorRampJson(o, "barColor", src.barColor);
		o << ",\"hideAt\":\"" << EscapeJson(src.hideAt)
		  << "\",\"hudLinkedElement\":\"" << EscapeJson(src.hudLinkedElement)
		  << "\",\"hudHideDuplicate\":" << (src.hudHideDuplicate ? "true" : "false") << ",\"type\":\""
		  << TypeKey(src.type) << "\",\"value\":" << src.value;
		if (src.type == CogVarType::Percent || src.type == CogVarType::Timer) {
			o << ",\"current\":" << src.current << ",\"maximum\":" << src.maximum
			  << ",\"capacity\":" << (src.capacity > 0.0 ? src.capacity : src.maximum);
		}
		o << "}";
	}
	o << "],";
	WriteGameTimeJson(o, cal, sky);
	o << ",";
	CogLive::WriteShoutMeterSnapshotJson(o);
	o << ",\"gizmos\":[";
	first = true;
	for (const auto& g : _gizmos) {
		if (!first) {
			o << ",";
		}
		first = false;
		o << "{\"id\":\"" << EscapeJson(g.id) << "\",\"livePayload\":";
		o << (g.livePayloadJson.empty() ? "null" : g.livePayloadJson);
		o << "}";
	}
	o << "],\"gate\":" << CogGateServer::StatusJson() << "}";
	return o.str();
}

bool CogRegistry::HasAnyGateGizmo() const
{
	std::lock_guard lock(_mutex);
	for (const auto& g : _gizmos) {
		if (CogRegistryJson::NormalizeGizmoType(g.typeId) == "cog-gate") {
			return true;
		}
	}
	return false;
}

namespace
{
	double Clamp01_100(double v)
	{
		if (v < 0.0) {
			return 0.0;
		}
		if (v > 100.0) {
			return 100.0;
		}
		return v;
	}

	double GateMeterAxis(const CogSource* src)
	{
		if (!src) {
			return 0.0;
		}
		if (src->type == CogVarType::Count) {
			return src->value < 0 ? 0.0 : src->value;
		}
		return Clamp01_100(src->value);
	}

	/** Match overlay sampleRampForSource / sampleBarRampForSource (+ truncateColorRampAt100). */
	std::string SampleGateIconColor(const std::string& ramp, const CogSource* src)
	{
		const double axis = GateMeterAxis(src);
		// Counts keep the full unbounded icon map; percent/timer drop post-100 stops.
		if (src && src->type == CogVarType::Count) {
			return CogRegistryJson::SampleColorRamp(ramp, axis);
		}
		return CogRegistryJson::SampleColorRamp(CogRegistryJson::TruncateColorRampAt100(ramp), axis);
	}

	std::string SampleGateBarColor(const std::string& ramp, const CogSource* src)
	{
		// Bars are always a 0–100 map (counts have no bar fill past 100).
		return CogRegistryJson::SampleColorRamp(
			CogRegistryJson::TruncateColorRampAt100(ramp),
			Clamp01_100(src ? src->value : 0.0));
	}

	/** Match overlay appearanceOf / HudSuppress: settings bag, else gear.defaults. */
	CogGearAppearance GateResolveAppearance(const CogGear& gear, const CogSource* /*src*/)
	{
		if (!CogRegistryJson::AppearanceEmpty(gear.settings)) {
			return gear.settings;
		}
		return gear.defaults;
	}

	bool GateIconIsAnimated(std::string_view path)
	{
		auto lower = CogRegistryJson::Lower(std::string(path));
		const auto q = lower.find('?');
		if (q != std::string::npos) {
			lower.resize(q);
		}
		return lower.size() >= 4 &&
			   (lower.ends_with(".gif") || lower.ends_with(".webp"));
	}

	/** Match overlay sourceIconRel / pickIconRampFrame (discrete hold). */
	std::string SampleGateIconPath(const std::string& icon, const CogSource* src)
	{
		return CogRegistryJson::SampleIconRamp(icon, GateMeterAxis(src));
	}

	std::string LookupNameTranslation(
		const CogTranslations::Catalog& catalog,
		const std::string& englishKey,
		const std::string& lang)
	{
		const std::string tag = "name:" + englishKey;
		auto it = catalog.find(tag);
		if (it == catalog.end()) {
			// case-insensitive tag scan
			std::string fold = tag;
			std::transform(fold.begin(), fold.end(), fold.begin(), [](unsigned char c) {
				return static_cast<char>(std::tolower(c));
			});
			for (const auto& [k, langs] : catalog) {
				std::string kf = k;
				std::transform(kf.begin(), kf.end(), kf.begin(), [](unsigned char c) {
					return static_cast<char>(std::tolower(c));
				});
				if (kf == fold) {
					it = catalog.find(k);
					break;
				}
			}
		}
		if (it == catalog.end()) {
			return englishKey;
		}
		auto lit = it->second.find(lang);
		if (lit != it->second.end() && !lit->second.empty()) {
			return lit->second;
		}
		lit = it->second.find("en-CA");
		if (lit != it->second.end() && !lit->second.empty()) {
			return lit->second;
		}
		return englishKey;
	}

	std::string ResolveGateTitle(
		const CogGear& gear,
		const CogSource* src,
		const CogTranslations::Catalog& catalog,
		const std::string& lang)
	{
		const std::string settingsName = gear.settings.displayName;
		const std::string defaultsName = gear.defaults.displayName;
		const std::string srcName = src ? src->displayName : "";
		const std::string varName = !gear.varName.empty() ? gear.varName : (src ? src->varName : "");
		const char* candidates[] = {
			srcName.c_str(), defaultsName.c_str(), settingsName.c_str(), varName.c_str()
		};
		std::string englishKey;
		for (const char* c : candidates) {
			const std::string key = c ? c : "";
			if (key.empty()) {
				continue;
			}
			const std::string tag = "name:" + key;
			bool hit = catalog.find(tag) != catalog.end();
			if (!hit) {
				std::string fold = tag;
				std::transform(fold.begin(), fold.end(), fold.begin(), [](unsigned char c2) {
					return static_cast<char>(std::tolower(c2));
				});
				for (const auto& [k, _] : catalog) {
					std::string kf = k;
					std::transform(kf.begin(), kf.end(), kf.begin(), [](unsigned char c2) {
						return static_cast<char>(std::tolower(c2));
					});
					if (kf == fold) {
						hit = true;
						englishKey = key;
						break;
					}
				}
			} else {
				englishKey = key;
			}
			if (!englishKey.empty()) {
				break;
			}
			if (englishKey.empty() && !key.empty()) {
				englishKey = key;
			}
		}
		if (englishKey.empty()) {
			return "—";
		}
		// Custom title: settings displayName that is not stock → pass through.
		if (!settingsName.empty()) {
			const auto stock = LookupNameTranslation(catalog, englishKey, "en-CA");
			const auto stockLang = LookupNameTranslation(catalog, englishKey, lang);
			auto eq = [](std::string a, std::string b) {
				std::transform(a.begin(), a.end(), a.begin(), [](unsigned char c) {
					return static_cast<char>(std::tolower(c));
				});
				std::transform(b.begin(), b.end(), b.begin(), [](unsigned char c) {
					return static_cast<char>(std::tolower(c));
				});
				return a == b;
			};
			if (!eq(settingsName, stock) && !eq(settingsName, stockLang) && !eq(settingsName, englishKey) &&
				!eq(settingsName, defaultsName)) {
				return settingsName;
			}
		}
		return LookupNameTranslation(catalog, englishKey, lang);
	}
}

std::string CogRegistry::BuildGateGearFrameJson()
{
	std::lock_guard lock(_mutex);
	// Gizmo Order: first cog-gate in the gizmos list defines the playlist; later Gates
	// only append ids not already present (encourages a single Gate without forbidding more).
	std::vector<std::string> unionIds;
	std::unordered_set<std::string> seen;
	for (const auto& g : _gizmos) {
		if (CogRegistryJson::NormalizeGizmoType(g.typeId) != "cog-gate") {
			continue;
		}
		CogJson::Value root;
		std::string err;
		if (!CogJson::Parse(g.settingsJson.empty() ? "{}" : g.settingsJson, root, err) || !root.IsObject()) {
			continue;
		}
		CogJson::ParseContext ctx;
		for (const auto& id : ctx.GetStringArray(root, "gearIds")) {
			if (id.empty() || seen.count(id)) {
				continue;
			}
			seen.insert(id);
			unionIds.push_back(id);
		}
	}
	// Always emit a gears array (possibly empty) so companions clear stale tiles when the
	// playlist is emptied — TickBroadcast skips only when the JSON string itself is empty.
	const std::string lang = _general.language.empty() ? "en-CA" : _general.language;
	std::ostringstream o;
	o << "{\"v\":1,\"t\":"
	  << std::chrono::duration_cast<std::chrono::milliseconds>(
			 std::chrono::system_clock::now().time_since_epoch())
			 .count()
	  << ",\"lang\":\"" << EscapeJson(lang) << "\",\"gears\":[";
	bool first = true;
	for (const auto& id : unionIds) {
		const CogGear* gear = nullptr;
		for (const auto& g : _gears) {
			if (g.id == id) {
				gear = &g;
				break;
			}
		}
		if (!gear) {
			continue;
		}
		const CogSource* src = nullptr;
		for (const auto& [_, s] : _sources) {
			if (s.sourceMod == gear->sourceMod && s.varName == gear->varName) {
				src = &s;
				break;
			}
		}
		const std::string title = ResolveGateTitle(*gear, src, _translations, lang);
		const CogGearAppearance look = GateResolveAppearance(*gear, src);
		std::string kind = "percent";
		double value = src ? src->value : 0.0;
		double maximum = src ? src->maximum : 0.0;
		double capacity = maximum;
		if (src) {
			if (src->type == CogVarType::Count) {
				kind = "count";
			} else if (src->type == CogVarType::Timer) {
				kind = "timer";
			}
			if (src->type == CogVarType::Percent || src->type == CogVarType::Timer) {
				value = src->current;
				maximum = src->maximum;
				capacity = src->capacity > 0.0 ? src->capacity : src->maximum;
				if (capacity < maximum) {
					capacity = maximum;
				}
			}
		}
		std::string icon = SampleGateIconPath(look.icon, src);
		std::string iconRoot = "icons";
		if (!icon.empty()) {
			if (_importedIcons.find(icon) != _importedIcons.end()) {
				iconRoot = "imports/icons";
			} else {
				const auto fold = Lower(icon);
				for (const auto& [path, _] : _importedIcons) {
					if (Lower(path) == fold) {
						iconRoot = "imports/icons";
						break;
					}
				}
			}
		}
		std::string iconColor = SampleGateIconColor(look.iconColor, src);
		std::string barColor = SampleGateBarColor(look.barColor, src);
		const std::string& hideAt = look.hideAt;
		// Match overlay paint (no group theme): empty bar → General fill; empty icon tint →
		// General for mask icons, leave blank for GIF/WebP (native colours, like Groups).
		if (barColor.empty()) {
			barColor = !_general.fillColor.empty() ? _general.fillColor : "#c4a35a";
		}
		if (iconColor.empty() && !GateIconIsAnimated(icon)) {
			iconColor = !_general.iconColor.empty() ? _general.iconColor : "#ffffff";
		}
		if (!first) {
			o << ",";
		}
		first = false;
		o << "{\"id\":\"" << EscapeJson(id) << "\",\"mod\":\"" << EscapeJson(gear->sourceMod)
		  << "\",\"var\":\"" << EscapeJson(gear->varName) << "\",\"title\":\"" << EscapeJson(title)
		  << "\",\"kind\":\"" << kind << "\",\"value\":" << value << ",\"maximum\":" << maximum
		  << ",\"capacity\":" << capacity << ",\"icon\":\"" << EscapeJson(icon)
		  << "\",\"iconRoot\":\"" << EscapeJson(iconRoot) << "\",\"iconColor\":\""
		  << EscapeJson(iconColor) << "\",\"barColor\":\"" << EscapeJson(barColor)
		  << "\",\"hideAt\":\"" << EscapeJson(hideAt) << "\"}";
	}
	o << "]}";
	return o.str();
}

void CogRegistry::PushToUi()
{
	// Gate listen is independent of Prisma view / load gate — start as soon as a Gate exists
	// (including while the COG editor is open and the game is paused).
	CogGateServer::SyncLifecycle();
	if (!CogUi::HasView()) {
		return;
	}
	// Skip Interop + ActiveEffect/ShoutMeter reads while LoadingMenu / PreLoadGame is active.
	if (IsLoading()) {
		return;
	}
	// Suppress vanilla HUD before painting COG so duplicates never flash on load.
	SyncHudDuplicates();
	bool fullSnapshot = false;
	bool catalogDirty = false;
	{
		std::lock_guard lock(_mutex);
		// Missed EndRegister (or Wait mid-batch): persist deferred registers without closing the batch.
		if (_batchCommitPending) {
			FlushBatchCommitUnlocked();
			_layoutDirty = true;
		}
		catalogDirty = _catalogDirty;
		fullSnapshot = _layoutDirty || _catalogDirty;
	}
	if (fullSnapshot) {
		// Catalogs first — smaller payload so Interop limits cannot drop locale discovery.
		CogUi::Interop("applyTranslationCatalogs", BuildTranslationCatalogsJson());
		// Feed source HTML only when the module catalog changed — not on every settings save
		// (rebuilding Sources panels would close open source accordions).
		if (catalogDirty) {
			CogUi::Interop("applyFeedSourceCatalog", CogFeedSources::CatalogJson(true));
		}
		CogUi::Interop("applySnapshot", BuildSnapshotJson());
	} else {
		CogUi::Interop("applyLivePatch", BuildLivePatchJson());
	}
	CogFeed::PushActiveEffectsToUi();
	// Level XP meter is divert-driven (kSkillIncrease), not polled — only clear if section off.
	CogFeed::ClearLevelProgressIfHidden();
	// Batched toast drain on the same tick path as effects (one Interop when pending).
	CogFeed::PushPendingFeedEventsToUi();
}
