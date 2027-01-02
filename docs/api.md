# API reference

Base path: `/api`. All bodies are JSON unless noted. Send the token from login as `Authorization: Bearer <token>`.

Errors come back as `{ "error": "message" }`. Invalid input returns `400` with `issues` from Zod.

## Health

| Method | Path | Auth | Response |
| --- | --- | --- | --- |
| GET | `/health` | None | `{ "status": "ok" }` |
| GET | `/branding` | None | The school's `{ appName, organization, logoUrl, brandColor }` and `liveEvent: { name, date, venue }` (or `null`), for the login page |

## Auth

| Method | Path | Auth | Body | Response |
| --- | --- | --- | --- | --- |
| POST | `/auth/login` | None | `{ username, password }` | `{ token, user }` |
| GET | `/auth/me` | Admin or judge | | `{ user }` |

One form serves both roles, and the role comes back in `user.role`. An admin types their username; a judge types their name in the event whose status is `ACTIVE`. A wrong password returns `401` with the same message for both, and after 10 wrong passwords in 5 minutes from one client the API returns `429`.

## Events (admin)

| Method | Path | Body |
| --- | --- | --- |
| GET | `/events` | |
| GET | `/events/:id` | Includes category summaries and groups |
| POST | `/events` | `{ name, date?, venue?, status?, testingMode? }` |
| PATCH | `/events/:id` | Any field from POST. Setting `status` to `ACTIVE` (live) is refused while another event is live: judges log in to the one live event |
| DELETE | `/events/:id` | Also removes candidate photos |

## Settings (admin)

The school's identity, one set for the whole system.

| Method | Path | Body |
| --- | --- | --- |
| PATCH | `/settings` | `{ appName?, organization?, brandColor? }`. `brandColor` is a hex colour like `#03053e` |
| POST | `/settings/logo` | `multipart/form-data`, field `logo`, JPG, PNG or WebP up to 25 MB. Saved as a PNG up to 512 x 512, transparency kept |
| DELETE | `/settings/logo` | |

## Candidates

| Method | Path | Auth | Notes |
| --- | --- | --- | --- |
| GET | `/events/:eventId/candidates` | Admin, or judge of that event | Query: `page` (default 1), `pageSize` (1 to 100, default 20), `q` (name or number), `groupValueId` |
| POST | `/events/:eventId/candidates` | Admin | `{ number, name, groupValueIds? }` |
| PATCH | `/candidates/:id` | Admin | Any field from POST |
| DELETE | `/candidates/:id` | Admin | Also deletes the picture files |
| POST | `/candidates/:id/picture` | Admin | `multipart/form-data`, field `picture`, JPG, PNG or WebP up to 25 MB (larger returns 413) |

List response:

```json
{
  "items": [
    {
      "id": 1,
      "number": 1,
      "name": "Candidate 1",
      "thumbUrl": "/uploads/candidates/1-1730000000000-thumb.webp",
      "photoUrl": "/uploads/candidates/1-1730000000000-full.webp",
      "groups": [{ "id": 3, "name": "SHS", "groupId": 2 }]
    }
  ],
  "total": 150,
  "page": 1,
  "pageSize": 20
}
```

## Event setup and operation (admin)

| Method | Path | Purpose |
|---|---|---|
| GET, POST | `/events/:eventId/categories` | List categories or create with `{ name, kind?, rosterMode?, dropExtremes? }` |
| PUT | `/categories/:id/roster` | Set `{ mode: "ALL" | "CUT" }` or `{ mode: "SELECTED", candidateIds }` while pending |
| DELETE | `/categories/:id` | Remove an unstarted category without an applied cut or ballots |
| POST | `/categories/:id/criteria` | Add `{ name, minPoints, maxPoints, weight? }` to a pending scored category |
| PATCH, DELETE | `/criteria/:id` | Change or remove a criterion while its category is pending |
| GET, POST | `/events/:eventId/judges` | List or create judges with `{ name, password, categoryIds? }` |
| PATCH, DELETE | `/judges/:id` | Edit a judge or remove one whose assigned categories have not started |
| GET, POST | `/events/:eventId/groups` | List groups or create `{ name, values? }` |
| PATCH, DELETE | `/groups/:id` | Rename or delete a group |
| POST | `/groups/:id/values` | Add `{ name }` to a group |
| DELETE | `/group-values/:id` | Remove a group value |
| GET | `/categories/:id/tabulation` | Standings, judge progress, completeness and pair outcomes |
| POST | `/categories/:id/open`, `/close`, `/reopen` | Start, finalize or reopen one category. Opening requires a live event |
| POST | `/categories/:id/unlock` | Unlock one assigned judge's ballot with `{ judgeId }` |
| POST | `/categories/:id/draw-pairs` | Draw or redraw before voting. Use `{ method: "RANDOM" }` or `{ method: "RANKED", sourceCategoryId }` |
| POST | `/categories/:id/clear-rehearsal` | Remove the open category's testing ballots while testing mode is on |

## Advancement cuts (admin)

Preview with `POST /events/:eventId/cuts/preview`, then apply with `POST /events/:eventId/cuts` and the returned `fingerprint`. Both requests take `name`, `method`, `sourceIds`, and `targetIds`. Use `RANKED` with `count`, optional `weights`, and optional `includeTies`. Use `MANUAL` with `candidateIds`, or use `PAIR_WINNERS` with a single finalized pair-vote source.

`GET /events/:eventId/cuts` returns the decision history. To replace a cut, include `replacesId` and `reason` in both preview and apply. To void without replacing, send `{ reason }` to `POST /events/:eventId/cuts/:cutId/void`. Every original destination must still be pending.

## Judging

| Method | Path | Purpose |
|---|---|---|
| GET | `/judge/sheet` | Assigned open scored categories and pair-vote ballots |
| GET | `/judge/categories/:id/candidates` | Paginated roster and this judge's scores |
| PUT | `/judge/scores` | Save draft scores for one assigned category |
| POST | `/judge/categories/:id/submit` | Submit a complete scored ballot |
| PUT | `/judge/votes` | Save a draft pair vote |
| POST | `/judge/categories/:id/submit-votes` | Submit a complete pair ballot |

## Bulk import (admin)

The browser reads the CSV or Excel file (first sheet, first non-empty row as headers) and sends its rows. Headers are matched by name: `Number` (or `No.`), `Name` (or `Full name`), a column per group named after it (`House`, `Level`), and an optional `Photo file`. Other columns are ignored and listed.

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/events/:eventId/import/candidates` | `{ dryRun, rows: [{ line, number, name, groups: { House: "Red House" } }] }`, up to 2,000 rows. Returns each row as `new`, `update` (that number exists) or `error` with a reason, the group values that would be created, and ignored columns. With `dryRun: false`, saves every valid row in one transaction |

Group values match without regard to case; a value the event does not have yet is created. A file without a column for a group leaves that group as it was.

Photos from a ZIP are read in the browser and sent one by one to `POST /candidates/:id/picture`. Each photo is matched by the sheet's `Photo file` column, then by number (`12.jpg`), then by name (`maria-santos.jpg`).

## Reports (admin)

| Method | Path | Purpose |
|---|---|---|
| GET | `/categories/:id/report` | Individual scores and ranks with optional `groupValueId` |
| GET | `/categories/:id/ballots` | Ballot breakdown or pair outcomes with optional `groupValueId` |
| GET | `/events/:eventId/reports/combined-categories` | Raw totals across the finalized scored `categoryIds`, with optional `weights` and `groupValueId` |
| GET | `/candidates/:id/report` | One candidate's category ballots and results |
| GET | `/categories/:id/judges/:judgeId/report` | One judge's ballots for a category |

## Live updates

| Method | Path | Auth | Notes |
| --- | --- | --- | --- |
| GET | `/events/:eventId/stream` | Admin, or a judge of that event | Server-Sent Events. Each message is `data: { "type": ..., "roundId"? }` |

Types: `scores` (a judge saved or submitted scores), `votes` (pair votes), `round` (opened, closed, reopened, pairs set, scores unlocked or cleared, cut applied or corrected), `event` (Go live, Finish, testing mode), `judges` (assignment changed). A notice carries no scores: each screen reloads only the data it shows, through the normal API with its own permissions. A comment line every 20 seconds keeps the connection open, and the `X-Accel-Buffering: no` header stops nginx from holding messages back.

The browser reads the stream with `fetch` (so the login token travels in a header, not the URL) in `apps/web/src/hooks/useLiveUpdates.ts`, reconnects after 3 seconds, and collapses a burst of notices into one reload.
