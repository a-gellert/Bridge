-- What the build camera shows: the build zone, or the whole way from start to finish.
-- On jump levels the landing lies outside the build zone, so the level opens with a short look at
-- the whole way: without it the player sees a flat floor and two anchors and no reason to build.
local camera = require("world.camera")

local M = {}

local HOLD = 1.4 -- seconds the whole way stays on screen
local GLIDE = 0.7 -- then the camera moves to the build zone

local intro -- { level =, t = } while the opening look lasts
local seen = {} -- level id -> already shown in this session
local whole = false -- the last framing was the whole way

local function zone(level)
	return level.area or { level.start, -4, level.finish, 6 }
end

-- A gap whose edge is not in the build zone: the vehicle has to fly there.
function M.is_jump(level)
	local a, g = zone(level), level.ground
	for i = 1, #g - 1 do
		local from, to = g[i][2], g[i + 1][1]
		if to > from + 0.5 and (to > a[3] + 0.5 or from < a[1] - 0.5) then return true end
	end
	return false
end

function M.show_zone(level, immediate, duration)
	intro, whole = nil, false
	local a = zone(level)
	local x0, x1 = a[1] - 1.5, a[3] + 1.5
	-- show a bit of both banks so the goal is readable
	local min_w = 14
	if x1 - x0 < min_w then
		local c = (x0 + x1) * 0.5
		x0, x1 = c - min_w * 0.5, c + min_w * 0.5
	end
	camera.fit(x0, a[2] - 1, x1, a[4] + 1.5, immediate, duration)
end

function M.show_whole(level, immediate, duration)
	intro, whole = nil, true
	local a = zone(level)
	camera.fit(math.min(level.start, a[1]) - 4, a[2] - 1, math.max(level.finish, a[3]) + 2, a[4] + 3,
		immediate, duration)
end

-- First frame of a freshly loaded level.
function M.open(level)
	if M.is_jump(level) and not seen[level.id] then
		seen[level.id] = true
		M.show_whole(level, true)
		intro = { level = level, t = HOLD }
	else
		M.show_zone(level, true)
	end
end

-- The "fit" button: build zone <-> whole way. After panning or zooming it returns to the zone.
function M.toggle(level)
	if whole or not camera.fit_rect then
		M.show_zone(level, false, 0.25)
	else
		M.show_whole(level, false, 0.25)
	end
end

-- The player touched the screen: no waiting for the rest of the opening look.
function M.skip()
	if intro then M.show_zone(intro.level, false, 0.2) end
end

function M.update(dt)
	if not intro then return end
	if not camera.fit_rect then -- panned or zoomed: the player has taken over the camera
		intro = nil
		return
	end
	intro.t = intro.t - dt
	if intro.t <= 0 then M.show_zone(intro.level, false, GLIDE) end
end

function M.in_intro()
	return intro ~= nil
end

return M
