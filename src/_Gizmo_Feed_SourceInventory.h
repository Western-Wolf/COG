#pragma once

#include <string>
#include <string_view>

namespace CogFeed
{
	void InstallInventorySink();

	void EnqueueInventory(
		std::string name,
		std::int32_t count,
		bool added,
		bool stolen = false,
		std::string icon = "Treasure/bag.svg");
	void LoadInventoryIconRules();

	/** True when the HUD text announces an item that just moved, or the batch item message. */
	[[nodiscard]] bool IsInventoryToast(std::string_view text);
}
