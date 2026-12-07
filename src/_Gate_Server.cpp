#include "pch.h"

#ifndef WIN32_LEAN_AND_MEAN
#	define WIN32_LEAN_AND_MEAN
#endif
#include <WinSock2.h>
#include <WS2tcpip.h>
#include <bcrypt.h>

#include "_Gate_Server.h"
#include "_Core_Json.h"
#include "_Core_Registry.h"
#include "_Core_Registry_Json.h"
#include "_Gizmo_Storage.h"

#include <algorithm>
#include <atomic>
#include <cctype>
#include <chrono>
#include <cstdint>
#include <cstring>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <memory>
#include <mutex>
#include <sstream>
#include <thread>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#pragma comment(lib, "ws2_32.lib")
#pragma comment(lib, "bcrypt.lib")

namespace
{
	constexpr std::uint16_t kPortFirst = 35816;
	constexpr std::uint16_t kPortLast = 35825;
	constexpr auto kHelloTimeout = std::chrono::seconds(2);
	/** Match overlay live tick (~50 ms) so companion clients stay close to in-game feel. */
	constexpr auto kBroadcastInterval = std::chrono::milliseconds(50);
	constexpr const char* kWsGuid = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

	std::atomic<bool> g_wsa{ false };
	/** When false, ServerLoop stops listen, drains, clears g_threadStarted, and exits. */
	std::atomic<bool> g_wantListen{ false };
	std::atomic<bool> g_threadStarted{ false };
	std::mutex g_mu;
	SOCKET g_listen = INVALID_SOCKET;
	std::uint16_t g_port = 0;
	/** Sticky preferred bind so remove/re-add Gate tends to reuse the companion tab's port. */
	std::uint16_t g_portPreferred = 0;
	std::string g_bindError;
	/** Listen-epoch secret injected into gate/index.html; required for first hello. */
	std::string g_listenSecret;
	/** Client tokens minted this listen epoch (reconnect without re-fetching the page). */
	std::unordered_set<std::string> g_issuedTokens;

	struct Client
	{
		SOCKET sock = INVALID_SOCKET;
		std::string name;
		std::string token;
		std::string clientId;
		bool helloOk = false;
		std::chrono::steady_clock::time_point connectedAt{};
		std::vector<std::uint8_t> rx;
	};

	std::vector<std::shared_ptr<Client>> g_clients;

	/** Jobs for ServerLoop only — main thread must not send/close client sockets. */
	enum class TxKind : std::uint8_t
	{
		Broadcast,
		DropMatch
	};

	struct TxJob
	{
		TxKind kind = TxKind::Broadcast;
		std::string text;
		std::string token;
		std::string clientId;
	};

	std::vector<TxJob> g_tx;

	struct Blocked
	{
		std::string token;
		std::string clientId;
		std::string name;
	};
	std::vector<Blocked> g_blocked;

	// --- SHA1 (compact) for WS accept ---
	void Sha1(const std::uint8_t* data, size_t len, std::uint8_t out[20])
	{
		auto rol = [](std::uint32_t v, std::uint32_t n) { return (v << n) | (v >> (32 - n)); };
		std::uint32_t h0 = 0x67452301, h1 = 0xEFCDAB89, h2 = 0x98BADCFE, h3 = 0x10325476, h4 = 0xC3D2E1F0;
		std::vector<std::uint8_t> msg(data, data + len);
		const std::uint64_t bitLen = static_cast<std::uint64_t>(len) * 8;
		msg.push_back(0x80);
		while ((msg.size() % 64) != 56) {
			msg.push_back(0);
		}
		for (int i = 7; i >= 0; --i) {
			msg.push_back(static_cast<std::uint8_t>((bitLen >> (i * 8)) & 0xff));
		}
		for (size_t chunk = 0; chunk < msg.size(); chunk += 64) {
			std::uint32_t w[80];
			for (int i = 0; i < 16; ++i) {
				w[i] = (msg[chunk + i * 4] << 24) | (msg[chunk + i * 4 + 1] << 16) |
					   (msg[chunk + i * 4 + 2] << 8) | msg[chunk + i * 4 + 3];
			}
			for (int i = 16; i < 80; ++i) {
				w[i] = rol(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
			}
			std::uint32_t a = h0, b = h1, c = h2, d = h3, e = h4;
			for (int i = 0; i < 80; ++i) {
				std::uint32_t f, k;
				if (i < 20) {
					f = (b & c) | ((~b) & d);
					k = 0x5A827999;
				} else if (i < 40) {
					f = b ^ c ^ d;
					k = 0x6ED9EBA1;
				} else if (i < 60) {
					f = (b & c) | (b & d) | (c & d);
					k = 0x8F1BBCDC;
				} else {
					f = b ^ c ^ d;
					k = 0xCA62C1D6;
				}
				const std::uint32_t temp = rol(a, 5) + f + e + k + w[i];
				e = d;
				d = c;
				c = rol(b, 30);
				b = a;
				a = temp;
			}
			h0 += a;
			h1 += b;
			h2 += c;
			h3 += d;
			h4 += e;
		}
		auto put = [&](std::uint32_t v, int i) {
			out[i] = static_cast<std::uint8_t>((v >> 24) & 0xff);
			out[i + 1] = static_cast<std::uint8_t>((v >> 16) & 0xff);
			out[i + 2] = static_cast<std::uint8_t>((v >> 8) & 0xff);
			out[i + 3] = static_cast<std::uint8_t>(v & 0xff);
		};
		put(h0, 0);
		put(h1, 4);
		put(h2, 8);
		put(h3, 12);
		put(h4, 16);
	}

	std::string Base64(const std::uint8_t* data, size_t len)
	{
		static const char* tbl =
			"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
		std::string out;
		out.reserve(((len + 2) / 3) * 4);
		for (size_t i = 0; i < len; i += 3) {
			const std::uint32_t n = (data[i] << 16) |
								   ((i + 1 < len ? data[i + 1] : 0) << 8) |
								   (i + 2 < len ? data[i + 2] : 0);
			out.push_back(tbl[(n >> 18) & 63]);
			out.push_back(tbl[(n >> 12) & 63]);
			out.push_back(i + 1 < len ? tbl[(n >> 6) & 63] : '=');
			out.push_back(i + 2 < len ? tbl[n & 63] : '=');
		}
		return out;
	}

	/** CSPRNG hex string (`nbytes` random bytes → 2*nbytes hex chars). */
	std::string RandomHex(std::size_t nbytes)
	{
		std::vector<std::uint8_t> buf(nbytes);
		const NTSTATUS st = BCryptGenRandom(
			nullptr,
			buf.data(),
			static_cast<ULONG>(nbytes),
			BCRYPT_USE_SYSTEM_PREFERRED_RNG);
		if (st != 0) {
			logger::error("COG Gate: BCryptGenRandom failed ({:#x})", static_cast<unsigned long>(st));
			return {};
		}
		std::ostringstream o;
		o << std::hex;
		for (auto b : buf) {
			o.width(2);
			o.fill('0');
			o << static_cast<int>(b);
		}
		return o.str();
	}

	std::string NewToken()
	{
		auto t = RandomHex(16);
		if (t.empty()) {
			// Extremely unlikely; keep hello from hanging open with an empty token.
			t = RandomHex(16);
		}
		return t;
	}

	void MintListenSecretLocked()
	{
		g_listenSecret = RandomHex(32);
		g_issuedTokens.clear();
		if (g_listenSecret.empty()) {
			logger::error("COG Gate: failed to mint listen session secret");
		}
	}

	/** Ensure a listen secret exists; keep the same secret across Gate remove/re-add so open pages can re-auth. */
	void EnsureListenSecretLocked()
	{
		if (g_listenSecret.empty()) {
			MintListenSecretLocked();
		}
	}

	std::filesystem::path BlockedPath()
	{
		return CogGizmoStorage::EnsureDir("cog-gate") / "blocked.json";
	}

	std::filesystem::path ViewRoot()
	{
		return std::filesystem::current_path() / "Data" / "PrismaUI" / "views" / "COG";
	}

	bool EnsureWsa()
	{
		bool expected = false;
		if (!g_wsa.compare_exchange_strong(expected, true)) {
			return true;
		}
		WSADATA wsa{};
		if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) {
			g_wsa = false;
			return false;
		}
		return true;
	}

	void CloseSock(SOCKET& s)
	{
		if (s != INVALID_SOCKET) {
			closesocket(s);
			s = INVALID_SOCKET;
		}
	}

	bool IsBlockedLocked(const std::string& token, const std::string& clientId)
	{
		for (const auto& b : g_blocked) {
			if (!token.empty() && !b.token.empty() && b.token == token) {
				return true;
			}
			if (!clientId.empty() && !b.clientId.empty() && b.clientId == clientId) {
				return true;
			}
		}
		return false;
	}

	bool SendAll(SOCKET s, const char* data, int len)
	{
		// Sockets are non-blocking — WSAEWOULDBLOCK is normal when the TCP window fills
		// under ~50ms gear broadcasts. Wait for writable; do not treat it as a dead peer.
		int sent = 0;
		int stallRounds = 0;
		while (sent < len) {
			const int n = send(s, data + sent, len - sent, 0);
			if (n > 0) {
				sent += n;
				stallRounds = 0;
				continue;
			}
			const int err = WSAGetLastError();
			if (n < 0 && (err == WSAEWOULDBLOCK || err == WSAEINTR)) {
				fd_set wfds;
				FD_ZERO(&wfds);
				FD_SET(s, &wfds);
				timeval tv{ 0, 200000 };  // 200ms
				const int sel = select(0, nullptr, &wfds, nullptr, &tv);
				if (sel > 0) {
					continue;
				}
				if (++stallRounds >= 25) {  // ~5s of stalls
					return false;
				}
				continue;
			}
			return false;
		}
		return true;
	}

	bool SendWsText(SOCKET s, const std::string& text)
	{
		std::vector<std::uint8_t> frame;
		frame.push_back(0x81);
		const size_t n = text.size();
		if (n < 126) {
			frame.push_back(static_cast<std::uint8_t>(n));
		} else if (n <= 0xffff) {
			frame.push_back(126);
			frame.push_back(static_cast<std::uint8_t>((n >> 8) & 0xff));
			frame.push_back(static_cast<std::uint8_t>(n & 0xff));
		} else {
			frame.push_back(127);
			for (int i = 7; i >= 0; --i) {
				frame.push_back(static_cast<std::uint8_t>((n >> (i * 8)) & 0xff));
			}
		}
		frame.insert(frame.end(), text.begin(), text.end());
		return SendAll(s, reinterpret_cast<const char*>(frame.data()), static_cast<int>(frame.size()));
	}

	std::string MimeFor(const std::filesystem::path& p)
	{
		const auto ext = p.extension().string();
		if (ext == ".html") {
			return "text/html; charset=utf-8";
		}
		if (ext == ".js") {
			return "application/javascript; charset=utf-8";
		}
		if (ext == ".css") {
			return "text/css; charset=utf-8";
		}
		if (ext == ".svg") {
			return "image/svg+xml";
		}
		if (ext == ".png") {
			return "image/png";
		}
		if (ext == ".webp") {
			return "image/webp";
		}
		if (ext == ".gif") {
			return "image/gif";
		}
		return "application/octet-stream";
	}

	bool ReadFileBytes(const std::filesystem::path& path, std::string& out)
	{
		std::ifstream in(path, std::ios::binary);
		if (!in) {
			return false;
		}
		std::ostringstream ss;
		ss << in.rdbuf();
		out = ss.str();
		return true;
	}

	void HttpRespond(SOCKET s, int code, const std::string& ctype, const std::string& body)
	{
		std::ostringstream h;
		h << "HTTP/1.1 " << code << (code == 200 ? " OK" : " ERR") << "\r\n"
		  << "Content-Type: " << ctype << "\r\n"
		  << "Content-Length: " << body.size() << "\r\n"
		  << "Connection: close\r\n\r\n";
		const auto hs = h.str();
		SendAll(s, hs.c_str(), static_cast<int>(hs.size()));
		if (!body.empty()) {
			SendAll(s, body.c_str(), static_cast<int>(body.size()));
		}
	}

	bool HandleHttpOrUpgrade(SOCKET s, const std::string& req, std::shared_ptr<Client>& outClient)
	{
		const auto lineEnd = req.find("\r\n");
		if (lineEnd == std::string::npos) {
			return false;
		}
		const std::string line = req.substr(0, lineEnd);
		std::string method, path;
		{
			std::istringstream ls(line);
			ls >> method >> path;
		}
		auto header = [&](const char* name) -> std::string {
			const std::string key = std::string("\r\n") + name + ":";
			auto pos = req.find(key);
			if (pos == std::string::npos) {
				const std::string key2 = std::string("\r\n") + name + ": ";
				// case-insensitive scan
				std::string lower = req;
				std::transform(lower.begin(), lower.end(), lower.begin(), [](unsigned char c) {
					return static_cast<char>(std::tolower(c));
				});
				std::string kn = name;
				std::transform(kn.begin(), kn.end(), kn.begin(), [](unsigned char c) {
					return static_cast<char>(std::tolower(c));
				});
				const std::string needle = "\r\n" + kn + ":";
				pos = lower.find(needle);
				if (pos == std::string::npos) {
					return {};
				}
				pos = req.find(':', pos);
			} else {
				pos = req.find(':', pos);
			}
			if (pos == std::string::npos) {
				return {};
			}
			++pos;
			while (pos < req.size() && (req[pos] == ' ' || req[pos] == '\t')) {
				++pos;
			}
			const auto end = req.find("\r\n", pos);
			return end == std::string::npos ? req.substr(pos) : req.substr(pos, end - pos);
		};

		const auto upgrade = header("Upgrade");
		const auto connection = header("Connection");
		std::string upLow = upgrade;
		std::string connLow = connection;
		std::transform(upLow.begin(), upLow.end(), upLow.begin(), [](unsigned char c) {
			return static_cast<char>(std::tolower(c));
		});
		std::transform(connLow.begin(), connLow.end(), connLow.begin(), [](unsigned char c) {
			return static_cast<char>(std::tolower(c));
		});

		if (method == "GET" && (path == "/ws" || path.rfind("/ws?", 0) == 0) &&
			upLow.find("websocket") != std::string::npos) {
			const auto key = header("Sec-WebSocket-Key");
			if (key.empty()) {
				HttpRespond(s, 400, "text/plain", "missing key");
				return false;
			}
			const std::string acceptSrc = key + kWsGuid;
			std::uint8_t dig[20];
			Sha1(reinterpret_cast<const std::uint8_t*>(acceptSrc.data()), acceptSrc.size(), dig);
			const auto accept = Base64(dig, 20);
			std::ostringstream h;
			h << "HTTP/1.1 101 Switching Protocols\r\n"
			  << "Upgrade: websocket\r\n"
			  << "Connection: Upgrade\r\n"
			  << "Sec-WebSocket-Accept: " << accept << "\r\n\r\n";
			const auto hs = h.str();
			if (!SendAll(s, hs.c_str(), static_cast<int>(hs.size()))) {
				return false;
			}
			outClient = std::make_shared<Client>();
			outClient->sock = s;
			outClient->connectedAt = std::chrono::steady_clock::now();
			return true;
		}

		std::filesystem::path file;
		const auto root = ViewRoot();
		if (path == "/" || path == "/index.html") {
			file = root / "gate" / "index.html";
		} else if (path.rfind("/icons/", 0) == 0) {
			file = root / "assets" / "icons" / path.substr(7);
		} else if (path.rfind("/imports/", 0) == 0) {
			file = root / "assets" / "imports" / "icons" / path.substr(9);
		} else if (path.find("..") == std::string::npos && path.size() > 1 && path[0] == '/') {
			file = root / "gate" / path.substr(1);
		} else {
			HttpRespond(s, 404, "text/plain", "not found");
			return false;
		}
		std::error_code ec;
		file = std::filesystem::weakly_canonical(file, ec);
		const auto gateRoot = std::filesystem::weakly_canonical(root / "gate", ec);
		const auto iconsRoot = std::filesystem::weakly_canonical(root / "assets" / "icons", ec);
		const auto importsRoot =
			std::filesystem::weakly_canonical(root / "assets" / "imports" / "icons", ec);
		const auto fs = file.string();
		const auto gateRootS = gateRoot.string();
		const auto iconsRootS = iconsRoot.string();
		const auto importsRootS = importsRoot.string();
		const bool underGate = fs.size() >= gateRootS.size() && fs.compare(0, gateRootS.size(), gateRootS) == 0;
		const bool underIcons =
			fs.size() >= iconsRootS.size() && fs.compare(0, iconsRootS.size(), iconsRootS) == 0;
		const bool underImports =
			fs.size() >= importsRootS.size() && fs.compare(0, importsRootS.size(), importsRootS) == 0;
		if (ec || (!underGate && !underIcons && !underImports)) {
			HttpRespond(s, 404, "text/plain", "not found");
			return false;
		}
		std::string body;
		if (!ReadFileBytes(file, body)) {
			HttpRespond(s, 404, "text/plain", "not found");
			return false;
		}
		// Inject listen-epoch session into the companion shell only (no /session JSON endpoint).
		if (path == "/" || path == "/index.html") {
			std::string secret;
			{
				std::lock_guard lock(g_mu);
				secret = g_listenSecret;
			}
			if (!secret.empty()) {
				const std::string snippet =
					"<script>window.__COG_GATE_SESSION__=\"" + secret + "\";</script>\n";
				const auto headEnd = body.find("</head>");
				if (headEnd != std::string::npos) {
					body.insert(headEnd, snippet);
				} else {
					const auto scriptAt = body.find("<script src=\"gate.js\"");
					if (scriptAt != std::string::npos) {
						body.insert(scriptAt, snippet);
					} else {
						body.insert(0, snippet);
					}
				}
			}
		}
		HttpRespond(s, 200, MimeFor(file), body);
		return false;
	}

	bool ParseWsFrames(Client& c, std::string& outText)
	{
		auto& buf = c.rx;
		while (buf.size() >= 2) {
			const bool fin = (buf[0] & 0x80) != 0;
			const auto opcode = buf[0] & 0x0f;
			const bool masked = (buf[1] & 0x80) != 0;
			std::uint64_t payload = buf[1] & 0x7f;
			size_t hdr = 2;
			if (payload == 126) {
				if (buf.size() < 4) {
					return false;
				}
				payload = (buf[2] << 8) | buf[3];
				hdr = 4;
			} else if (payload == 127) {
				if (buf.size() < 10) {
					return false;
				}
				payload = 0;
				for (int i = 0; i < 8; ++i) {
					payload = (payload << 8) | buf[2 + i];
				}
				hdr = 10;
			}
			const size_t maskLen = masked ? 4 : 0;
			if (buf.size() < hdr + maskLen + payload) {
				return false;
			}
			std::string data(payload, '\0');
			const size_t dataOff = hdr + maskLen;
			if (masked) {
				for (std::uint64_t i = 0; i < payload; ++i) {
					data[static_cast<size_t>(i)] =
						static_cast<char>(buf[dataOff + static_cast<size_t>(i)] ^ buf[hdr + (i % 4)]);
				}
			} else {
				std::memcpy(data.data(), buf.data() + dataOff, static_cast<size_t>(payload));
			}
			buf.erase(buf.begin(), buf.begin() + static_cast<std::ptrdiff_t>(dataOff + payload));
			if (opcode == 0x8) {
				return false;
			}
			if (opcode == 0x9) {
				// ping → pong
				std::vector<std::uint8_t> pong;
				pong.push_back(0x8a);
				pong.push_back(static_cast<std::uint8_t>(payload));
				pong.insert(pong.end(), data.begin(), data.end());
				SendAll(c.sock, reinterpret_cast<const char*>(pong.data()), static_cast<int>(pong.size()));
				continue;
			}
			if (opcode == 0x1 || opcode == 0x0) {
				outText = std::move(data);
				if (!fin) {
					// ignore continuations for v1
				}
				return true;
			}
		}
		return false;
	}

	void DropClientLocked(const std::shared_ptr<Client>& c)
	{
		if (!c) {
			return;
		}
		CloseSock(c->sock);
		g_clients.erase(
			std::remove_if(
				g_clients.begin(),
				g_clients.end(),
				[&](const std::shared_ptr<Client>& x) { return x == c; }),
			g_clients.end());
	}

	void EnqueueTx(TxJob job)
	{
		std::lock_guard lock(g_mu);
		if (job.kind == TxKind::Broadcast) {
			// Keep only the latest frame — a backlog of 50ms ticks floods non-blocking sends.
			g_tx.erase(
				std::remove_if(
					g_tx.begin(),
					g_tx.end(),
					[](const TxJob& j) { return j.kind == TxKind::Broadcast; }),
				g_tx.end());
		}
		g_tx.push_back(std::move(job));
	}

	void DropMatchingLocked(const std::string& token, const std::string& clientId)
	{
		std::vector<std::shared_ptr<Client>> drop;
		for (auto& c : g_clients) {
			if (!c) {
				continue;
			}
			if ((!token.empty() && c->token == token) || (!clientId.empty() && c->clientId == clientId)) {
				drop.push_back(c);
			}
		}
		for (auto& c : drop) {
			DropClientLocked(c);
		}
	}

	/** ServerLoop only: apply queued broadcasts / editor drops. */
	void DrainTx()
	{
		std::vector<TxJob> jobs;
		{
			std::lock_guard lock(g_mu);
			jobs.swap(g_tx);
		}
		for (auto& job : jobs) {
			if (job.kind == TxKind::DropMatch) {
				std::lock_guard lock(g_mu);
				DropMatchingLocked(job.token, job.clientId);
				continue;
			}
			// Broadcast — copy hello'd clients, send outside the list lock window as needed.
			std::vector<std::shared_ptr<Client>> targets;
			{
				std::lock_guard lock(g_mu);
				for (auto& c : g_clients) {
					if (c && c->helloOk && c->sock != INVALID_SOCKET) {
						targets.push_back(c);
					}
				}
			}
			for (auto& c : targets) {
				if (!c || c->sock == INVALID_SOCKET) {
					continue;
				}
				if (!SendWsText(c->sock, job.text)) {
					logger::warn(
						"COG Gate: dropping client '{}' — send failed (len={})",
						c->name.empty() ? c->clientId : c->name,
						job.text.size());
					std::lock_guard lock(g_mu);
					DropClientLocked(c);
				}
			}
		}
	}

	bool HasHelloClientLocked()
	{
		for (const auto& c : g_clients) {
			if (c && c->helloOk && c->sock != INVALID_SOCKET) {
				return true;
			}
		}
		return false;
	}

	void StopListenLocked();
	bool StartListenLocked();

	void HandleHello(std::shared_ptr<Client> c, const std::string& text)
	{
		// Runs on ServerLoop — sole thread allowed to SendWsText / DropClient on WS sockets.
		CogJson::Value root;
		std::string err;
		if (!CogJson::Parse(text, root, err) || !root.IsObject()) {
			SendWsText(c->sock, "{\"v\":1,\"type\":\"rejected\",\"reason\":\"bad_hello\"}");
			std::lock_guard lock(g_mu);
			DropClientLocked(c);
			return;
		}
		CogJson::ParseContext ctx;
		const auto type = ctx.GetString(root, "type");
		if (type != "hello") {
			return;
		}
		std::string name = ctx.GetString(root, "name");
		std::string token = ctx.GetString(root, "token");
		std::string clientId = ctx.GetString(root, "clientId");
		const std::string session = ctx.GetString(root, "session");
		if (name.empty()) {
			name = clientId == CogGateServer::kBuiltinClientId ? "COG Gate" : "Client";
		}

		{
			std::lock_guard lock(g_mu);
			const bool sessionOk = !g_listenSecret.empty() && session == g_listenSecret;
			const bool tokenOk = !token.empty() && g_issuedTokens.find(token) != g_issuedTokens.end();
			if (!sessionOk && !tokenOk) {
				SendWsText(c->sock, "{\"v\":1,\"type\":\"rejected\",\"reason\":\"bad_auth\"}");
				DropClientLocked(c);
				return;
			}
			// Session re-pair ignores a stale/blocked token; reconnect tokens still honour blocklist.
			const std::string blockToken = tokenOk ? token : std::string{};
			if (IsBlockedLocked(blockToken, clientId)) {
				SendWsText(c->sock, "{\"v\":1,\"type\":\"rejected\",\"reason\":\"blocked\"}");
				DropClientLocked(c);
				return;
			}
			if (!tokenOk) {
				token = NewToken();
				if (token.empty()) {
					SendWsText(c->sock, "{\"v\":1,\"type\":\"rejected\",\"reason\":\"bad_auth\"}");
					DropClientLocked(c);
					return;
				}
				g_issuedTokens.insert(token);
			}
			c->name = name;
			c->token = token;
			c->clientId = clientId;
			c->helloOk = true;
		}

		std::ostringstream welcome;
		welcome << "{\"v\":1,\"type\":\"welcome\",\"token\":\"" << CogRegistryJson::EscapeJson(token)
				<< "\",\"name\":\"" << CogRegistryJson::EscapeJson(name) << "\"}";
		SendWsText(c->sock, welcome.str());
	}

	void ServerLoop()
	{
		using clock = std::chrono::steady_clock;
		for (;;) {
			auto lastBroadcast = clock::now();
			while (g_wantListen.load()) {
			SOCKET listenSock = INVALID_SOCKET;
			{
				std::lock_guard lock(g_mu);
				if (g_wantListen.load() && g_listen == INVALID_SOCKET) {
					StartListenLocked();
				}
				listenSock = g_listen;
			}
			if (listenSock != INVALID_SOCKET) {
				fd_set rfds;
				FD_ZERO(&rfds);
				FD_SET(listenSock, &rfds);
				timeval tv{ 0, 50000 };
				if (select(0, &rfds, nullptr, nullptr, &tv) > 0 && FD_ISSET(listenSock, &rfds)) {
					sockaddr_in addr{};
					int alen = sizeof(addr);
					SOCKET cs = accept(listenSock, reinterpret_cast<sockaddr*>(&addr), &alen);
					if (cs != INVALID_SOCKET) {
						u_long nonblock = 1;
						ioctlsocket(cs, FIONBIO, &nonblock);
						std::thread([cs]() {
							std::string req;
							char buf[2048];
							const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(5);
							while (std::chrono::steady_clock::now() < deadline) {
								const int n = recv(cs, buf, sizeof(buf), 0);
								if (n > 0) {
									req.append(buf, buf + n);
									if (req.find("\r\n\r\n") != std::string::npos) {
										break;
									}
								} else if (n == 0 || WSAGetLastError() != WSAEWOULDBLOCK) {
									closesocket(cs);
									return;
								} else {
									std::this_thread::sleep_for(std::chrono::milliseconds(10));
								}
							}
							if (req.find("\r\n\r\n") == std::string::npos) {
								closesocket(cs);
								return;
							}
							std::shared_ptr<Client> client;
							if (!HandleHttpOrUpgrade(cs, req, client)) {
								closesocket(cs);
								return;
							}
							if (client) {
								std::lock_guard lock(g_mu);
								if (!g_wantListen.load() || g_listen == INVALID_SOCKET) {
									CloseSock(client->sock);
									return;
								}
								g_clients.push_back(std::move(client));
							}
						}).detach();
					}
				}
			} else {
				std::this_thread::sleep_for(std::chrono::milliseconds(50));
			}

			// Client IO (ServerLoop-only sends: ping→pong, hello welcome/reject)
			std::vector<std::shared_ptr<Client>> snapshot;
			{
				std::lock_guard lock(g_mu);
				snapshot = g_clients;
			}
			for (auto& c : snapshot) {
				if (!c || c->sock == INVALID_SOCKET) {
					continue;
				}
				char buf[4096];
				const int n = recv(c->sock, buf, sizeof(buf), 0);
				if (n > 0) {
					c->rx.insert(c->rx.end(), buf, buf + n);
					std::string msg;
					while (ParseWsFrames(*c, msg)) {
						if (!c->helloOk) {
							HandleHello(c, msg);
						}
					}
				} else if (n == 0 || (n < 0 && WSAGetLastError() != WSAEWOULDBLOCK)) {
					std::lock_guard lock(g_mu);
					DropClientLocked(c);
					continue;
				}
				if (!c->helloOk &&
					std::chrono::steady_clock::now() - c->connectedAt > kHelloTimeout) {
					std::lock_guard lock(g_mu);
					DropClientLocked(c);
				}
			}

			DrainTx();

			if (std::chrono::steady_clock::now() - lastBroadcast >= kBroadcastInterval) {
				lastBroadcast = std::chrono::steady_clock::now();
				bool needFrame = false;
				{
					std::lock_guard lock(g_mu);
					needFrame = g_listen != INVALID_SOCKET && HasHelloClientLocked();
				}
				if (needFrame) {
					if (auto* task = SKSE::GetTaskInterface()) {
						task->AddTask([]() { CogGateServer::TickBroadcast(); });
					}
				}
			}
		}

		{
			std::lock_guard lock(g_mu);
			g_tx.clear();
			StopListenLocked();
			g_bindError.clear();
		}
		g_threadStarted.store(false);
		// Gate re-added while we were stopping — keep this thread instead of racing a new one.
		if (g_wantListen.load()) {
			bool expected = false;
			if (g_threadStarted.compare_exchange_strong(expected, true)) {
				continue;
			}
		}
		return;
		}
	}

	void StopListenLocked()
	{
		CloseSock(g_listen);
		g_port = 0;
		// Keep g_listenSecret + g_issuedTokens so a companion page opened earlier can hello again
		// after the player re-adds a Gate (same session). Remint only when secret was never set.
		for (auto& c : g_clients) {
			if (c) {
				CloseSock(c->sock);
			}
		}
		g_clients.clear();
	}

	bool StartListenLocked()
	{
		if (!EnsureWsa()) {
			g_bindError = "WSAStartup failed";
			return false;
		}
		if (g_listen != INVALID_SOCKET) {
			return true;
		}
		g_bindError.clear();
		// Prefer the last bound port so an open companion tab (location.host) reconnects without refresh.
		std::vector<std::uint16_t> ports;
		if (g_portPreferred >= kPortFirst && g_portPreferred <= kPortLast) {
			ports.push_back(g_portPreferred);
		}
		for (std::uint16_t port = kPortFirst; port <= kPortLast; ++port) {
			if (port != g_portPreferred) {
				ports.push_back(port);
			}
		}
		for (std::uint16_t port : ports) {
			SOCKET s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
			if (s == INVALID_SOCKET) {
				continue;
			}
			BOOL yes = TRUE;
			setsockopt(s, SOL_SOCKET, SO_REUSEADDR, reinterpret_cast<const char*>(&yes), sizeof(yes));
			sockaddr_in addr{};
			addr.sin_family = AF_INET;
			addr.sin_port = htons(port);
			inet_pton(AF_INET, "127.0.0.1", &addr.sin_addr);
			if (bind(s, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) != 0) {
				closesocket(s);
				continue;
			}
			if (listen(s, 8) != 0) {
				closesocket(s);
				continue;
			}
			u_long nonblock = 1;
			ioctlsocket(s, FIONBIO, &nonblock);
			g_listen = s;
			g_port = port;
			g_portPreferred = port;
			EnsureListenSecretLocked();
			logger::info("COG Gate: listening on http://127.0.0.1:{}/  ws://127.0.0.1:{}/ws", port, port);
			return true;
		}
		g_bindError = "Could not bind 127.0.0.1:35816-35825";
		logger::error("COG Gate: {}", g_bindError);
		return false;
	}
}

namespace CogGateServer
{
	void LoadBlockedFromDisk()
	{
		std::lock_guard lock(g_mu);
		g_blocked.clear();
		const auto path = BlockedPath();
		std::string raw;
		if (!ReadFileBytes(path, raw) || raw.empty()) {
			return;
		}
		CogJson::Value root;
		std::string err;
		if (!CogJson::Parse(raw, root, err) || !root.IsArray()) {
			return;
		}
		CogJson::ParseContext ctx;
		for (const auto& item : root.arrayValue) {
			if (!item.IsObject()) {
				continue;
			}
			Blocked b;
			b.token = ctx.GetString(item, "token");
			b.clientId = ctx.GetString(item, "clientId");
			b.name = ctx.GetString(item, "name");
			if (!b.token.empty() || !b.clientId.empty()) {
				g_blocked.push_back(std::move(b));
			}
		}
	}

	void SaveBlockedToDisk()
	{
		std::vector<Blocked> copy;
		{
			std::lock_guard lock(g_mu);
			copy = g_blocked;
		}
		std::ostringstream o;
		o << "[";
		bool first = true;
		for (const auto& b : copy) {
			if (!first) {
				o << ",";
			}
			first = false;
			o << "{\"token\":\"" << CogRegistryJson::EscapeJson(b.token) << "\",\"clientId\":\""
			  << CogRegistryJson::EscapeJson(b.clientId) << "\",\"name\":\""
			  << CogRegistryJson::EscapeJson(b.name) << "\"}";
		}
		o << "]";
		std::ofstream out(BlockedPath(), std::ios::binary | std::ios::trunc);
		out << o.str();
	}

	void SyncLifecycle()
	{
		const bool want = CogRegistry::Get().HasAnyGateGizmo();
		g_wantListen.store(want);
		if (want) {
			{
				std::lock_guard lock(g_mu);
				if (g_listen == INVALID_SOCKET) {
					StartListenLocked();
				}
			}
			bool expected = false;
			if (g_threadStarted.compare_exchange_strong(expected, true)) {
				std::thread(ServerLoop).detach();
			}
			return;
		}
		// No Gate: ServerLoop stops itself when running. If the thread never started (or already
		// exited), close any listen socket here so we do not leave a bind orphan.
		if (!g_threadStarted.load()) {
			std::lock_guard lock(g_mu);
			g_tx.clear();
			StopListenLocked();
			g_bindError.clear();
		}
	}

	void TickBroadcast()
	{
		// Main thread: build JSON only; ServerLoop DrainTx owns all client sends.
		if (CogRegistry::Get().IsLoading()) {
			return;
		}
		{
			std::lock_guard lock(g_mu);
			if (g_listen == INVALID_SOCKET || !HasHelloClientLocked()) {
				return;
			}
		}
		const auto frame = CogRegistry::Get().BuildGateGearFrameJson();
		if (frame.empty()) {
			return;
		}
		EnqueueTx(TxJob{ TxKind::Broadcast, frame, {}, {} });
	}

	std::string StatusJson()
	{
		std::lock_guard lock(g_mu);
		std::ostringstream o;
		o << "{\"bound\":" << (g_listen != INVALID_SOCKET ? "true" : "false") << ",\"port\":" << g_port
		  << ",\"error\":\"" << CogRegistryJson::EscapeJson(g_bindError) << "\"";
		if (g_port) {
			o << ",\"pageUrl\":\"http://127.0.0.1:" << g_port << "/\""
			  << ",\"wsUrl\":\"ws://127.0.0.1:" << g_port << "/ws\"";
		} else {
			o << ",\"pageUrl\":\"\",\"wsUrl\":\"\"";
		}
		o << ",\"connections\":[";
		bool first = true;
		std::unordered_map<std::string, std::shared_ptr<Client>> byToken;
		for (const auto& c : g_clients) {
			if (!c || !c->helloOk) {
				continue;
			}
			byToken[c->token.empty() ? c->clientId : c->token] = c;
		}
		for (const auto& [_, c] : byToken) {
			if (!first) {
				o << ",";
			}
			first = false;
			o << "{\"name\":\"" << CogRegistryJson::EscapeJson(c->name) << "\",\"token\":\""
			  << CogRegistryJson::EscapeJson(c->token) << "\",\"clientId\":\""
			  << CogRegistryJson::EscapeJson(c->clientId) << "\"}";
		}
		o << "],\"blocked\":[";
		first = true;
		for (const auto& b : g_blocked) {
			if (!first) {
				o << ",";
			}
			first = false;
			o << "{\"name\":\"" << CogRegistryJson::EscapeJson(b.name) << "\",\"token\":\""
			  << CogRegistryJson::EscapeJson(b.token) << "\",\"clientId\":\""
			  << CogRegistryJson::EscapeJson(b.clientId) << "\"}";
		}
		o << "]}";
		return o.str();
	}

	void StopClient(const std::string& token, const std::string& clientId)
	{
		EnqueueTx(TxJob{ TxKind::DropMatch, {}, token, clientId });
	}

	void BlockClient(const std::string& token, const std::string& clientId, const std::string& name)
	{
		{
			std::lock_guard lock(g_mu);
			if (!IsBlockedLocked(token, clientId)) {
				g_blocked.push_back(Blocked{ token, clientId, name });
			}
			if (!token.empty()) {
				g_issuedTokens.erase(token);
			}
		}
		EnqueueTx(TxJob{ TxKind::DropMatch, {}, token, clientId });
		SaveBlockedToDisk();
	}

	void UnblockClient(const std::string& token, const std::string& clientId)
	{
		{
			std::lock_guard lock(g_mu);
			g_blocked.erase(
				std::remove_if(
					g_blocked.begin(),
					g_blocked.end(),
					[&](const Blocked& b) {
						return (!token.empty() && b.token == token) ||
							   (!clientId.empty() && b.clientId == clientId);
					}),
				g_blocked.end());
		}
		SaveBlockedToDisk();
	}
}
