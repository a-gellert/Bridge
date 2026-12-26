-- Lean bridges found by pruning a reference solution while the truck keeps winning.
--   M.find(level)         the cheapest bridge the simulation still accepts (single beams go one by
--                         one). It tells how hard a level really is: `beams` = pieces a player must
--                         place, `cost / budget` = the share of the budget a good bridge takes.
--   M.tidy(level, limit)  a sturdy, tidy bridge: mirrored beams leave in pairs and the peak stress
--                         stays under `limit`; every vehicle that could cross the reference
--                         bridge still can. build_campaign.js uses it as the reference (hint)
--                         bridge, so budgets follow the bridge a level needs, not an overbuilt one.
-- Used by tests/curve.lua and tools/gen/build_campaign.js.
local Blueprint = require("game.bridge.blueprint")
local terrain = require("game.physics.terrain")
local materials = require("game.config.materials")
local Run = require("game.core.run")
local level_check = require("level_check")

local M = {}

local function cost_of(b)
	return materials.beam_cost(b[1], math.sqrt((b[4] - b[2]) ^ 2 + (b[5] - b[3]) ^ 2))
end

local function wins(level, geo, list, vehicle)
	local bp = Blueprint.new(level, geo)
	for _, b in ipairs(list) do bp:add_beam(b[1], b[2], b[3], b[4], b[5], { no_undo = true, force = true }) end
	local run, stress = level_check.simulate(level, geo, bp, vehicle or "truck")
	return run.status == Run.WON, stress, run, bp:cost()
end
M.wins = wins

local function prune(level, geo, order)
	local list = {}
	for i, b in ipairs(level.solution) do list[i] = b end
	local queue = {}
	for i, b in ipairs(list) do queue[i] = { b = b, c = cost_of(b), i = i } end
	table.sort(queue, function(x, y)
		if x.c ~= y.c then
			if order == "dear" then return x.c > y.c end
			return x.c < y.c
		end
		return x.i < y.i
	end)
	for _, q in ipairs(queue) do
		local rest = {}
		for _, b in ipairs(list) do if b ~= q.b then rest[#rest + 1] = b end end
		if #rest > 0 and wins(level, geo, rest) then list = rest end
	end
	return list
end

-- Returns { beams, cost, stress, list }.
function M.find(level)
	local geo = terrain.build(level)
	local best
	for _, order in ipairs({ "dear", "cheap" }) do
		local list = prune(level, geo, order)
		local ok, stress, _, cost = wins(level, geo, list)
		if ok and (not best or cost < best.cost) then
			best = { beams = #list, cost = cost, stress = stress, list = list }
		end
	end
	return best
end

-- Beams grouped with their mirror image inside each connected part of the bridge.
local function mirror_groups(list)
	local parent = {}
	local function root(k)
		while parent[k] ~= k do k = parent[k] end
		return k
	end
	local function id(x, y) return string.format("%.2f:%.2f", x, y) end
	for _, b in ipairs(list) do
		local a, c = id(b[2], b[3]), id(b[4], b[5])
		parent[a] = parent[a] or a
		parent[c] = parent[c] or c
		parent[root(a)] = root(c)
	end
	local lo, hi = {}, {}
	for _, b in ipairs(list) do
		local r = root(id(b[2], b[3]))
		lo[r] = math.min(lo[r] or 1e9, b[2], b[4])
		hi[r] = math.max(hi[r] or -1e9, b[2], b[4])
	end
	local by_key, groups, group_of = {}, {}, {}
	local function key(mat, x1, y1, x2, y2)
		if x1 > x2 or (x1 == x2 and y1 > y2) then x1, y1, x2, y2 = x2, y2, x1, y1 end
		return string.format("%s|%.2f|%.2f|%.2f|%.2f", mat, x1, y1, x2, y2)
	end
	for _, b in ipairs(list) do by_key[key(b[1], b[2], b[3], b[4], b[5])] = b end
	for _, b in ipairs(list) do
		if not group_of[b] then
			local r = root(id(b[2], b[3]))
			local s = lo[r] + hi[r]
			local twin = by_key[key(b[1], s - b[2], b[3], s - b[4], b[5])]
			local g = { b }
			if twin and twin ~= b and not group_of[twin] then g[2] = twin end
			for _, x in ipairs(g) do group_of[x] = g end
			groups[#groups + 1] = g
		end
	end
	return groups
end

local function group_cost(g)
	local c = 0
	for _, b in ipairs(g) do c = c + cost_of(b) end
	return c
end

-- Boost and bounce pads are what their levels are about: they always stay.
local PINNED = { boost = true, bounce = true }

function M.tidy(level, limit)
	local geo = terrain.build(level)
	local light = {}
	for _, veh in ipairs({ "car", "moto" }) do
		if wins(level, geo, level.solution, veh) then light[#light + 1] = veh end
	end
	local function fine(list)
		local ok, stress, run, cost = wins(level, geo, list)
		ok = ok and run.broken == 0 and stress <= limit
		for _, veh in ipairs(light) do ok = ok and wins(level, geo, list, veh) end
		return ok, stress, cost
	end
	local ok0, stress0, cost0 = fine(level.solution)
	if not ok0 then return nil, stress0 end
	local best = { list = level.solution, cost = cost0, stress = stress0 }
	for _, order in ipairs({ "dear", "cheap" }) do
		local list = level.solution
		local changed = true
		while changed do
			changed = false
			local groups = mirror_groups(list)
			for i, g in ipairs(groups) do groups[i] = { g = g, c = group_cost(g), i = i } end
			table.sort(groups, function(x, y)
				if x.c ~= y.c then
					if order == "dear" then return x.c > y.c end
					return x.c < y.c
				end
				return x.i < y.i
			end)
			for _, q in ipairs(groups) do
				local drop, rest = {}, {}
				for _, b in ipairs(q.g) do if not PINNED[b[1]] then drop[b] = true end end
				for _, b in ipairs(list) do if not drop[b] then rest[#rest + 1] = b end end
				if #rest > 0 and #rest < #list and fine(rest) then
					list = rest
					changed = true
				end
			end
		end
		local _, stress, cost = fine(list)
		if cost < best.cost then best = { list = list, cost = cost, stress = stress } end
	end
	best.beams = #best.list
	return best
end

return M
