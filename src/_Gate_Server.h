#pragma once

#include <string>

/** Localhost HTTP + WebSocket gear export (cog-gate). */
namespace CogGateServer
{
	/** Stable display id the stock companion sends (not a privilege). */
	constexpr const char* kBuiltinClientId = "cog-gate-builtin";

	/** Start/stop listen based on whether any cog-gate instance exists. */
	void SyncLifecycle();

	/**
	 * Main-thread: build gear-frame JSON and enqueue a broadcast.
	 * ServerLoop is the only thread that writes/closes client WebSockets.
	 */
	void TickBroadcast();

	/** Snapshot fragment for UI: bound port, URLs, connections, blocked. */
	std::string StatusJson();

	/** Editor commands: stop / block / unblock. */
	void StopClient(const std::string& token, const std::string& clientId);
	void BlockClient(const std::string& token, const std::string& clientId, const std::string& name);
	void UnblockClient(const std::string& token, const std::string& clientId);

	void LoadBlockedFromDisk();
	void SaveBlockedToDisk();
}
