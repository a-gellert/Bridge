-- Reasons to come back tomorrow, without punishing a missed day:
--   gift       one step of a 7-step card per visit day; skipping days never resets it
--   challenge  one already solved level a day with its medal price as the whole budget
-- Pure Lua; the money numbers live in game/config/economy.lua.
local progress = require("game.core.progress")
local levels = require("game.levels.levels")
local economy = require("game.config.economy")
local clock = require("game.core.clock")

local M = {}

M.DESIGN_KEY = "daily" -- key of the challenge bridge among the saved designs

-- ------------------------------------------------------------------ gift calendar
function M.gift_open()
	return #progress.solved() >= economy.GIFT_AFTER
end

function M.gift_ready()
	return M.gift_open() and progress.get("gift").day ~= clock.day()
end

-- Step of the card (1..7) that comes next, or that was taken today.
function M.gift_step()
	local g = progress.get("gift")
	local n = #economy.GIFTS
	if g.day == clock.day() then return (g.step - 1) % n + 1, true end
	return g.step % n + 1, false
end

-- Takes today's gift. Returns { cash, step, skin } or nil when it was already taken.
function M.claim_gift()
	if not M.gift_ready() then return nil end
	local step = M.gift_step()
	local g = progress.get("gift")
	g.step, g.day = g.step + 1, clock.day()
	local cash = economy.GIFTS[step]
	progress.add_money(cash)
	local skin
	if step == #economy.GIFTS and progress.grant_skin(economy.GIFT_SKIN) then skin = economy.GIFT_SKIN end
	return { cash = cash, step = step, skin = skin }
end

-- ------------------------------------------------------------------ level of the day
-- Picked once per day among the last solved levels, so it is neither trivial nor unknown.
function M.challenge()
	local solved = progress.solved()
	if #solved < economy.CHALLENGE_AFTER then return nil end
	local c = progress.get("challenge")
	local today = clock.day()
	if c.day ~= today or not levels.by_id[c.id or ""] then
		local first = math.max(2, #solved - 23) -- never 1-1
		local pick = solved[first + (today * 7919) % (#solved - first + 1)]
		c.day, c.done, c.id = today, false, levels.get(pick).id
		progress.save_design(M.DESIGN_KEY, nil)
		progress.set_hinted(M.DESIGN_KEY, false)
	end
	local lvl = levels.by_id[c.id]
	return { index = lvl.index, id = c.id, budget = lvl.par or lvl.budget, reward = economy.CHALLENGE, done = c.done }
end

-- Called on a win in challenge mode; pays once a day.
function M.complete_challenge()
	local c = progress.get("challenge")
	if c.done then return 0 end
	c.done = true
	progress.add_money(economy.CHALLENGE)
	progress.bump("challenges")
	return economy.CHALLENGE
end

-- ------------------------------------------------------------------ garage money for a video
function M.fund_left()
	local f = progress.get("fund")
	if f.day ~= clock.day() then return economy.FUND_PER_DAY end
	return math.max(0, economy.FUND_PER_DAY - f.n)
end

function M.take_fund()
	if M.fund_left() == 0 then return 0 end
	local f = progress.get("fund")
	if f.day ~= clock.day() then f.day, f.n = clock.day(), 0 end
	f.n = f.n + 1
	progress.add_money(economy.FUND)
	return economy.FUND
end

return M
