-- Every number of the money loop in one place (sources, one-time rewards, rewarded offers).
-- Sinks are the prices in game/config/skins.lua. The balance is checked by tests/test_economy.lua:
-- the first purchase comes within two levels, the whole catalogue lasts for most of the campaign.
return {
	-- salary for a win
	SAVED_MAX = 60,      -- $1 for every 1 % of the budget left, up to this much
	STAR = 10,           -- per star of the vehicle
	CLEAN = 25,          -- no beam broke
	REPLAY = 0.25,       -- share paid for repeating a result that has been paid already
	REPLAY_MIN = 5,

	-- one-time rewards of a level
	COIN = 5,            -- each road coin, the first time it is delivered
	COINS_ALL = 15,      -- all coins of the level are collected
	MEDAL = 40,          -- thrift medal: the bridge costs no more than level.par

	-- coming back: a gift per visit day (a missed day loses nothing), one tight-budget level a day
	GIFTS = { 40, 60, 80, 100, 120, 150, 300 },
	GIFT_SKIN = "topper:party", -- comes with the first full card
	GIFT_AFTER = 3,      -- solved levels before the calendar appears
	CHALLENGE = 150,
	CHALLENGE_AFTER = 5, -- solved levels before the daily level appears

	-- rewarded offers (always optional, the game never needs them)
	DOUBLE_MIN = 60,     -- smallest win worth a "double it" button
	DOUBLE_GAP = 2,      -- win cards without the button after one that had it
	FUND = 120,          -- garage: money for a video
	FUND_PER_DAY = 3,
	ASSIST_EVERY = 3,    -- the help card comes on every 3rd defeat in a row, never in between
	SKIP_FAILS = 6,      -- defeats in a row before "skip the level" joins that card
}
