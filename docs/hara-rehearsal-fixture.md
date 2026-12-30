# HARA 2026 rehearsal and replay fixture

This optional local fixture creates two separate events: an unscored rehearsal and, with `--replay`, a completed replay of historical ballots and actual fields. It is intended for review and rehearsal, not as a production migration.

Provide the historical ballot archive and flag images locally; neither is included in this fixture. With a configured development database and administrator, run:

```sh
npm run seed:hara2026 -w apps/api -- --replay --zip /path/to/Hara2026Results.zip --flags /path/to/flags
```

The rehearsal starts in setup with 52 candidates, eight categories and three judges. Open Production Number, National Costume and Chukchak for the same field. Record the historical Top 20 as a manual cut into Opening Speech. Use Opening Speech's Top 10 to feed both Gown and Deba Teh. Use a manual Top 5 for the historical rehearsal, then a scored Top 3 from Witty Question.

The replay contains 2,940 submitted scores, the recorded category rosters, and the four historical advancement decisions. Deba Teh uses the historical scored rubric. The replay records the actual Top 20 and Top 5 because the opening selection included a draw and the exact Gown/Deba Teh weighting remains unconfirmed. The archived Top 10 and Top 3 fields are also preserved as recorded decisions.

The seeder refuses to replace an event with the same name unless `--replace` is explicitly supplied. That option deletes the matching event and its dependent data; use it only on a disposable database after taking any necessary backup.

The archived reference has been checked against the leading candidate and raw total in each of the eight categories, not every historical rank or the complete cut methodology.
