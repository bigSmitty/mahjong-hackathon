// C++ starter bot for the Mahjong Hackathon.
//
// The referee starts this program once per match and keeps it running. It sends one JSON object per line
// on stdin; we answer every line with exactly one JSON object per line on stdout, echoing its "id".
// stdout is the wire: debug output goes to std::cerr, which the referee saves to logs/<run>/.
//
// Strategy: random legal moves, but always declare Mah Jongg when it's legal. Replace decide().
//
// Build:   node setup.mjs does it for you. By hand:
//            g++ -std=c++17 -O2 -o bots/cpp/starter_bot bots/cpp/starter_bot.cpp           (Linux/macOS)
//            g++ -std=c++17 -O2 -static -o bots/cpp/starter_bot.exe bots/cpp/starter_bot.cpp   (Windows, MinGW)
//            cl /std:c++17 /O2 /EHsc /Fe:bots\cpp\starter_bot.exe bots\cpp\starter_bot.cpp    (Windows, MSVC)
// Play:    npx tsx referee/referee.ts --bot "Cpp=./bots/cpp/starter_bot"   (".exe" is added on Windows)
// Replay:  ./bots/cpp/starter_bot < logs/<run>/Cpp.in.jsonl
//          (Windows cmd.exe:  bots\cpp\starter_bot.exe < logs\<run>\Cpp.in.jsonl)

#include <algorithm>
#include <iostream>
#include <random>
#include <string>
#include <vector>

#include "third_party/json.hpp"  // nlohmann/json, one header, MIT license

using json = nlohmann::json;

static std::mt19937 rng(12345);  // fixed seed: same messages in, same moves out (easy to debug)

// ---------------------------------------------------------------------------------- helpers

// n random non-joker tiles from the hand (jokers can never be passed).
static std::vector<std::string> randomNonJokers(const json& hand, int n) {
    std::vector<std::string> pool;
    for (const auto& t : hand)
        if (t != "J") pool.push_back(t);
    std::shuffle(pool.begin(), pool.end(), rng);
    pool.resize(std::min<size_t>(pool.size(), n));
    return pool;
}

template <typename T>
static T randomOf(const std::vector<T>& v) {
    return v[std::uniform_int_distribution<size_t>(0, v.size() - 1)(rng)];
}

// ---------------------------------------------------------------------------------- strategy

static json decide(const json& msg) {
    const std::string phase = msg["phase"];
    const json& legal = msg["legal"];
    const json& hand = msg["you"]["hand"];

    if (phase == "charleston") {
        if (legal["mahjong"].get<bool>()) return {{"action", "mahjong"}};
        return {{"action", "charleston"}, {"tiles", randomNonJokers(hand, legal["count"])}, {"blind", 0}};
    }
    if (phase == "vote") return {{"action", "vote"}, {"continue", randomOf<bool>({true, false})}};
    if (phase == "courtesyOffer") return {{"action", "courtesyOffer"}, {"count", 0}};
    if (phase == "courtesy") return {{"action", "courtesy"}, {"tiles", randomNonJokers(hand, legal["count"])}};
    if (phase == "turn") {
        if (legal["mahjong"].get<bool>()) return {{"action", "mahjong"}};
        std::vector<std::string> options;
        for (const auto& t : legal["discard"])
            if (t != "J") options.push_back(t);  // keep jokers
        if (options.empty()) options.push_back("J");
        return {{"action", "discard"}, {"tile", randomOf(options)}};
    }
    if (phase == "call") {
        if (legal["mahjong"].get<bool>()) return {{"action", "mahjong"}};
        return {{"action", "pass"}};
    }
    throw std::runtime_error("unknown phase " + phase);
}

// The simplest legal move, used after a retry or an exception so the bot never stalls.
static json safeMove(const json& msg) {
    const std::string phase = msg["phase"];
    const json& legal = msg["legal"];
    std::vector<std::string> plain;
    for (const auto& t : msg["you"]["hand"])
        if (t != "J") plain.push_back(t);
    auto first = [&](size_t n) { return std::vector<std::string>(plain.begin(), plain.begin() + std::min(n, plain.size())); };
    if (phase == "charleston") return {{"action", "charleston"}, {"tiles", first(3)}, {"blind", 0}};
    if (phase == "vote") return {{"action", "vote"}, {"continue", false}};
    if (phase == "courtesyOffer") return {{"action", "courtesyOffer"}, {"count", 0}};
    if (phase == "courtesy") return {{"action", "courtesy"}, {"tiles", first(legal["count"].get<size_t>())}};
    if (phase == "turn") return {{"action", "discard"}, {"tile", plain.empty() ? "J" : plain[0]}};
    return {{"action", "pass"}};
}

// ---------------------------------------------------------------------------------- the loop

int main() {
    json lastDecide;
    std::string line;
    while (std::getline(std::cin, line)) {  // sleeps here until the referee speaks; false at end of match
        if (line.empty()) continue;
        json msg = json::parse(line);
        const std::string type = msg["type"];
        json reply = json::object();
        try {
            if (type == "hello") {
                std::cerr << "hello: " << msg["card"]["targets"].size() << " targets on the card\n";
                reply["name"] = "CppStarter";
            } else if (type == "decide") {
                lastDecide = msg;
                reply = decide(msg);
            } else if (type == "retry") {
                std::cerr << "retry (" << msg["code"].get<std::string>() << "): " << msg["reason"].get<std::string>() << '\n';
                reply = safeMove(lastDecide);
            } else if (type == "gameOver") {
                std::cerr << "game " << msg["game"] << " over: " << msg["result"]["type"] << '\n';
            }
        } catch (const std::exception& e) {
            std::cerr << "error: " << e.what() << '\n';
            if (type == "decide" || type == "retry") reply = safeMove(lastDecide);
        }
        reply["id"] = msg["id"];
        std::cout << reply.dump() << std::endl;  // std::endl flushes; '\n' alone can sit in the buffer
    }
}
