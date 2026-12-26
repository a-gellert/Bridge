-- Shape of the difficulty and interest curve along the player path (levels.path). No physics here:
-- test_levels.lua proves that every level works, this file proves that they come in a good order.
-- A block of 8 levels is a saw tooth: warm-up, two steps up, a peak (4), a breather (5), two steps,
-- the exam (8). Effort = pieces of the reference bridge, tension = its share of the budget.
local levels = require("game.levels.levels")
local materials = require("game.config.materials")

local BLOCK = levels.BLOCK
local PEAK, BREATHER, EXAM = 4, 5, 8
-- archetypes where something other than a bridge gets the vehicle across
local SPECIAL = { launch = true, vault = true, catch = true, chain2 = true, chain3 = true,
	jump = true, leap = true, bounce = true, hop = true }

local errors = {}
local function check(ok, fmt, ...)
	if not ok then errors[#errors + 1] = string.format(fmt, ...) end
end

local function cost_of(lvl)
	local sum = 0
	for _, b in ipairs(lvl.solution) do
		sum = sum + materials.beam_cost(b[1], math.sqrt((b[4] - b[2]) ^ 2 + (b[5] - b[3]) ^ 2))
	end
	return sum
end

local rounds = {}
local prev_kind
for pos = 1, #levels.path, BLOCK do
	local block = {}
	for k = 0, BLOCK - 1 do block[k + 1] = levels.get(levels.path[pos + k]) end
	local name = block[1].id .. ".." .. block[BLOCK].id
	local round = math.ceil(block[1].number / BLOCK)
	local r = rounds[round] or { pieces = 0, ratio = 0, n = 0 }
	rounds[round] = r
	local kinds, n_kinds, special, most = {}, 0, 0, 0
	for slot, lvl in ipairs(block) do
		local pieces, cost = #lvl.solution, cost_of(lvl)
		check(lvl.kind, "%s has no entry in game/levels/meta.lua", lvl.id)
		check(lvl.par and lvl.par >= cost and lvl.par < lvl.budget,
			"%s: medal price %s must lie between the reference %d and the budget %d", lvl.id, tostring(lvl.par), cost, lvl.budget)
		check(#lvl.coins >= 3, "%s has %d coins", lvl.id, #lvl.coins)
		-- the very first two levels repeat one idea on purpose
		check(lvl.kind ~= prev_kind or pos + slot - 1 <= 2, "%s repeats the archetype of the level before it (%s)", lvl.id, tostring(lvl.kind))
		prev_kind = lvl.kind
		if not kinds[lvl.kind] then kinds[lvl.kind], n_kinds = true, n_kinds + 1 end
		if SPECIAL[lvl.kind] then special = special + 1 end
		most = math.max(most, pieces)
		r.pieces, r.ratio, r.n = r.pieces + pieces, r.ratio + cost / lvl.budget, r.n + 1
	end
	check(n_kinds >= 5, "%s: only %d different archetypes", name, n_kinds)
	check(special >= 1, "%s: no jump, bounce or portal level", name)
	local breather, exam = #block[BREATHER].solution, #block[EXAM].solution
	check(breather < exam, "%s: the breather (%d pieces) is not lighter than the exam (%d)", name, breather, exam)
	check(breather <= #block[PEAK].solution, "%s: the breather is heavier than the peak", name)
	check(exam >= most * 0.7, "%s: the exam (%d pieces) is much lighter than the block's hardest level (%d)", name, exam, most)
end

local line = {}
for i, r in ipairs(rounds) do
	r.pieces, r.ratio = r.pieces / r.n, r.ratio / r.n
	line[#line + 1] = string.format("%.1f pieces %.0f%%", r.pieces, r.ratio * 100)
	local before = rounds[i - 1]
	if before then
		check(r.pieces > before.pieces, "round %d is not harder than round %d (%.1f / %.1f pieces)", i, i - 1, r.pieces, before.pieces)
		check(r.ratio > before.ratio, "round %d is not tighter than round %d (%.2f / %.2f of the budget)", i, i - 1, r.ratio, before.ratio)
	end
end

if #errors > 0 then error("\n  " .. table.concat(errors, "\n  "), 0) end
print("   rounds: " .. table.concat(line, " | "))
