-- Build-mode gestures, identical on mouse and touch:
--   drag from a joint          -> ghost beam, release to build (the drag ends unarmed)
--   tap a joint, tap a point   -> build from the selected joint (chain building, finger never hides the target)
--   tap the selected joint     -> deselect
--   drag empty space           -> pan,  pinch / mouse wheel -> zoom
--   erase tool: press / swipe over beams -> delete every beam under the pointer (press on empty space pans)
--   right mouse button (held)  -> delete beams under the cursor while it moves
-- The dragged ghost end clicks (sound + light vibration) each time it snaps to a new grid point.
-- Desktop extra: with a joint selected, the ghost follows the mouse; hovering highlights the joint
-- (or, with the eraser, the beam) that a click would use.
-- Fed by the GUI script with raw screen coordinates (action.screen_x/screen_y), only for input
-- the HUD did not consume.
local tuning = require("game.config.tuning")
local snap = require("game.bridge.snap")
local Blueprint = require("game.bridge.blueprint")
local session = require("game.core.session")
local camera = require("world.camera")
local framing = require("world.framing")
local audio = require("platform.audio")
local haptics = require("platform.haptics")

local M = {}

local TOUCH = hash("touch")
local TOUCH_MULTI = hash("touch_multi")
local WHEEL_UP = hash("wheel_up")
local WHEEL_DOWN = hash("wheel_down")
local MOUSE_RIGHT = hash("mouse_right")

-- virtual GUI px -> screen px and touch-first flag (set by the GUI script on resize / init)
M.px_scale = 1
M.touch = false

local st = { mode = "idle" }
local pinch = nil
local right_held = false
local last_snap = nil -- "x,y" of the last ghost end point (snap feedback)

local function dist(ax, ay, bx, by)
	local dx, dy = bx - ax, by - ay
	return math.sqrt(dx * dx + dy * dy)
end

local function tol_world()
	local px = M.touch and tuning.TOUCH_TOLERANCE_TOUCH_PX or tuning.TOUCH_TOLERANCE_PX
	return px * M.px_scale * camera.world_per_px()
end

-- Joint magnetic snap. Anchors get a small bias so a finger near a bank prefers the visible
-- red anchor over a free joint that happens to be a little closer.
local ANCHOR_BIAS = 0.35
local function find_node(x, y, tol)
	local best, best_score
	for _, n in pairs(session.blueprint.nodes) do
		local d = dist(x, y, n.x, n.y)
		if d <= tol then
			local score = d - (n.anchor and ANCHOR_BIAS or 0)
			if not best_score or score < best_score then best, best_score = n, score end
		end
	end
	return best
end

-- End point of a beam from joint `from` aimed at screen point (sx, sy); nil if nothing fits.
local function to_world(sx, sy)
	return camera.screen_to_world(sx, sy, tuning.BUILD_PLANE_Z)
end

-- Touch lens: while dragging a beam the target floats above the finger so the hand never
-- hides the joint it is aiming at. Taps (choosing a joint / a target) still use the raw point.
local function to_world_drag(sx, sy)
	local off = M.touch and tuning.TOUCH_OFFSET_PX * M.px_scale or 0
	return to_world(sx, sy + off)
end

-- Screen point -> beam end. While dragging on touch, the raw finger point gets the first
-- chance to grab a real joint/anchor (the player sees it under the finger); only when the
-- finger is over empty space does the "floating above the hand" offset aim at the grid.
local function target_from(from, sx, sy, drag)
	local max_len = Blueprint.max_len(session.material)
	local tol = tol_world()
	if drag then
		local rwx, rwy = to_world(sx, sy)
		local n = find_node(rwx, rwy, tol)
		if n and n.id ~= from.id then
			local d = snap.dist(from.x, from.y, n.x, n.y)
			if d <= max_len and d >= tuning.MIN_BEAM then return n.x, n.y end
		end
		local wx, wy = to_world_drag(sx, sy)
		return snap.beam_target(from.x, from.y, wx, wy, max_len, find_node, tol)
	end
	local wx, wy = to_world(sx, sy)
	return snap.beam_target(from.x, from.y, wx, wy, max_len, find_node, tol)
end

local function show_preview(from, sx, sy, drag)
	local x, y = target_from(from, sx, sy, drag)
	if x then
		session.set_preview(from.x, from.y, x, y)
		-- tactile grid: tick whenever the dragged end jumps to another snap point
		local k = x .. "," .. y
		if drag and last_snap and k ~= last_snap then
			local ok = session.preview and session.preview.ok
			audio.play("click", ok and 0.22 or 0.12, ok and 1.5 or 1.1)
			haptics.click()
		end
		last_snap = k
	else
		session.set_preview(nil)
		last_snap = nil
	end
end

local function clear_hover()
	session.hover_node = nil
	session.hover_beam = nil
end

-- Delete the beam under a screen point; returns true when one was removed.
local function erase_at(sx, sy)
	local wx, wy = to_world(sx, sy)
	local bm = session.blueprint:nearest_beam(wx, wy, tol_world())
	if bm then return session.erase_beam(bm.id) end
	return false
end

-- Desktop hover: what a click at this point would use (touch screens have no hover).
local function update_hover(sx, sy)
	if M.touch then return clear_hover() end
	local wx, wy = to_world(sx, sy)
	local bp = session.blueprint
	if session.tool == "erase" then
		local bm = bp:nearest_beam(wx, wy, tol_world())
		session.hover_beam = bm and bm.id or nil
		session.hover_node = nil
	else
		local n = bp:nearest_node(wx, wy, tol_world())
		session.hover_node = n and n.id or nil
		session.hover_beam = nil
	end
end

-- `keep_selection` is true only for the deliberate tap-tap chain: a finished drag build must
-- not leave an end joint armed, or the next tap on empty space grows a stray beam.
local function build_preview(keep_selection)
	local p = session.preview
	session.set_preview(nil)
	if not p then return false end
	local ok = session.try_build(p.x1, p.y1, p.x2, p.y2)
	if ok and keep_selection then
		local n = session.blueprint:node_at(p.x2, p.y2)
		session.selected_node = n and n.id or nil
	elseif ok then
		session.selected_node = nil
	end
	return ok
end

local function selected()
	local id = session.selected_node
	return id and session.blueprint.nodes[id] or nil
end

function M.reset()
	st = { mode = "idle" }
	pinch = nil
	right_held = false
	last_snap = nil
	session.set_preview(nil)
	clear_hover()
end

-- ------------------------------------------------------------------ pointer
local function press(sx, sy)
	st = { mode = "idle", sx = sx, sy = sy, lx = sx, ly = sy, moved = false }
	local wx, wy = to_world(sx, sy)
	clear_hover()
	last_snap = nil
	if session.tool == "erase" then
		-- a press on a beam deletes it at once and keeps erasing along the swipe; empty space pans
		st.mode = erase_at(sx, sy) and "erase_drag" or "pan_press"
		return
	end
	local node = session.blueprint:nearest_node(wx, wy, tol_world())
	if node then
		st.mode = "node_press"
		st.node = node.id
	elseif selected() then
		st.mode = "place_press"
	else
		st.mode = "pan_press"
	end
end

local function move(sx, sy)
	if st.mode == "idle" then
		-- desktop hover: ghost from the selected joint to the cursor
		local sel = selected()
		if sel and session.tool == "build" then show_preview(sel, sx, sy) end
		update_hover(sx, sy)
		return
	end
	if st.mode == "erase_drag" then
		erase_at(sx, sy)
		st.lx, st.ly = sx, sy
		return
	end
	if not st.moved and dist(sx, sy, st.sx, st.sy) > tuning.DRAG_THRESHOLD_PX * M.px_scale then
		st.moved = true
		if st.mode == "node_press" then
			st.mode = "drag_beam"
			session.selected_node = st.node
		else
			st.mode = "pan"
		end
	end
	if st.mode == "drag_beam" then
		local from = session.blueprint.nodes[st.node]
		if from then show_preview(from, sx, sy, true) end
	elseif st.mode == "pan" then
		camera.pan_px(sx - st.lx, sy - st.ly)
	end
	st.lx, st.ly = sx, sy
end

local function release(sx, sy)
	local mode = st.mode
	st.mode = "idle"
	local bp = session.blueprint
	if mode == "drag_beam" then
		local p = session.preview
		if p and p.ok then
			build_preview()
		elseif p then
			session.try_build(p.x1, p.y1, p.x2, p.y2) -- emits build_failed with the reason
			session.set_preview(nil)
		end
		-- A drag is self-contained: never leave the start joint armed after release.
		session.selected_node = nil
	elseif mode == "node_press" then
		local sel = selected()
		local node = bp.nodes[st.node]
		if not node then return end
		if sel and sel.id == node.id then
			session.selected_node = nil
			session.set_preview(nil)
		elseif sel then
			-- A distant joint is a new selection, not a request for a clamped stray beam.
			if snap.dist(sel.x, sel.y, node.x, node.y) > Blueprint.max_len(session.material) + tol_world() then
				session.selected_node = node.id
				session.set_preview(nil)
				return
			end
			local x, y = target_from(sel, sx, sy)
			if x then
				session.set_preview(sel.x, sel.y, x, y)
				if not build_preview(true) then session.selected_node = node.id end
			else
				session.selected_node = node.id
			end
		else
			session.selected_node = node.id
		end
	elseif mode == "place_press" then
		local sel = selected()
		if sel then
			-- Tapping far away (or on empty background) dismisses the armed joint instead of
			-- building a beam that would be clipped to the material's max length.
			local wx, wy = to_world(sx, sy)
			if snap.dist(sel.x, sel.y, wx, wy) > Blueprint.max_len(session.material) + tol_world() then
				session.selected_node = nil
				session.set_preview(nil)
				return
			end
			local x, y = target_from(sel, sx, sy)
			if x then
				session.set_preview(sel.x, sel.y, x, y)
				build_preview(true)
			end
		end
	elseif mode == "pan_press" then
		session.selected_node = nil
		session.set_preview(nil)
	end
	update_hover(sx, sy)
end

-- ------------------------------------------------------------------ pinch (two fingers)
local function handle_multi(action)
	local t = action.touch
	local active = {}
	for i = 1, #t do
		if not t[i].released then active[#active + 1] = t[i] end
	end
	if #active >= 2 then
		local a, b = active[1], active[2]
		local d = dist(a.screen_x, a.screen_y, b.screen_x, b.screen_y)
		local mx, my = (a.screen_x + b.screen_x) * 0.5, (a.screen_y + b.screen_y) * 0.5
		if not pinch then
			pinch = { d = d, mx = mx, my = my }
			st = { mode = "idle" }
			session.set_preview(nil)
		else
			if d > 10 and pinch.d > 10 then camera.zoom_at(mx, my, pinch.d / d) end
			camera.pan_px(mx - pinch.mx, my - pinch.my)
			pinch.d, pinch.mx, pinch.my = d, mx, my
		end
		return true
	elseif pinch then
		pinch = nil
		st = { mode = "idle" }
		return true
	end
	return false
end

-- Returns true when the input was used.
function M.on_input(action_id, action)
	if session.state ~= "build" or not session.blueprint then return false end
	if action_id == TOUCH_MULTI then
		return handle_multi(action)
	end
	if pinch then return true end
	if action_id == WHEEL_UP or action_id == WHEEL_DOWN then
		if action.pressed or action.value then
			camera.zoom_at(action.screen_x, action.screen_y, action_id == WHEEL_UP and 0.88 or 1.14)
		end
		return true
	end
	if action_id == MOUSE_RIGHT then
		-- held right button = eraser brush (Defold repeats the action every frame while it is held)
		if action.released then
			right_held = false
		elseif action.pressed or right_held then
			if action.pressed then
				session.selected_node = nil
				session.set_preview(nil)
			end
			right_held = true
			erase_at(action.screen_x, action.screen_y)
		end
		return true
	end
	if action_id == TOUCH then
		if action.pressed then
			framing.skip()
			press(action.screen_x, action.screen_y)
		elseif action.released then
			move(action.screen_x, action.screen_y)
			release(action.screen_x, action.screen_y)
		else
			move(action.screen_x, action.screen_y)
		end
		return true
	end
	if action_id == nil and action.screen_x then
		move(action.screen_x, action.screen_y)
		return false
	end
	return false
end

-- Pointer is down and owned by the world (the HUD must not react to it).
function M.busy()
	return st.mode ~= "idle" or pinch ~= nil
end

return M
