# TASK-002 — Pin arbitre in mise.toml

Replace the `actionlint = "1.7.12"` pin (and its two comment lines)
with an arbitre pin at the version verified in TASK-001 (3.2.0),
following the questionnaire answer on plain-registry vs
`github:jdx/arbitre` backend. Keep the comment style of neighbouring
pins (verification date + how mise resolves it). No other tool pins
change.

## DoD

- `mise.toml` contains an `arbitre` pin and no `actionlint`/`rhysd`
  string.
- `git grep -n -i -E 'actionlint|rhysd' -- mise.toml` returns nothing.
- If mise is available, `mise ls` / install of the new tool succeeds
  or the failure is reported honestly (do not claim success without
  evidence). Commit the change.

## Dependencies

- TASK-001 (verified version/backend).
