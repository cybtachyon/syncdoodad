-- ElvUI SavedVariables fixture (synthetic, shaped after a real ElvDB
-- dump: per-profile movers plus other profile state). Movers hold
-- machine-specific coordinates, so Class B sync must keep local
-- `profiles.*.movers` values on inject. Shared with TASK-005.
ElvDB = {
	["version"] = 13,
	["global"] = {
		["bags"] = {
			["scale"] = 1.0,
		},
	},
	["profiles"] = {
		["Default"] = {
			["movers"] = {
				["Minimap"] = {
					["x"] = 12,
					["y"] = -40,
					["point"] = "TOPRIGHT",
					["relativeTo"] = "UIParent",
				},
				["PlayerFrame"] = {
					["x"] = -120,
					["y"] = 30,
					["point"] = "CENTER",
					["relativeTo"] = "UIParent",
				},
			},
			["bags"] = {
				["scale"] = 1.1,
				["opacity"] = 0.85,
			},
			["actionbars"] = {
				["enabled"] = true,
				["buttonsPerRow"] = 12,
			},
		},
		["Alternate"] = {
			["movers"] = {
				["Minimap"] = {
					["x"] = -8,
					["y"] = 64,
					["point"] = "TOPLEFT",
					["relativeTo"] = "UIParent",
				},
			},
			["bags"] = {
				["scale"] = 1.0,
			},
		},
	},
	["namespaces"] = {
		["DBM"] = {
			["enabled"] = false,
		},
	},
}
