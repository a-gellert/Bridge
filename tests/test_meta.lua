-- Meta layer: wallet, skin purchases/selection, fail streaks, salary and achievements.
local progress = require("game.core.progress")
local achievements = require("game.core.achievements")
local skins = require("game.config.skins")
local levels = require("game.levels.levels")
local economy = require("game.config.economy")
local missions = require("game.core.missions")
local daily = require("game.core.daily")
local clock = require("game.core.clock")

local store
progress.set_storage({
	load = function() return store end,
	save = function(d) store = d end,
})
progress.load()

local function eq(a, b, msg)
	if a ~= b then error((msg or "") .. ": expected " .. tostring(b) .. ", got " .. tostring(a), 2) end
end

-- defaults
eq(progress.wallet(), 0, "fresh wallet")
assert(progress.skin_owned("body:classic"), "classic paint owned")
assert(progress.skin_owned("wheel:classic"), "stock wheels owned")
assert(progress.skin_owned("topper:none"), "no topper owned")
eq(progress.skin_for("body", "truck"), "classic", "default paint")
eq(progress.owned_skin_count(), 3, "three default items")

-- wallet
progress.add_money(100)
eq(progress.wallet(), 100, "money added")
assert(not progress.spend(150), "cannot overspend")
assert(progress.spend(40), "spend")
eq(progress.wallet(), 60, "wallet after spend")

-- purchases
local ok, why = progress.buy_skin("body:toxic", 140)
assert(not ok and why == "money", "not enough money for paint")
progress.add_money(200)
assert(progress.buy_skin("body:toxic", 140), "buy paint")
assert(progress.skin_owned("body:toxic"), "paint owned")
progress.select_skin("body", "truck", "toxic")
eq(progress.skin_for("body", "truck"), "toxic", "paint selected")
eq(progress.skin_for("body", "car"), "classic", "selection is per vehicle")

-- fail streak and win reset
local lvl = levels.get(1)
progress.record_fail(lvl)
progress.record_fail(lvl)
eq(progress.fail_streak(lvl.id), 2, "two failures")
progress.record_fail(lvl)
eq(progress.fail_streak(lvl.id), 3, "three failures (assist available)")
local res = progress.record_win(lvl, 3, 360, { clean = true })
eq(progress.fail_streak(lvl.id), 0, "win clears the streak")
assert(res.salary and res.salary > 0, "win pays a salary")
eq(res.wallet, progress.wallet(), "result reports the wallet")

-- salary math: 28 % of the budget left -> 28, + 3*10 + 25 = 83; $360 is under the par price -> medal
eq(res.salary, 83 + economy.MEDAL, "salary from the budget left + clean + stars + medal")
assert(res.new_medal and progress.has_medal(lvl.id) and progress.medal_count() == 1, "thrift medal")

-- repeating the same result pays a quarter, a better one pays the difference, never the full sum again
res = progress.record_win(lvl, 3, 360, { clean = true })
eq(res.salary, 20, "repeat pays 25 %")
assert(not res.new_medal and res.medal, "the medal pays once")
local l2 = levels.get(2)
local first = progress.record_win(l2, 1, l2.budget, {})
eq(first.salary, 10, "whole budget, bike, broken deck")
assert(not first.medal, "no medal over the par price")
local better = progress.record_win(l2, 3, l2.par, { clean = true })
eq(better.salary, progress.salary(l2.budget, l2.par, 3, true) - 10 + economy.MEDAL, "improvement pays the difference")

-- the hint's bridge earns no medal; coins pay once each and a bonus for the full set
local l3 = levels.get(3)
local hinted = progress.record_win(l3, 3, l3.par, { no_medal = true, coins = { [1] = true, [2] = true } })
assert(not hinted.medal, "no medal for the bridge built by the hint")
eq(hinted.coin_cash, 2 * economy.COIN, "two coins")
local all = {}
for i = 1, #l3.coins do all[i] = true end
local rest = progress.record_win(l3, 3, l3.par, { coins = all })
eq(rest.new_coins, #l3.coins - 2, "only new coins count")
eq(rest.coin_cash, (#l3.coins - 2) * economy.COIN + economy.COINS_ALL, "full set bonus")
eq(progress.record_win(l3, 3, l3.par, { coins = all }).coin_cash, 0, "coins never pay twice")

-- achievements unlock once and pay the reward
local before = progress.wallet()
local list = achievements.check({ stats = { built = 1 } })
assert(#list == 1 and list[1].id == "first_bridge", "first bridge achievement")
assert(progress.wallet() == before + list[1].reward, "achievement reward paid")
assert(#achievements.check({ stats = { built = 1 } }) == 0, "no duplicate achievement")

-- golden paint + collector
progress.grant_skin("body:gold")
local list2 = achievements.check_meta()
local has_gold = false
for _, a in ipairs(list2) do if a.id == "golden" then has_gold = true end end
assert(has_gold, "golden achievement")
assert(#achievements.list == 15, "15 achievements")

-- skipping a level opens the next one, but the path comes back to it at the end
local l4, l5 = levels.get(4), levels.get(5)
assert(progress.level_unlocked(4) and not progress.level_unlocked(5), "level 5 is closed")
eq(progress.next_level(), 4, "the path stands at level 4")
progress.skip_level(l4.id)
assert(progress.level_unlocked(5) and progress.skipped(l4.id), "skip opens the next level")
eq(progress.next_level(), 5, "the path goes on")
progress.record_win(l4, 1, l4.budget, {})
assert(not progress.skipped(l4.id), "a win clears the skip mark")

-- ------------------------------------------------------------------ days
local now = os.time({ year = 2026, month = 3, day = 1, hour = 23, min = 50 })
clock.now = function() return now end
local day0 = clock.day()
now = now + 20 * 60
eq(clock.day(), day0 + 1, "a new day starts at local midnight")
now = os.time({ year = 2027, month = 1, day = 1, hour = 0 })
local ny = clock.day()
now = os.time({ year = 2026, month = 12, day = 31, hour = 23 })
eq(clock.day(), ny - 1, "the day counter survives new year")
local function next_day(n) now = now + 86400 * (n or 1) end

-- gift card: one step per visit day, a missed week loses nothing, the 7th step brings the party hat
assert(daily.gift_ready(), "gift after three solved levels")
for step = 1, #economy.GIFTS do
	local w = progress.wallet()
	local g = daily.claim_gift()
	eq(g.step, step, "gift step")
	eq(progress.wallet(), w + economy.GIFTS[step], "gift paid")
	assert(not daily.gift_ready() and daily.claim_gift() == nil, "one gift a day")
	eq(g.skin, step == #economy.GIFTS and economy.GIFT_SKIN or nil, "gift skin on the last step only")
	next_day(step == 3 and 9 or 1)
end
assert(progress.skin_owned(economy.GIFT_SKIN), "party hat owned")
eq((daily.gift_step()), 1, "the card starts again")

-- level of the day: stable during the day, solved before, pays once
assert(daily.challenge() == nil, "needs five solved levels")
for i = 5, 12 do progress.level_state(levels.get(i).id).stars = 1 end
local seen = {}
for _ = 1, 30 do
	local c = daily.challenge()
	assert(c.index ~= 1 and progress.stats and progress.stars(c.id) > 0, "a known level, never 1-1")
	eq(daily.challenge().id, c.id, "same level all day")
	eq(c.budget, levels.by_id[c.id].par, "the medal price is the budget")
	eq(daily.complete_challenge(), economy.CHALLENGE, "challenge pays")
	eq(daily.complete_challenge(), 0, "challenge pays once")
	assert(daily.challenge().done, "marked as done")
	seen[c.id] = true
	next_day()
end
local kinds = 0
for _ in pairs(seen) do kinds = kinds + 1 end
assert(kinds >= 6, "the daily level changes, got " .. kinds .. " different ones in 30 days")

-- garage money for a video is capped per day
for _ = 1, economy.FUND_PER_DAY do eq(daily.take_fund(), economy.FUND, "fund") end
eq(daily.take_fund(), 0, "daily cap")
next_day()
eq(daily.fund_left(), economy.FUND_PER_DAY, "cap resets tomorrow")

-- missions: three different goals; counting starts when a goal appears; a taken one is replaced
local ms = missions.list()
eq(#ms, missions.SLOTS, "three missions")
for i, m in ipairs(ms) do
	for j = i + 1, #ms do assert(m.id ~= ms[j].id, "no duplicate missions") end
end
local target = ms[1]
eq(missions.claim(1), 0, "nothing to take yet")
missions.newly_ready()
progress.bump(missions.by_id[target.id].stat, target.goal)
local ready = missions.newly_ready()
assert(#ready >= 1 and ready[1].id == target.id, "completed mission reported")
eq(#missions.newly_ready(), 0, "reported once")
local wallet0 = progress.wallet()
eq(missions.claim(1), target.cash, "mission pays")
eq(progress.wallet(), wallet0 + target.cash, "mission money arrives")
assert(missions.list()[1].id ~= target.id and missions.list()[1].have == 0, "a fresh goal takes the slot")
for _ = 1, 60 do -- the pool never runs dry and every goal is reachable
	for slot, m in ipairs(missions.list()) do
		assert(m.goal > 0 and m.cash > 0)
		progress.bump(missions.by_id[m.id].stat, m.goal)
		assert(missions.claim(slot) > 0, "claim " .. m.id)
	end
end

-- skins catalog is consistent
for _, kind in ipairs(skins.kinds) do
	local list = skins.list_of(kind)
	assert(#list >= 4, kind .. " has enough items")
	for _, item in ipairs(list) do
		assert(item.key == kind .. ":" .. item.id, "key " .. item.key)
		local ways = 0
		for _, k in ipairs({ "price", "stars", "medals", "gift", "rewarded" }) do if item[k] then ways = ways + 1 end end
		assert(ways == 1, item.key .. " needs exactly one way to get it")
		assert(skins.get(kind, item.id) == item, "lookup " .. item.key)
	end
end


-- a save from the previous campaign: stars and money stay, bridges for changed terrain go
store = {
	version = 1, wallet = 500, levels = { ["1-2"] = { stars = 3, best_cost = 900 }, ["2-5"] = { stars = 2, best_cost = 700 } },
	designs = { ["1-2"] = { 1 }, ["2-5"] = { 1 } }, stats = { wins = 4 }, skins = { owned = {} },
	sound = true, achievements = {},
}
progress.load()
eq(progress.wallet(), 500, "money kept")
eq(progress.stars("2-5"), 2, "stars kept")
assert(progress.design("1-2") and not progress.design("2-5"), "only bridges of unchanged levels are kept")
eq(progress.level_state("2-5").best_cost, nil, "old record dropped")
eq(#missions.list(), missions.SLOTS, "old save gets missions")

print(string.format("   wallet $%d, %d skins owned, %d achievements", progress.wallet(), progress.owned_skin_count(), progress.achievement_count()))
