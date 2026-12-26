-- Entry point for native LuaJIT runs (tools/lua.js): project modules, tests and file helpers.
-- luajit lua_boot.lua <project root> <file.lua> [args]
local ROOT, file = arg[1], arg[2]
package.path = ROOT .. "/?.lua;" .. ROOT .. "/tests/?.lua;" .. package.path
SHARD = os.getenv("SHARD") or ""

function readfile(p)
	local f = io.open(p, "rb")
	if not f then return nil end
	local s = f:read("*a")
	f:close()
	return s
end

function writefile(p, s)
	local f = assert(io.open(p, "wb"))
	f:write(s)
	f:close()
end

local ok, err = xpcall(function() assert(loadfile(file))() end, function(e)
	return debug.traceback(tostring(e), 2)
end)
if not ok then
	io.stdout:write(tostring(err), "\n")
	os.exit(1)
end
