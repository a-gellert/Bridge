-- Three short goals at a time ("collect 10 coins", "win twice with the bike"). A goal counts from the
-- moment it appears, pays when the player takes it, and is replaced by the next one of the pool;
-- when the pool comes round again the same goal is bigger. Progress is read from the profile
-- counters (progress.stats), so nothing else has to report to this module.
local progress = require("game.core.progress")

local M = {}

M.SLOTS = 3

-- stat = counter in progress.stats(), goals / cash per tier, after = solved levels before it may appear
M.pool = {
	{ id = "win", stat = "wins", icon = "flag", goals = { 3, 5, 8 }, cash = { 60, 90, 130 } },
	{ id = "coins", stat = "coins", icon = "coin", goals = { 8, 15, 25 }, cash = { 50, 80, 120 } },
	{ id = "clean", stat = "clean", icon = "check", goals = { 2, 4, 7 }, cash = { 50, 80, 120 } },
	{ id = "medals", stat = "medals", icon = "medal", goals = { 1, 3, 5 }, cash = { 60, 110, 160 } },
	{ id = "moto", stat = "moto", icon = "veh_moto", goals = { 1, 2, 4 }, cash = { 40, 60, 90 } },
	{ id = "crash", stat = "crashes", icon = "boom", goals = { 3, 5, 8 }, cash = { 40, 60, 80 } },
	{ id = "stunts", stat = "stunt_score", icon = "flip", goals = { 200, 500, 1000 }, cash = { 60, 90, 140 }, after = 7 },
	{ id = "challenge", stat = "challenges", icon = "target", goals = { 1, 2, 3 }, cash = { 80, 140, 200 }, after = 5 },
	{ id = "car", stat = "car", icon = "veh_car", goals = { 1, 3, 5 }, cash = { 40, 70, 100 } },
	{ id = "portals", stat = "portals", icon = "portal", goals = { 3, 6, 12 }, cash = { 60, 90, 140 }, after = 18 },
	{ id = "boosts", stat = "boosts", icon = "play", goals = { 5, 10, 20 }, cash = { 60, 90, 140 }, after = 20 },
	{ id = "stars", stat = "stars", icon = "star", goals = { 9, 15, 24 }, cash = { 60, 100, 150 } },
}

M.by_id = {}
for _, m in ipairs(M.pool) do M.by_id[m.id] = m end

local function state()
	return progress.get("missions")
end

local function is_active(id)
	for _, a in ipairs(state().active) do
		if a.id == id then return true end
	end
	return false
end

-- Next goal of the pool that is open and not on the list already.
local function draw(slot)
	local st = state()
	local solved = #progress.solved()
	for _ = 1, #M.pool do
		local def = M.pool[(st.cursor - 1) % #M.pool + 1]
		st.cursor = st.cursor % #M.pool + 1
		if solved >= (def.after or 0) and not is_active(def.id) then
			local tier = math.min(#def.goals, (st.tier[def.id] or 0) + 1)
			st.active[slot] = {
				id = def.id, goal = def.goals[tier], cash = def.cash[tier],
				base = progress.stats()[def.stat] or 0,
			}
			return
		end
	end
end

-- { { id, icon, have, goal, cash, ready }, ... }
function M.list()
	local st = state()
	local out = {}
	for slot = 1, M.SLOTS do
		local a = st.active[slot]
		if not a or not M.by_id[a.id] then
			st.active[slot] = nil
			draw(slot)
			a = st.active[slot]
		end
		local def = M.by_id[a.id]
		local have = math.max(0, math.min(a.goal, (progress.stats()[def.stat] or 0) - a.base))
		out[slot] = { id = a.id, icon = def.icon, have = have, goal = a.goal, cash = a.cash, ready = have >= a.goal }
	end
	return out
end

function M.ready_count()
	local n = 0
	for _, m in ipairs(M.list()) do
		if m.ready then n = n + 1 end
	end
	return n
end

-- Goals completed since the last call (each is reported once, for the toast).
function M.newly_ready()
	local out = {}
	for slot, m in ipairs(M.list()) do
		local a = state().active[slot]
		if m.ready and not a.told then
			a.told = true
			out[#out + 1] = m
		end
	end
	if #out > 0 then progress.save() end
	return out
end

-- Takes the reward and puts the next goal in the slot. Returns the money paid (0 = not ready).
function M.claim(slot)
	local m = M.list()[slot]
	if not m or not m.ready then return 0 end
	local st = state()
	st.tier[m.id] = (st.tier[m.id] or 0) + 1
	draw(slot)
	progress.add_money(m.cash)
	return m.cash
end

return M
