-- Worker of build_campaign.js (native LuaJIT, see tools/lua.js): tidies and measures a list of levels.
--   arg[3] = Lua file returning { { lvl = level table, limit = peak stress }, ... }     SHARD = "i/n"
-- One line per level: "LVL|<index>|ok|message|cost|stress|time|lean cost|lean beams|solution|coins".
local lean = require("lean")
local level_check = require("level_check")
local Blueprint = require("game.bridge.blueprint")
local terrain = require("game.physics.terrain")
local materials = require("game.config.materials")
local Run = require("game.core.run")

local COINS = 5

local function flat(list)
	local out = {}
	for _, b in ipairs(list) do out[#out + 1] = table.concat(b, ",") end
	return table.concat(out, ";")
end

-- Coins sit on the path the truck takes over the reference bridge: they show the way through
-- jumps and portals. Evenly spaced by travelled distance between the first and the last gap.
local function coins_for(level, geo, list)
	local bp = Blueprint.new(level, geo)
	for _, b in ipairs(list) do bp:add_beam(b[1], b[2], b[3], b[4], b[5], { no_undo = true, force = true }) end
	local run = Run.new(level, geo, bp, "truck")
	local pts, dist, px, py = {}, 0, nil, nil
	local lo, hi = level.start + 5, level.finish - 4
	while run.status == Run.RUNNING and run.time < 50 do
		run:step()
		local x, y = run.vehicle:center()
		if px then
			local d = math.sqrt((x - px) ^ 2 + (y - py) ^ 2)
			if d < 2 then dist = dist + d end -- a teleport is not a distance
		end
		px, py = x, y
		if x >= lo and x <= hi and run.portal_cd <= 0 then pts[#pts + 1] = { d = dist, x = x, y = y } end
	end
	local out = {}
	if #pts < 2 then return out end
	local d0, d1 = pts[1].d, pts[#pts].d
	local function free(x, y)
		for _, p in ipairs(level.portals or {}) do
			for k = 1, 2 do
				if (p[k].x - x) ^ 2 + (p[k].y - y) ^ 2 < 2.2 ^ 2 then return false end
			end
		end
		for _, c in ipairs(out) do
			if (c[1] - x) ^ 2 + (c[2] - y) ^ 2 < 1.6 ^ 2 then return false end
		end
		return true
	end
	for i = 1, COINS do
		local want = d0 + (d1 - d0) * (i - 0.5) / COINS
		local best, bd
		for _, p in ipairs(pts) do
			local dd = math.abs(p.d - want)
			if (not bd or dd < bd) and free(p.x, p.y) then best, bd = p, dd end
		end
		if best then out[#out + 1] = { math.floor(best.x * 10 + 0.5) / 10, math.floor(best.y * 10 + 0.5) / 10 } end
	end
	return out
end

local i0, n = SHARD:match("^(%d+)/(%d+)$")
i0, n = tonumber(i0) or 1, tonumber(n) or 1
for i, job in ipairs(assert(loadfile(arg[3]))()) do
	if (i - 1) % n == i0 - 1 then
		local level = job.lvl
		level.number = tonumber(level.id:match("%-(%d+)"))
		-- limits of the build rules first: a solution the player cannot draw is an error
		local rep = level_check.check(level, { vehicles = { "truck" }, quiet = true })
		local msg = rep.errors[1] or level_check.grid_errors(level)[1]
			or (rep.results.truck ~= "won" and "truck " .. tostring(rep.detail.truck.reason))
			or (rep.empty == "won" and "empty run wins")
		if not msg and rep.detail.truck.broken > 0 then msg = "the reference bridge breaks" end
		if msg then
			print(table.concat({ "LVL", i, 0, msg, rep.cost, string.format("%.2f", rep.detail.truck.stress), 0, 0, 0, "", "" }, "|"))
		else
			local limit = math.max(job.limit, rep.detail.truck.stress + 0.005)
			local tidy = job.keep and { list = level.solution } or lean.tidy(level, limit)
			local geo = terrain.build(level)
			local _, stress, run, cost = lean.wins(level, geo, tidy.list)
			level.solution = tidy.list
			local least = lean.find(level)
			local others = {}
			for _, veh in ipairs({ "car", "moto" }) do
				local bp = Blueprint.new(level, geo)
				for _, b in ipairs(tidy.list) do bp:add_beam(b[1], b[2], b[3], b[4], b[5], { no_undo = true, force = true }) end
				local r = level_check.simulate(level, geo, bp, veh)
				if r.status ~= Run.WON then others[#others + 1] = veh .. " " .. tostring(r.reason) end
			end
			print(table.concat({ "LVL", i, 1, #others > 0 and table.concat(others, ", ") or "ok", cost,
				string.format("%.2f", stress), string.format("%.1f", run.time), least.cost, least.beams,
				flat(tidy.list), flat(coins_for(level, geo, tidy.list)) }, "|"))
		end
	end
end
