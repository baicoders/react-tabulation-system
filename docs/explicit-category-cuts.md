# Categories and advancement cuts

Create the event, add candidates, then use **Categories and criteria** to create the ballots. For each category choose its own criteria, roster and assigned judges. The roster can be all candidates at opening, a manually selected list, or the result of an advancement cut. Make the event live and open categories from Overview. Several categories can run at once, and closing one saves its results without changing another category.

Overview shows the event program, roster counts, and ballot progress. Select a program row to see its standings or pair outcomes and judge progress. For a category waiting on a cut, **Prepare cut** opens the editor with that destination selected. Until the category is finalized, results are provisional. Clear rehearsal ballots or unlock an individual submission from the open category. Set testing mode before opening categories and create a separate event for official scoring.

## Advancement

1. Set each destination category's initial roster to **From an advancement cut**.
2. On **Advancement cuts**, select finalized source categories and one or more pending destinations.
3. Choose a ranked cut, a manual selection from the source rosters, or the winners of a finalized pair vote. For a ranked cut, choose the count and any weights. A cutoff tie requires including all tied candidates or making a manual selection.
4. Preview the roster and apply it. All destinations receive the same roster. Applying a cut is separate from opening its destinations.

Use **Prepare replacement** or **Void cut** to correct a decision before any destination opens. Provide a reason. The history retains both the original selection and its correction. Voiding a cut returns its pending destinations to waiting for a roster. A finalized source can reopen once all cuts using it have been voided.

## Reports

Print or export an individual category award or the combined standings from any selection of finalized scored categories. Combined standings sum raw points with optional multipliers. Ranked cuts use a weighted average of the normalized category scores. A different number of judges or different point maxima can make the orders differ. A candidate with missing results in any selected category is unranked in the combined report.

## Rehearsal and rollout

Use a fresh database for this version. The migration refuses to upgrade a database containing old stages. Keep that database alongside the previous application for reference. Start a separate database or Compose project, apply the existing migration history, and seed your administrator. Use `npm run seed:demo -w apps/api` for a full-sized rehearsal or `npm run seed:explicit-cuts -w apps/api` for the small comparison fixture. The comparison seeds two finalized categories with different winners and a callback field selected from Production. See [the HARA fixture](hara-rehearsal-fixture.md) for an event that combines manual and scored advancement.
