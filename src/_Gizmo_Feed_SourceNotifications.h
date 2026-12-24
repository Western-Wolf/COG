#pragma once

#include <string>
#include <string_view>

namespace CogFeed
{
	void LoadNotificationIconRules();

	/**
	 * Resolve icon from <gizmoStorage>/notifications/*.txt for a toast with no API icon.
	 * Callers must only invoke when the notification icon is empty (API icon wins).
	 */
	[[nodiscard]] std::string ResolveNotificationIcon(std::string_view displayText);

	/**
	 * Notifications source owns inventory-toast suppression (suppressInventory).
	 * True only while a play-visible Feed has Notifications enabled and that setting on.
	 */
	[[nodiscard]] bool SuppressesInventoryToasts();
}
