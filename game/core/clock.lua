-- Local calendar day as a running number: consecutive dates differ by exactly 1, whatever the time
-- zone or daylight saving does. Tests replace M.now.
local M = {}

M.now = function() return os.time() end

function M.day()
	local d = os.date("*t", M.now())
	local y, m = d.year, d.month
	if m <= 2 then y, m = y - 1, m + 12 end
	local f = math.floor
	return 365 * y + f(y / 4) - f(y / 100) + f(y / 400) + f((153 * (m - 3) + 2) / 5) + d.day
end

return M
