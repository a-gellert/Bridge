-- Result popup over the drive view.
-- Win: stars, thrift medal, coins and money, the next thing to save for, seamless auto-advance if
-- 3 stars, biome switch prompt at the end of every block of levels (levels.BLOCK).
-- Fail: the session holds a short collapse beat; the cheap retry path returns to build instantly.
-- Every 3rd defeat in a row opens the help card with the offers of session.make_result.
local ui = require("gui.ui")
local i18n = require("game.core.i18n")
local session = require("game.core.session")
local levels = require("game.levels.levels")
local progress = require("game.core.progress")
local economy = require("game.config.economy")
local audio = require("platform.audio")
local ads = require("platform.ads")
local poki = require("platform.poki")
local layout = require("gui.layout")

local M = {}

local V3 = vmath.vector3

local function budget_color(r)
	if r <= 0.7 then return ui.GREEN elseif r <= 0.92 then return ui.YELLOW end
	return ui.ORANGE
end

-- Cards are laid out at their design height `want` and scaled down as a whole when the screen
-- (minus safe areas and a strip for achievement toasts above the card) is shorter, so rows can
-- never collide. Records the card top for app.toast.
local function card_panel(app, root, pw, want)
	local _, _, mt, mb = layout.margins(app.vw, app.vh, 16)
	-- the strip holds a 54-unit toast plus 6 + 14 units of air
	local k = math.min(1, (app.vh - 2 * (math.max(mt, mb) + 74)) / want)
	app.result_top = app.vh / 2 + want * k / 2
	local panel = ui.panel(root, app.vw / 2, app.vh / 2, pw, want, ui.hex("#262D40", 0.985), 28)
	gui.set_scale(panel, V3(k, k, 1))
	ui.blocker(panel)
	ui.pop(panel)
	return panel, want
end

-- ------------------------------------------------------------------ help card
local function build_fail(app, root, res)
	audio.play("fail", 0.7)
	local rows = {}
	local function offer(id, label, icon, color, apply)
		ads.offer_visible(id)
		rows[#rows + 1] = { label = label, icon = icon, color = color, video = true, fn = function()
			ads.rewarded(id, function(ok)
				if ok then apply() else app.toast(i18n.t("reward_failed"), ui.RED) end
			end)
		end }
	end
	if res.offers.budget then
		offer("budget", i18n.t("assist_budget"), "coin", ui.PURPLE, function()
			if session.apply_budget_bonus() then app.toast_next = { text = i18n.t("budget_bonus"), color = ui.GREEN } end
			session.stop_drive()
		end)
	end
	if res.offers.plan then
		offer("plan", i18n.t("help_plan"), "hint", ui.PURPLE, function()
			session.show_plan()
			app.toast_next = { text = i18n.t("plan_on"), color = ui.GREEN }
			session.stop_drive()
		end)
	end
	if res.offers.skip then
		offer("skip", i18n.t("skip_level"), "skip", ui.PANEL_LT, function()
			session.skip_level()
			app.toast_next = { text = i18n.t("level_skipped"), color = ui.YELLOW }
			-- the video has just played: straight on, without another break
			app.start_level(progress.next_level())
		end)
	end
	rows[#rows + 1] = { label = i18n.t("retry"), icon = "retry", color = ui.GREEN, fn = function() session.stop_drive() end }

	local bh, gap = 78, 12
	local pw = math.min(app.portrait and 660 or 640, app.vw - 40)
	local panel, ph = card_panel(app, root, pw, 176 + #rows * (bh + gap))
	local top = ph / 2
	ui.text(panel, i18n.t("fail_title"), 0, top - 52, 56, ui.RED)
	ui.label(panel, i18n.t("reason_" .. tostring(res.reason)), 0, top - 112, 30, ui.WHITE, pw - 60)
	for i, r in ipairs(rows) do
		local node = ui.btn(panel, 0, top - 158 - bh / 2 - (i - 1) * (bh + gap), pw - 60, bh, r.label, r.fn,
			{ icon = r.icon, icon_size = 38, color = r.color, size = 28 })
		if r.video then ui.icon(node, "video", (pw - 60) / 2 - 36, 4, 34, ui.WHITE) end
	end
end

-- ------------------------------------------------------------------ parts of the win cards
-- Stars that are new in this run land one after another. `res.shown` = the card was already on
-- screen (resize, doubled reward): everything appears in its final state, silently.
local function star_row(app, panel, y, size, gap, res)
	local before = res.shown and res.stars or (res.prev_stars or 0)
	local stars = ui.stars(panel, 0, y, size, before, gap)
	for i = before + 1, res.stars do
		local n = stars[i]
		local gen = app.gen
		timer.delay(0.25 + (i - before) * 0.2, false, function()
			if app.gen ~= gen then return end
			ui.set_star(n, true)
			ui.pop(n)
			audio.play("star", 0.7, 0.9 + i * 0.1)
		end)
	end
end

-- "Double it" is a treat, not a toll: only on a good win, never on two cards in a row.
local function wants_double(app, res)
	if res.offer_double == nil then
		app.double_wait = (app.double_wait or 0) - 1
		res.offer_double = (res.salary or 0) >= economy.DOUBLE_MIN and app.double_wait < 0
			and levels.path_pos[res.level_index] > 3
		if res.offer_double then
			app.double_wait = economy.DOUBLE_GAP
			ads.offer_visible("double")
		end
	end
	return res.offer_double and not res.doubled
end

-- Money of this win: the total, what it is made of, and the optional video that doubles it.
local function reward_row(app, panel, y, w, res)
	local h = 84
	local row = ui.panel(panel, 0, y, w, h, ui.hex("#1B2134", 0.95), 18)
	local double = wants_double(app, res)
	local bw = double and math.min(270, w * 0.42) or 0
	ui.icon(row, "coin", -w / 2 + 36, 0, 46, ui.STAR)
	local sum = ui.text(row, "$" .. i18n.money(res.salary * (res.doubled and 2 or 1)), -w / 2 + 68, 2, 38, ui.GREEN, gui.PIVOT_W)
	if not res.shown then ui.pop(sum, 0.4) end
	-- sources: medal, coins, stunts, level of the day
	local x = -w / 2 + 210
	for _, c in ipairs({
		{ "medal", res.medal_cash, ui.YELLOW }, { "coin", res.coin_cash, ui.STAR },
		{ "flip", res.stunt_cash, ui.ORANGE }, { "target", res.challenge_cash, ui.ORANGE },
	}) do
		if (c[2] or 0) > 0 and x + 78 < w / 2 - bw then
			ui.icon(row, c[1], x, 0, 26, c[3])
			ui.text(row, "+" .. c[2], x + 17, 1, 22, ui.WHITE, gui.PIVOT_W)
			x = x + 86
		end
	end
	if double then
		local btn = ui.btn(row, w / 2 - bw / 2 - 10, 0, bw, 66, i18n.t("double_it"), function()
			res.busy = true -- the auto-advance must not run under the video
			ads.rewarded("double", function(ok)
				if ok then
					progress.add_money(res.salary)
					res.doubled = true
					audio.play("purchase", 0.8)
					app.toast_next = { text = i18n.f("doubled", i18n.money(res.salary)), color = ui.GREEN }
				else
					app.toast_next = { text = i18n.t("reward_failed"), color = ui.RED }
					res.offer_double = false
				end
				res.busy = false
				app.rebuild()
			end)
		end, { icon = "video", icon_size = 32, color = ui.PURPLE, size = 24 })
		ui.pulse(btn, 1.03, 0.7)
	end
end

-- What the money is for: the cheapest item the player does not own, and how close it is.
local function goal_row(app, panel, y, w)
	local item = progress.next_purchase()
	if not item then return end
	local have = progress.wallet()
	local can = have >= item.price
	local row = ui.btn(panel, 0, y, w, 58, "", function()
		app.garage_kind = item.kind
		app.garage_page = nil
		poki.measure("goal", item.key, "open")
		app.show("garage")
	end, { color = can and ui.PURPLE or ui.PANEL_LT })
	ui.icon(row, "garage", -w / 2 + 32, 3, 32, ui.WHITE)
	ui.label(row, i18n.f(can and "can_buy" or "next_buy", i18n.pick(item.name)), -w / 2 + 58, can and 4 or 14, 21, ui.WHITE, w - 250, 1, gui.PIVOT_W)
	if can then
		ui.pulse(row, 1.02, 0.6)
	else
		ui.set_bar(ui.bar(row, -w / 2 + 58 + (w - 250) / 2, -10, w - 250, 12, ui.PURPLE), have / item.price)
	end
	ui.text(row, "$" .. i18n.money(have) .. " / $" .. i18n.money(item.price), w / 2 - 16, 4, 21, can and ui.WHITE or ui.DIM, gui.PIVOT_E)
end

-- ------------------------------------------------------------------ block end: the next biome
local function build_biome(app, root, res, target_lvl)
	local ch_index = res.chapter_index
	local target_ch = target_lvl.chapter
	local target_name = i18n.pick(target_ch.name)
	local pw = math.min(app.portrait and 660 or 700, app.vw - 40)
	local panel, ph = card_panel(app, root, pw, 570)
	local top = ph / 2

	ui.text(panel, i18n.t("biome_offer_title"), 0, top - 48, 46, ui.YELLOW)
	star_row(app, panel, top - 118, 76, 92, res)
	reward_row(app, panel, top - 210, pw - 60, res)
	ui.label(panel, i18n.f("biome_offer_desc", target_name), 0, top - 292, 26, ui.WHITE, pw - 60, 2)

	-- Button 1: Go to new setting
	local target_index = res.biome_target
	local btn1 = ui.btn(panel, 0, top - 376, pw - 60, 84, i18n.f("biome_offer_go", target_name), function()
		app.go_level(target_index)
	end, { icon = "next", icon_size = 40, color = ui.GREEN, size = 28 })
	ui.pulse(btn1, 1.04, 0.6)

	-- Button 2: continue in the current setting (only inside this chapter)
	local nxt = levels.get((res.level_index or 0) + 1)
	local show_stay = res.has_next and res.next_unlocked and nxt and nxt.chapter_index == ch_index
	-- Early wow moment: the Quantum Lab is always open, so a curious player can taste
	-- portals before the path gets there. Only while the Lab is untouched and is not
	-- already the main target.
	local lab = levels.chapters[3]
	local show_portal = lab and ch_index ~= 3 and target_ch.index ~= 3
		and progress.stars(levels.list[lab.first].id) == 0
	local half = (pw - 70) / 2
	local both = show_stay and show_portal
	if show_stay then
		local label = i18n.f("biome_offer_stay", string.format("%d-%d", ch_index, res.level_number + 1))
		ui.btn(panel, both and -half / 2 - 5 or 0, top - 474, both and half or pw - 60, 76, label, function()
			app.next_level()
		end, { color = ui.PANEL_LT, size = 24 })
	end
	if show_portal then
		ui.pulse(ui.btn(panel, both and half / 2 + 5 or 0, top - 474, both and half or pw - 60, 76, i18n.t("biome_offer_portal"), function()
			app.go_level(lab.first)
		end, { icon = "portal", icon_size = 32, color = ui.PURPLE, size = 22 }), 1.03, 0.6)
	end

	-- Wrench / fix button in corner
	ui.btn(panel, -pw / 2 + 50, top - 46, 68, 60, "", function()
		session.stop_drive()
	end, { icon = "wrench", icon_size = 36, color = ui.ORANGE })
end

-- ------------------------------------------------------------------ standard win card
local function build_win(app, root, res)
	local pw = math.min(app.portrait and 660 or 700, app.vw - 40)
	local panel, ph = card_panel(app, root, pw, 620)
	local top = ph / 2
	local w = pw - 60

	ui.label(panel, i18n.t("win_title"), 0, top - 48, 50, ui.YELLOW, w)
	-- coins | stars | thrift medal
	star_row(app, panel, top - 124, 84, 98, res)
	local side = w / 2 - 44
	if res.coins_total > 0 then
		local full = res.coins_have == res.coins_total
		ui.icon(panel, "coin", -side, top - 112, 50, res.coins_have > 0 and ui.STAR or ui.STAR_OFF)
		ui.text(panel, res.coins_have .. "/" .. res.coins_total, -side, top - 152, 24, full and ui.GREEN or ui.WHITE)
	end
	if res.par and not res.challenge then
		local m = ui.icon(panel, "medal", side, top - 112, 58, res.medal and ui.YELLOW or ui.STAR_OFF)
		ui.text(panel, "$" .. i18n.money(res.par), side, top - 152, 24, res.medal and ui.GREEN or ui.DIM)
		if res.new_medal and not res.shown then
			ui.pop(m, 0.9)
			audio.play("achievement", 0.6)
		end
	end

	-- budget block: spent of budget, with the medal price as a mark on the bar
	local color = budget_color(res.ratio)
	ui.text(panel, i18n.f("spent_of", i18n.money(res.cost), i18n.money(res.budget)), -w / 2, top - 194, 24, ui.WHITE, gui.PIVOT_W)
	if res.new_medal or (res.new_record and not res.first_clear) then
		local line = ui.label(panel, i18n.t(res.new_medal and "medal_new" or "new_record"), w / 2 - 130, top - 194, 24,
			res.new_medal and ui.YELLOW or ui.GREEN, 260)
		ui.pulse(line, 1.05, 0.5)
	else
		ui.text(panel, i18n.f("budget_pct", math.floor(res.ratio * 100 + 0.5)), w / 2, top - 194, 24, color, gui.PIVOT_E)
	end
	local bar = ui.bar(panel, 0, top - 226, w, 22, color)
	ui.set_bar(bar, 0)
	gui.set_size(bar.fill, V3(bar.h, bar.h, 0))
	gui.set_enabled(bar.fill, true)
	gui.animate(bar.fill, "size.x", math.max(bar.h, bar.w * math.min(1, res.ratio)), gui.EASING_OUTCUBIC, 0.8, 0.2)
	if res.par and res.par < res.budget then
		ui.box(bar.holder, "white", -w / 2 + w * res.par / res.budget, 0, 4, 30, ui.YELLOW)
	end

	reward_row(app, panel, top - 292, w, res)
	goal_row(app, panel, top - 376, w)

	-- one line of advice: what is still missing on this level
	local can_next = res.challenge or (res.has_next and res.next_unlocked)
	local auto = not res.challenge and can_next and (res.stars == 3 or res.vehicle_stars == 3)
	local tip, tip_color = i18n.t("all_stars"), ui.GREEN
	if auto then
		tip = i18n.t("auto_next")
	elseif res.challenge then
		tip = i18n.t("challenge_done")
	elseif res.stars < 3 then
		tip, tip_color = i18n.t("try_heavier"), ui.YELLOW
	elseif not res.medal and res.par then
		tip, tip_color = i18n.f("medal_goal", i18n.money(res.par)), ui.YELLOW
	end
	ui.label(panel, tip, 0, top - 434, 23, tip_color, w)

	if auto then
		-- Seamless automatic transition on 3 stars. Long enough to watch the stars and the money
		-- land, longer when there is something to decide or to enjoy; a draining bar above the
		-- buttons shows when it happens (any button cancels it).
		local wait = (res.offer_double or res.new_medal) and 6 or 3.6
		local cd = ui.bar(panel, 0, top - 466, w, 12, ui.GREEN)
		gui.set_size(cd.fill, V3(cd.w, cd.h, 0))
		gui.animate(cd.fill, "size.x", cd.h, gui.EASING_LINEAR, wait)
		local gen = app.gen
		timer.delay(wait, false, function()
			if app.gen ~= gen or res.busy then return end
			if session.state == "result" then app.next_level() end
		end)
	end

	-- buttons
	local by = -ph / 2 + 58
	local w3 = (w - 20) / 3
	ui.btn(panel, -w3 - 10, by, w3, 84, i18n.t("fix"), function() session.stop_drive() end,
		{ icon = "wrench", icon_size = 38, color = ui.ORANGE, size = 26 })
	local page = res.challenge and "today" or "levels"
	ui.btn(panel, 0, by, w3, 84, i18n.t(page), function() app.show(page) end,
		{ icon = res.challenge and "gift" or "menu", icon_size = 36, size = 26 })
	local nb = ui.btn(panel, w3 + 10, by, w3, 84, i18n.t("next"), function() app.next_level() end,
		{ icon = "next", icon_size = 38, color = ui.GREEN, size = 28, disabled = not can_next })
	if can_next then ui.pulse(nb, 1.05, 0.6) end
end

function M.build(app, root, res)
	if not res.won then
		if res.can_assist then
			build_fail(app, root, res)
		else
			-- Fast edit after collapse: instantly return to build mode
			session.stop_drive()
		end
		return
	end
	if not res.shown then audio.play("win", 0.8) end
	-- Last level of a block passed: offer the next biome on the player path
	-- (the first unsolved level of another chapter, see progress.next_biome_level).
	local target = res.is_biome_milestone and res.biome_target and levels.get(res.biome_target)
	if target then build_biome(app, root, res, target) else build_win(app, root, res) end
	res.shown = true
end

function M.on_key(app, action_id, action, res)
	if not action.pressed then return false end
	local name = app.key_names[action_id]
	if name == "go" then
		if res.won and res.is_biome_milestone and res.biome_target then
			app.go_level(res.biome_target)
		elseif res.won and (res.challenge or (res.has_next and res.next_unlocked)) then
			app.next_level()
		else
			session.stop_drive()
		end
		return true
	elseif name == "reset" or name == "back" then
		session.stop_drive()
		return true
	end
	return false
end

return M
