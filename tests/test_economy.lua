-- Money loop over the whole campaign: three kinds of players walk the path with the real reward code
-- and buy the cheapest thing they do not own. Guards the promise of game/config/economy.lua: the first
-- purchase comes at once, there is always something to save for, videos are never needed.
local progress = require("game.core.progress")
local levels = require("game.levels.levels")
local skins = require("game.config.skins")
local missions = require("game.core.missions")
local materials = require("game.config.materials")

local catalogue, items = 0, 0
for _, kind in ipairs(skins.kinds) do
	for _, item in ipairs(skins.list_of(kind)) do
		if (item.price or 0) > 0 then catalogue, items = catalogue + item.price, items + 1 end
	end
end

local function reference_cost(lvl)
	local sum = 0
	for _, b in ipairs(lvl.solution) do
		sum = sum + materials.beam_cost(b[1], math.sqrt((b[4] - b[2]) ^ 2 + (b[5] - b[3]) ^ 2))
	end
	return sum
end

-- skill 0..1: how close the bridge is to the reference price, how many coins and clean runs
local function play(name, skill)
	local store
	progress.set_storage({ load = function() return store end, save = function(d) store = d end })
	progress.load()
	local seed = 7
	local function rnd()
		seed = (seed * 16807) % 2147483647
		return seed / 2147483647
	end
	local buys, last_buy, longest, earned = {}, 0, 0, 0
	for pos, index in ipairs(levels.path) do
		local lvl = levels.get(index)
		local ref = reference_cost(lvl)
		local cost = ref + (lvl.budget - ref) * math.max(0, rnd() * 1.3 - skill * 0.9)
		local stars = rnd() < 0.55 + 0.4 * skill and 3 or 2
		local coins = {}
		for i = 1, #lvl.coins do coins[i] = rnd() < 0.55 + 0.4 * skill or nil end
		local r = progress.record_win(lvl, stars, math.min(lvl.budget, cost), {
			clean = rnd() < 0.5 + 0.4 * skill, coins = coins, vehicle = stars == 3 and "truck" or "car",
		})
		earned = earned + r.salary
		if pos % 3 == 0 then progress.bump("crashes", 2) end
		for slot = 1, missions.SLOTS do earned = earned + missions.claim(slot) end
		local item = progress.next_purchase()
		while item and progress.wallet() >= item.price do
			assert(progress.buy_skin(item.key, item.price))
			buys[#buys + 1] = pos
			longest = math.max(longest, pos - last_buy)
			last_buy = pos
			item = progress.next_purchase()
		end
	end
	print(string.format("   %-7s earned $%d, bought %d of %d, first after level %d, 5th after %s, longest wait %d levels, all bought: %s",
		name, earned, #buys, items, buys[1] or -1, tostring(buys[5]), longest, #buys == items and "level " .. last_buy or "no"))
	return { buys = buys, longest = longest, last = last_buy, earned = earned }
end

local weak, mid, strong = play("weak", 0), play("average", 0.5), play("strong", 1)
print(string.format("   catalogue: %d items for $%d", items, catalogue))
for _, p in ipairs({ weak, mid, strong }) do
	assert(p.buys[1] and p.buys[1] <= 2, "the first purchase must come within two levels")
	assert(p.buys[5] and p.buys[5] <= 12, "five purchases within the first 12 levels")
	assert(p.longest <= 40, "nothing to buy for " .. p.longest .. " levels in a row")
end
assert(#strong.buys < items or strong.last >= 100, "the catalogue is empty after level " .. strong.last)
assert(#weak.buys >= items * 0.75, "a weak player without videos must still reach most of the catalogue")
assert(strong.earned < weak.earned * 2.5, "skill pays too much more than playing on")
