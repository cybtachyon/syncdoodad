-- Auctionator SavedVariables fixture (synthetic, shaped after a real
-- AuctionatorDB dump: version stamp, config, item cache, scan history).
-- Not a real user dump. Shared verbatim with the Rust tests (TASK-005).
AuctionatorDB = {
	["version"] = 1.4,
	["config"] = {
		["showPrices"] = true,
		["showVendorPrice"] = false,
		["scanDelay"] = 0x2,
		["maxItemsPerScan"] = 250,
		["currency"] = "gold",
		["greeting"] = "Buy low,\nsell high",
		["staleEntry"] = nil,
	},
	["itemCache"] = {
		[19019] = {
			["name"] = "Runecloth Bag",
			["minPrice"] = 1234.5,
			["maxPrice"] = 1999,
			["quantity"] = 3,
			["aliases"] = { "runecloth", "bag", },
		},
		[6948] = {
			["name"] = "Heavy Runecloth",
			["minPrice"] = 87,
			["maxPrice"] = 92,
			["quantity"] = 12,
		},
	},
	["scanHistory"] = {
		{
			["realm"] = "Firemaw",
			["startedAt"] = "2026-12-01T10:15:00Z",
			["itemsScanned"] = 482,
			["ok"] = true,
		},
		{
			["realm"] = "Firemaw",
			["startedAt"] = "2026-12-01T11:02:00Z",
			["itemsScanned"] = 511,
			["ok"] = true,
		},
	},
	["favorites"] = { "Runecloth Bag", "Heavy Runecloth", },
}

--[[ A second top-level variable, as some add-ons keep UI options
     in their own global. ]]
AuctionatorOptions = {
	["window"] = {
		["width"] = 640,
		["height"] = 480,
		["scale"] = 1.0,
	},
	["key"] = "Alt-A",
}
