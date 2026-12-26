-- Player progress: stars and best spend per level, saved designs, unlocks, wallet, skins,
-- achievements and settings. Pure Lua. The storage backend is injected by platform/boot.lua.
local levels = require("game.levels.levels")
local skins = require("game.config.skins")
local economy = require("game.config.economy")

local M = {}

local VERSION = 1
-- Bumped when the campaign's terrain changes: stars and money stay, bridges and records that belong
-- to the old terrain are dropped (levels in KEEP_DESIGNS did not change).
local CAMPAIGN = 4
local KEEP_DESIGNS = { ["1-1"] = true, ["1-2"] = true, ["1-3"] = true, ["1-4"] = true, ["1-5"] = true,
	["1-6"] = true, ["1-7"] = true, ["1-8"] = true }
local storage = {
	load = function() return nil end,
	save = function() end,
}

M.data = nil

function M.set_storage(s)
	storage = s
end

local function default_stats()
	return {
		attempts = 0, runs = 0, wins = 0, losses = 0, crashes = 0,
		built = 0, erased = 0, portals = 0, bounces = 0, boosts = 0, tricks = 0, stunt_score = 0,
		clean = 0, coins = 0, medals = 0, stars = 0, moto = 0, car = 0, truck = 0, challenges = 0,
	}
end

local function default_skins()
	return {
		owned = { ["body:classic"] = true, ["wheel:classic"] = true, ["topper:none"] = true },
		body = {}, wheel = {}, topper = {},
	}
end

local function default()
	return {
		version = VERSION,
		campaign = CAMPAIGN,
		-- [id] = { stars = 0..3, best_cost, attempts, fails, paid = best salary paid so far, medal = true,
		--          coins = { [i] = true }, hinted = true (the hint built the bridge), skipped = true }
		levels = {},
		designs = {},     -- [id] = serialized blueprint
		sound = true,
		music = true,
		haptics = true,
		lang = "",
		last_level = 1,
		tutorial_done = false,
		runs = 0,
		wallet = 0,       -- leftover budget dollars, spent in the garage
		skins = default_skins(),
		achievements = {}, -- [id] = true
		ftue = {},        -- [step] = true: one-shot FTUE analytics already reported
		stats = default_stats(),
		gift = { step = 0, day = 0 },                -- visit calendar (game/core/daily.lua)
		challenge = { day = 0, done = false },       -- level of the day
		missions = { active = {}, tier = {}, cursor = 1 }, -- game/core/missions.lua
		fund = { day = 0, n = 0 },                   -- garage money for a video, per day
	}
end

local function merge_defaults(d)
	local def = default()
	if d.campaign ~= CAMPAIGN then
		d.campaign = CAMPAIGN
		for id in pairs(d.designs or {}) do
			if not KEEP_DESIGNS[id] then d.designs[id] = nil end
		end
		for id, st in pairs(d.levels or {}) do
			if not KEEP_DESIGNS[id] then st.best_cost = nil end
		end
	end
	for k, v in pairs(def) do
		if d[k] == nil then d[k] = v end
	end
	-- nested tables from older saves
	local ds = default_stats()
	for k, v in pairs(ds) do
		if d.stats[k] == nil then d.stats[k] = v end
	end
	local dk = default_skins()
	if type(d.skins.owned) ~= "table" then d.skins.owned = {} end
	for k, v in pairs(dk.owned) do
		if d.skins.owned[k] == nil then d.skins.owned[k] = v end
	end
	for _, kind in ipairs(skins.kinds) do
		if type(d.skins[kind]) ~= "table" then d.skins[kind] = {} end
	end
	return d
end

function M.load()
	local ok, d = pcall(storage.load)
	if not ok or type(d) ~= "table" or d.version ~= VERSION then d = default() end
	M.data = merge_defaults(d)
	return M.data
end

function M.save()
	if M.data then pcall(storage.save, M.data) end
end

local function ensure()
	if not M.data then M.load() end
	return M.data
end

function M.level_state(id)
	local d = ensure()
	local st = d.levels[id]
	if not st then
		st = { stars = 0, attempts = 0 }
		d.levels[id] = st
	end
	return st
end

function M.stars(id)
	local st = ensure().levels[id]
	return st and st.stars or 0
end

function M.total_stars()
	local n = 0
	for _, st in pairs(ensure().levels) do n = n + (st.stars or 0) end
	return n
end

function M.chapter_stars(ch)
	local n = 0
	for i = ch.first, ch.last do n = n + M.stars(levels.list[i].id) end
	return n
end

function M.chapter_unlocked(ci)
	return levels.chapters[ci] ~= nil
end

function M.level_unlocked(index)
	local lvl = levels.list[index]
	if not lvl then return false end
	if index == lvl.chapter.first then return true end
	local prev = levels.list[index - 1].id
	return M.stars(prev) > 0 or M.skipped(prev)
end

-- A level the player gave up on: the next one is open, the stars can still be earned later.
function M.skipped(id)
	local st = ensure().levels[id]
	return st ~= nil and st.skipped == true and (st.stars or 0) == 0
end

function M.skip_level(id)
	local st = M.level_state(id)
	st.skipped = true
	st.fails = 0
	M.save()
end

-- First unlocked level without stars along the player path (levels.path), then the skipped
-- ones, else the last level played.
function M.next_level()
	local skipped
	for _, i in ipairs(levels.path) do
		local id = levels.list[i].id
		if M.level_unlocked(i) and M.stars(id) == 0 then
			if not M.skipped(id) then return i end
			skipped = skipped or i
		end
	end
	local d = ensure()
	return skipped or math.max(1, math.min(levels.COUNT, d.last_level or 1))
end

-- Campaign indices of the solved levels, in path order.
function M.solved()
	local out = {}
	for _, i in ipairs(levels.path) do
		if M.stars(levels.list[i].id) > 0 then out[#out + 1] = i end
	end
	return out
end

-- Where the biome card sends the player after the last level of a block: the first unlocked
-- unsolved level along the path in another chapter. nil when every other chapter is done.
function M.next_biome_level(index)
	local lvl = levels.list[index]
	if not lvl then return nil end
	for _, i in ipairs(levels.path) do
		if levels.list[i].chapter_index ~= lvl.chapter_index
			and M.level_unlocked(i) and M.stars(levels.list[i].id) == 0
			and not M.skipped(levels.list[i].id) then
			return i
		end
	end
	return nil
end

-- Salary of a win: a cheap bridge, a strong vehicle and an unbroken deck. Relative to the budget,
-- so a late level pays like an early one and the garage prices keep their meaning.
function M.salary(budget, cost, stars, clean)
	local saved = math.max(0, math.floor((1 - cost / math.max(1, budget)) * 100))
	return math.min(economy.SAVED_MAX, saved) + stars * economy.STAR + (clean and economy.CLEAN or 0)
end

-- Called when a vehicle reaches point B. Returns a summary for the result screen.
-- `opts.clean` = no beam broke, `opts.stunt_cash`, `opts.coins` = { [i] = true } picked up,
-- `opts.vehicle` = id for the mission counters.
function M.record_win(level, vehicle_stars, cost, opts)
	opts = opts or {}
	local d = ensure()
	local st = M.level_state(level.id)
	local prev = st.stars
	local prev_best = st.best_cost
	st.stars = math.max(prev, vehicle_stars)
	st.fails = 0
	if not st.best_cost or cost < st.best_cost then st.best_cost = cost end
	d.runs = (d.runs or 0) + 1
	d.stats = d.stats or default_stats()
	d.stats.runs = (d.stats.runs or 0) + 1
	d.stats.wins = (d.stats.wins or 0) + 1
	-- The first win pays in full; a better result pays the difference; a repeat pays a small share,
	-- so replaying is never punished and never beats playing on.
	local base = M.salary(level.budget or 0, cost, vehicle_stars, opts.clean)
	local stunt_cash = math.max(0, math.floor((opts.stunt_cash or 0) + 0.5))
	local salary
	if prev == 0 then
		salary = base + stunt_cash
	else
		local paid = st.paid or base -- wins from saves older than `paid`
		salary = math.max(base - paid, math.floor((base + stunt_cash) * economy.REPLAY), economy.REPLAY_MIN)
	end
	st.paid = math.max(st.paid or 0, base)
	-- road coins: each one pays once, all of them together pay a bonus
	st.coins = st.coins or {}
	local new_coins, have = 0, 0
	for i = 1, #(level.coins or {}) do
		if opts.coins and opts.coins[i] and not st.coins[i] then
			st.coins[i] = true
			new_coins = new_coins + 1
		end
		if st.coins[i] then have = have + 1 end
	end
	local coin_cash = new_coins * economy.COIN
	if new_coins > 0 and have == #level.coins then coin_cash = coin_cash + economy.COINS_ALL end
	-- thrift medal: the player's own bridge (`opts.no_medal` = built by the hint) for the par price
	local medal = level.par ~= nil and cost <= level.par and not opts.no_medal
	local new_medal = medal and not st.medal
	if new_medal then st.medal = true end
	local medal_cash = new_medal and economy.MEDAL or 0
	local total = salary + coin_cash + medal_cash
	d.wallet = (d.wallet or 0) + total
	local s = d.stats
	s.clean = (s.clean or 0) + (opts.clean and 1 or 0)
	s.coins = (s.coins or 0) + new_coins
	s.medals = (s.medals or 0) + (new_medal and 1 or 0)
	s.stars = (s.stars or 0) + (st.stars - prev)
	if opts.vehicle then s[opts.vehicle] = (s[opts.vehicle] or 0) + 1 end
	M.save()
	return {
		stars = st.stars,
		prev_stars = prev,
		new_stars = st.stars - prev,
		best_cost = st.best_cost,
		new_record = prev_best == nil or cost < prev_best,
		first_clear = prev == 0,
		stunt_cash = stunt_cash,
		new_coins = new_coins,
		coins_have = have,
		coin_cash = coin_cash,
		medal = st.medal == true,
		new_medal = new_medal,
		medal_cash = medal_cash,
		salary = total,
		wallet = d.wallet,
	}
end

function M.record_attempt(level)
	local st = M.level_state(level.id)
	local d = ensure()
	st.attempts = (st.attempts or 0) + 1
	d.last_level = level.index
	d.stats = d.stats or default_stats()
	d.stats.attempts = (d.stats.attempts or 0) + 1
	M.save()
end

-- Consecutive defeats on a level (drives the dynamic hint / +25% budget assist).
function M.record_fail(level)
	local st = M.level_state(level.id)
	st.fails = (st.fails or 0) + 1
	local d = ensure()
	d.stats = d.stats or default_stats()
	d.stats.losses = (d.stats.losses or 0) + 1
	M.save()
	return st.fails
end

function M.fail_streak(id)
	local st = ensure().levels[id]
	return st and st.fails or 0
end

-- ------------------------------------------------------------------ coins and thrift medals
function M.has_medal(id)
	local st = ensure().levels[id]
	return st ~= nil and st.medal == true
end

function M.medal_count()
	local n = 0
	for _, st in pairs(ensure().levels) do
		if st.medal then n = n + 1 end
	end
	return n
end

function M.coins_taken(id)
	local st = ensure().levels[id]
	return st and st.coins or {}
end

function M.coin_count(id)
	local n = 0
	for _ in pairs(M.coins_taken(id)) do n = n + 1 end
	return n
end

-- The hint built this bridge: no medal for it until the player changes it or starts over.
function M.set_hinted(id, on)
	local st = M.level_state(id)
	if (st.hinted or false) == on then return end
	st.hinted = on or nil
	M.save()
end

function M.hinted(id)
	local st = ensure().levels[id]
	return st ~= nil and st.hinted == true
end

function M.stats()
	local d = ensure()
	d.stats = d.stats or default_stats()
	return d.stats
end

function M.bump(kind, n)
	local d = ensure()
	d.stats = d.stats or default_stats()
	d.stats[kind] = (d.stats[kind] or 0) + (n or 1)
	M.save()
end

-- ------------------------------------------------------------------ wallet / skins
function M.wallet()
	return ensure().wallet or 0
end

function M.add_money(n)
	local d = ensure()
	d.wallet = (d.wallet or 0) + math.max(0, math.floor((n or 0) + 0.5))
	M.save()
	return d.wallet
end

function M.spend(n)
	local d = ensure()
	n = math.max(0, math.floor((n or 0) + 0.5))
	if (d.wallet or 0) < n then return false end
	d.wallet = d.wallet - n
	M.save()
	return true
end

function M.skin_owned(key)
	return ensure().skins.owned[key] == true
end

function M.owned_skin_count()
	local n = 0
	for _, v in pairs(ensure().skins.owned) do
		if v then n = n + 1 end
	end
	return n
end

-- Grants a skin without spending (rewarded video, achievement, star unlock).
function M.grant_skin(key)
	local d = ensure()
	if d.skins.owned[key] then return false end
	d.skins.owned[key] = true
	M.save()
	return true
end

-- Buys a skin with the wallet. Returns ok, reason ("owned" | "money" | "price").
function M.buy_skin(key, price)
	local d = ensure()
	if d.skins.owned[key] then return false, "owned" end
	price = math.max(0, math.floor((price or 0) + 0.5))
	if price > 0 then
		if (d.wallet or 0) < price then return false, "money" end
		d.wallet = d.wallet - price
	end
	d.skins.owned[key] = true
	M.save()
	return true
end

function M.select_skin(kind, vehicle, id)
	local d = ensure()
	d.skins[kind][vehicle] = id
	M.save()
end

-- What to save for: the cheapest item the player does not own yet (nil = everything bought).
function M.next_purchase()
	local best
	for _, kind in ipairs(skins.kinds) do
		for _, item in ipairs(skins.list_of(kind)) do
			if (item.price or 0) > 0 and not M.skin_owned(item.key) and (not best or item.price < best.price) then
				best = item
			end
		end
	end
	return best
end

-- Selected id of a cosmetic category for one vehicle.
function M.skin_for(kind, vehicle)
	local d = ensure()
	local id = d.skins[kind] and d.skins[kind][vehicle]
	if id and d.skins.owned[kind .. ":" .. id] then return id end
	return skins.default_id(kind)
end

-- ------------------------------------------------------------------ achievements
function M.has_achievement(id)
	return ensure().achievements[id] == true
end

function M.achievement_count()
	local n = 0
	for _, v in pairs(ensure().achievements) do
		if v then n = n + 1 end
	end
	return n
end

function M.unlock_achievement(id, reward)
	local d = ensure()
	if d.achievements[id] then return false end
	d.achievements[id] = true
	if reward and reward > 0 then d.wallet = (d.wallet or 0) + reward end
	M.save()
	return true
end

function M.design(id)
	return ensure().designs[id]
end

function M.save_design(id, list)
	ensure().designs[id] = list
	M.save()
end

function M.set_setting(key, value)
	ensure()[key] = value
	M.save()
end

-- Returns true only the first time a FTUE milestone is reached for this profile.
function M.ftue(step)
	local d = ensure()
	d.ftue = d.ftue or {}
	if d.ftue[step] then return false end
	d.ftue[step] = true
	M.save()
	return true
end

function M.get(key)
	return ensure()[key]
end

return M
