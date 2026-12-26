-- TODAY: reasons to come back. The gift card (one step per visit day), the level of the day and
-- three short missions on one screen. Logic: game/core/daily.lua, game/core/missions.lua.
local ui = require("gui.ui")
local i18n = require("game.core.i18n")
local progress = require("game.core.progress")
local daily = require("game.core.daily")
local missions = require("game.core.missions")
local economy = require("game.config.economy")
local levels = require("game.levels.levels")
local skins = require("game.config.skins")
local layout = require("gui.layout")
local audio = require("platform.audio")
local haptics = require("platform.haptics")
local ads = require("platform.ads")
local poki = require("platform.poki")

local M = {}

-- Things waiting to be taken: drives the badge on the menu button.
function M.badge()
	return (daily.gift_ready() and 1 or 0) + missions.ready_count()
end

local function paid(app, text)
	audio.play("purchase", 0.8)
	haptics.purchase()
	app.toast_next = { text = text, color = ui.GREEN }
	app.rebuild()
end

local function money(n)
	return i18n.f("salary_gain", i18n.money(n))
end

-- ------------------------------------------------------------------ gift card
local function take_gift(app)
	local g = daily.claim_gift()
	if not g then return end
	poki.measure("gift", "step" .. g.step, "claim")
	local text = money(g.cash)
	if g.skin then
		local kind, id = g.skin:match("^(%w+):(%w+)$")
		text = i18n.f("skin_bought", i18n.pick(skins.get(kind, id).name)) .. "  " .. text
	end
	app.gift_cash = g.cash -- today's gift can be doubled once, right here
	paid(app, text)
end

local function gift_panel(app, root, x, y, w, h)
	local panel = ui.panel(root, x, y, w, h, ui.PANEL, 24)
	ui.blocker(panel)
	local top = h / 2
	ui.icon(panel, "gift", -w / 2 + 38, top - 32, 38, ui.YELLOW)
	ui.label(panel, i18n.t("gift_title"), -w / 2 + 68, top - 32, 28, ui.WHITE, w * 0.45, 1, gui.PIVOT_W)
	if not daily.gift_open() then
		ui.icon(panel, "lock", 0, 0, 44, ui.DIM)
		ui.label(panel, i18n.f("opens_after", economy.GIFT_AFTER), 0, -48, 24, ui.DIM, w - 60)
		return
	end
	local step, taken = daily.gift_step()
	local n = #economy.GIFTS
	local gap = 8
	local cw = (w - 28 - (n - 1) * gap) / n
	local ch = h - 76
	for i = 1, n do
		local cx = -w / 2 + 14 + cw / 2 + (i - 1) * (cw + gap)
		local done = i < step or (i == step and taken)
		local now = i == step and not taken
		local cell = ui.panel(panel, cx, -28, cw, ch, now and ui.hex("#3C7A56") or (done and ui.hex("#2B3348") or ui.CARD), 16)
		ui.label(cell, i18n.f("gift_day", i), 0, ch / 2 - 20, 18, now and ui.WHITE or ui.DIM, cw - 8)
		local size = math.min(cw * 0.5, ch * 0.4)
		if done then
			ui.icon(cell, "check", 0, 2, size, ui.GREEN)
		else
			ui.icon(cell, i == n and "gift" or "coin", 0, 4, size, i == n and ui.PURPLE or ui.STAR)
		end
		ui.label(cell, now and i18n.t("gift_claim") or "$" .. economy.GIFTS[i], 0, -ch / 2 + 22, 22, done and ui.DIM or ui.WHITE, cw - 8)
		if now then
			ui.button(cell, function() take_gift(app) end, { silent = true })
			ui.pulse(cell, 1.05, 0.5)
		end
	end
	if taken and app.gift_cash then
		-- optional video: only offered right after the gift was taken
		if not app.gift_offer_seen then
			app.gift_offer_seen = true
			ads.offer_visible("gift")
		end
		ui.btn(panel, w / 2 - 146, top - 32, 264, 50, i18n.t("double_it"), function()
			local cash = app.gift_cash
			ads.rewarded("gift", function(ok)
				if ok and app.gift_cash then
					app.gift_cash = nil
					progress.add_money(cash)
					paid(app, i18n.f("doubled", i18n.money(cash)))
				elseif not ok then
					app.toast(i18n.t("reward_failed"), ui.RED)
				end
			end)
		end, { icon = "video", icon_size = 30, color = ui.PURPLE, size = 22 })
	elseif taken then
		ui.label(panel, i18n.t("gift_tomorrow"), w / 2 - 18, top - 32, 20, ui.DIM, w * 0.48, 2, gui.PIVOT_E)
	end
end

-- ------------------------------------------------------------------ level of the day
local function challenge_panel(app, root, x, y, w, h)
	local panel = ui.panel(root, x, y, w, h, ui.PANEL, 24)
	ui.blocker(panel)
	local top = h / 2
	ui.icon(panel, "target", -w / 2 + 38, top - 34, 40, ui.ORANGE)
	ui.label(panel, i18n.t("challenge_title"), -w / 2 + 68, top - 34, 28, ui.WHITE, w - 90, 1, gui.PIVOT_W)
	local c = daily.challenge()
	if not c then
		ui.icon(panel, "lock", 0, 0, 44, ui.DIM)
		ui.label(panel, i18n.f("opens_after", economy.CHALLENGE_AFTER), 0, -46, 24, ui.DIM, w - 40)
		return
	end
	local lvl = levels.get(c.index)
	local name = c.id .. " " .. i18n.pick(lvl.name)
	local bh = 74
	local mid = (top - 62 + (-h / 2 + bh + 22)) / 2
	if h >= 320 then
		ui.vehicle(panel, "truck", 0, mid + 44, 190)
		mid = mid - 62
	end
	ui.label(panel, i18n.f("challenge_desc", name, i18n.money(c.budget)), 0, mid, 24, ui.WHITE, w - 44, 3)
	local by = -h / 2 + bh / 2 + 14
	if c.done then
		ui.icon(panel, "check", -w / 2 + 40, by, 36, ui.GREEN)
		ui.label(panel, i18n.t("challenge_done"), -w / 2 + 68, by, 22, ui.GREEN, w - 90, 2, gui.PIVOT_W)
	else
		ui.btn(panel, 0, by, w - 32, bh, money(c.reward), function()
			poki.measure("challenge", c.id, "start")
			app.start_challenge(c.index)
		end, { icon = "play", icon_size = 40, color = ui.GREEN, size = 32 })
	end
end

-- ------------------------------------------------------------------ missions
local function missions_panel(app, root, x, y, w, h)
	local panel = ui.panel(root, x, y, w, h, ui.PANEL, 24)
	ui.blocker(panel)
	local top = h / 2
	ui.icon(panel, "flag", -w / 2 + 38, top - 34, 36, ui.BLUE)
	ui.label(panel, i18n.t("missions_title"), -w / 2 + 68, top - 34, 28, ui.WHITE, w - 90, 1, gui.PIVOT_W)
	local list = missions.list()
	local gap = 10
	local rh = (h - 78 - (#list - 1) * gap) / #list
	for i, m in ipairs(list) do
		local ry = top - 62 - rh / 2 - (i - 1) * (rh + gap)
		local rw = w - 28
		local row = ui.panel(panel, 0, ry, rw, rh, m.ready and ui.hex("#2C4B39") or ui.CARD, 16)
		local bw = math.min(150, rw * 0.28)
		ui.icon(row, m.icon, -rw / 2 + 36, 0, 42, ui.WHITE)
		local tx, tw = -rw / 2 + 68, rw - 68 - bw - 26
		ui.label(row, i18n.f("mis_" .. m.id, m.goal), tx, rh * 0.18, 23, ui.WHITE, tw, 1, gui.PIVOT_W)
		local bar = ui.bar(row, tx + tw / 2 - 30, -rh * 0.22, tw - 60, 12, m.ready and ui.GREEN or ui.BLUE)
		ui.set_bar(bar, m.have / m.goal)
		ui.label(row, m.have .. "/" .. m.goal, tx + tw, -rh * 0.22, 19, ui.DIM, 58, 1, gui.PIVOT_E)
		if m.ready then
			ui.pulse(ui.btn(row, rw / 2 - bw / 2 - 10, 0, bw, math.min(64, rh - 14), money(m.cash), function()
				local cash = missions.claim(i)
				if cash > 0 then
					poki.measure("mission", m.id, "claim")
					paid(app, money(cash))
				end
			end, { color = ui.GREEN, size = 26, silent = true }), 1.04, 0.5)
		else
			ui.icon(row, "coin", rw / 2 - bw + 8, 0, 26, ui.STAR)
			ui.text(row, "$" .. m.cash, rw / 2 - bw + 30, 1, 24, ui.WHITE, gui.PIVOT_W)
		end
	end
end

function M.build(app, root)
	local vw, vh = app.vw, app.vh
	if progress.ftue("today_opened") then poki.measure("ftue", "today_opened", "1") end
	local ml, mr, mt, mb = layout.margins(vw, vh, 16)
	local top_w = math.min(1240, vw - ml - mr)
	local top_h = 84
	local top = ui.panel(root, vw / 2, vh - mt - top_h / 2, top_w, top_h, ui.PANEL, 22)
	ui.blocker(top)
	ui.btn(top, -top_w / 2 + 66, 0, 112, app.touch and 72 or 64, "", function() app.show("menu") end, { icon = "back", icon_size = 38 })
	ui.label(top, i18n.t("today"), 0, 2, 38, ui.WHITE, top_w - 500)
	local wallet = ui.panel(top, top_w / 2 - 130, 0, 230, 60, ui.hex("#151926", 0.8), 26)
	ui.icon(wallet, "coin", -84, 2, 38, ui.STAR)
	ui.text(wallet, "$" .. i18n.money(progress.wallet()), 20, 2, 28, ui.WHITE)

	local gap = 14
	local a_top, a_bottom = vh - mt - top_h - gap, mb + gap
	local free = a_top - a_bottom
	if app.portrait then
		local gh, ch = 210, 250
		local mh = math.min(420, free - gh - ch - 2 * gap)
		local y = a_top - math.max(0, (free - gh - ch - mh - 2 * gap) / 3)
		gift_panel(app, root, vw / 2, y - gh / 2, top_w, gh)
		y = y - gh - gap
		challenge_panel(app, root, vw / 2, y - ch / 2, top_w, ch)
		y = y - ch - gap
		missions_panel(app, root, vw / 2, y - mh / 2, top_w, mh)
	else
		local gh = math.min(210, free * 0.4)
		local bh = math.min(380, free - gh - gap)
		local y = a_top - math.max(0, (free - gh - bh - gap) / 3)
		gift_panel(app, root, vw / 2, y - gh / 2, top_w, gh)
		local cw = (top_w - gap) * 0.4
		local by = y - gh - gap - bh / 2
		challenge_panel(app, root, vw / 2 - top_w / 2 + cw / 2, by, cw, bh)
		missions_panel(app, root, vw / 2 + top_w / 2 - (top_w - gap - cw) / 2, by, top_w - gap - cw, bh)
	end
end

function M.on_key(app, action_id, action)
	if action.pressed and app.key_names[action_id] == "back" then
		app.show("menu")
		return true
	end
	return false
end

return M
