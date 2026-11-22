# Option 1 — independent categories and explicit advancement cuts

New events start with **Categories and criteria**. Each category has its own scoring type, judges, candidate roster, open period, and finalized result. Several categories can be open together. A judge submits each ballot separately. The tabulator previews and applies an advancement cut when a decision is needed.

## Try the comparison event

The optional **Category Workflow Comparison** fixture uses Ada, Bea, and Cleo. Production is led by Ada (100), Costume by Bea (100). The applied **Production shortlist** sends Ada and Bea to an open callback. Final Interview and Final Presentation are available for the next cut.

1. Open **Advancement cuts** and expand **Production shortlist** to inspect the recorded field.
2. Enter **Joint finalists**, choose **Finalized category scores**, and select Production and Costume. Leave both weights at 1 and enter 2 for **Advance top**.
3. Select both Final Interview and Final Presentation. **Preview roster** shows Bea (90) and Ada (85). **Apply cut** saves that roster to both categories. Cleo's combined score is 75.
4. On **Overview**, open both final categories. In another browser profile, log in as **Comparison Judge** with password `judge-demo-local`. The callback and both final ballots can be scored separately. Finalizing one keeps the others open.
5. Under **Reports**, choose **By category** to inspect each award. **Ballot breakdown** includes pair-vote results, and **Combined categories** retains the separate raw-points reporting formula. Applied cuts show the actual selections.

To create the fixture on a dedicated local database, configure `DATABASE_URL`, `JWT_SECRET`, and `ADMIN_PASSWORD` as described in the development guide, then run the following from this branch.

```sh
npm ci
npm run build
npm run db:deploy -w apps/api
npm run seed -w apps/api
npm run seed:explicit-cuts -w apps/api
npm run dev
```

The fixture creates an active event. It refuses to overwrite an event with the same name or displace an active event. The judge password above is for local demonstration.

## Setting up another event

Add candidates, then use **Categories and criteria** to add scored categories or pair votes. Scored categories accept criterion point ranges and either equal shares or explicit weights totaling 100%. On **Judges**, check each judge’s assignments. The assignments and criteria lock when a category opens. A pending category without a cut takes the current event roster when opened. For a smaller field, first apply a manual or ranked cut to that category.

The overview lists every category independently. Finalization requires complete submitted ballots from assigned judges and snapshots the standings. Administrators can unlock a submitted ballot while its category is open. A finalized category can reopen until an applied cut uses its result.

## Selection rules

- A ranked cut accepts one or several finalized scored categories. Each candidate needs a result in every source. The cut computes a weighted arithmetic mean of the finalized normalized scores. Source weights default to one and accept positive relative multipliers. The cut ranks the stored scores before display rounding.
- Equal totals share competition ranks (1, 1, 3). A tie spanning the cutoff requires explicit inclusion of every tied candidate or a separate manual selection.
- A manual cut records the candidates chosen by the tabulator. This supports decisions made by a panel, a draw, or pair winners under event-specific rules.
- Destinations must be pending and unassigned. For ranked cuts every destination must occur after all source categories in the setup order. At least one candidate must advance. A field sent to a pair vote must have even size.
- Preview makes no changes. Applying a cut stores its source IDs, weights, requested count, tie decision, selected roster, scores, ranks, and destination identities. One transaction assigns the identical field to every destination. Opening or applying another cut to those categories is serialized with that transaction.
- Pair voting counts votes within each pair. A tied pair requires a changed ballot before finalization. Vote counts have no cross-pair score ranking. Select winners manually for a later field.

For a HARA-style rehearsal, create Production Number, National Costume, and Chukchak as three event categories and open them together. Enter the historical hand-picked/drawn Top 20 as a manual cut into Opening Speech. Its scored Top 10 can feed both Gown and Deba Teh. If Deba Teh uses the historical scored rubric, a later cut can combine both independently finalized results using organizer-supplied weights. A live pair-vote Deba Teh uses manual selection instead. The fixture's equal weights are illustrative. Historical weighting requires organizer confirmation.

## Compatibility and scope

The migration is additive. Existing events, historical ballots, report IDs, and the existing HARA rehearsal/replay seeder retain their staged workflow. Events created through the normal admin flow use the new workflow. Legacy linear advancement actions are rejected on category-first events.

The physical event-owned execution row retains its existing PostgreSQL table name, `Round`. A native category creates exactly one rubric row (the existing `Category` table) in the same transaction. That rubric holds the existing criterion and judge foreign keys. The event-level category API supplies the execution ID and rubric ID. A native administrator never creates or manages a stage. This arrangement lets existing score, vote, report, and photo paths keep their identifiers.

Applied cuts are immutable in this comparison. New category-first events expose category awards, ballot detail, and recorded cut fields. A single event-wide winner requires organizer-defined rules. The staged “furthest round” overall report is available only for retained staged events. The comparison uses a fresh event for a fresh rehearsal, and allows clearing rehearsal ballots in an open category.

## Checks

`TEST_DATABASE_URL=<scratch URL> npm test` runs the API suite with PostgreSQL. The explicit-cuts integration test exercises independent submissions, incomplete sources, boundary ties, shared target fields, manual selection, conflicting applications, and assigned pair voting.

With a dedicated stack running and no active event, run `BASE_URL=<web URL> ADMIN_PASSWORD=<local password> npm test -- explicit-cuts.spec.ts` from `e2e` after installing its dependencies. The browser test creates and removes its own event and drives setup, judge submission, finalization, cut preview, application, and reports.
