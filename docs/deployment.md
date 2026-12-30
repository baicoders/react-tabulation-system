# Deployment and event day

The whole system runs on one server PC with Docker Compose. Client PCs connect over the venue LAN; no internet is needed during the event.

## Server PC requirements

- Windows 10/11 with Docker Desktop (WSL2 backend), or Linux with Docker Engine
- 8 GB RAM or more, wired LAN connection
- A fixed LAN IP address (set it in the router or the network adapter), e.g. `192.168.1.10`

## First setup (before event day, with internet)

Follow the [setup guide in the README](../README.md#setup-guide-fresh-windows-pc). It goes from installing WSL 2, Docker Desktop and Git on a fresh Windows PC, through the `.env` file, a fixed IP address and the firewall rule, to the first login and the school's branding in Settings. Do it while the server PC still has internet: the first start downloads and builds everything.

## On event day

```bash
docker compose up -d
```

The containers use `restart: unless-stopped`, so they also come back on their own after a reboot once Docker starts.

The whole night is three steps: **judges input scores, the system calculates, the admin shows the report.** Deductions are not entered in the system; the organizers handle them on paper.

### The day before

- Configure the school branding, create the official event, add candidates and import photos.
- Set up each category's criteria, candidate roster, and assigned judges. Mark finalists' categories as waiting for an advancement cut.
- Print a sample category report and verify judge login from a scoring device.

### Rehearsal

Create a separate event with testing mode enabled. Open two categories, have judges submit and switch ballots, and verify live standings. For events with advancement, rehearse a cut and confirm the destination roster before opening it. Finish the rehearsal and make the official event live.

### During the show

- Open each category when judging starts. Set pairs for pair voting.
- Confirm assigned judges have submitted, then finalize the category. Other categories can continue scoring.
- Apply a previewed cut when candidates advance. Use Cut history to verify the field or correct it before a destination opens.
- Print the category results and any organizer-requested combined standings. Export the results before finishing the event.

### Corrections

Unlock a submitted ballot in an open category to let its judge correct it. Reopen a finalized category after voiding any dependent cuts, provided their destinations have never opened. Cut history preserves the original selection and correction reason.

## Backups

Start the nightly backup service (writes to `./backups`):

```bash
docker compose --profile backup up -d backup
```

Take a backup right now:

```bash
docker compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -F c' > backups/manual.dump
```

Restore a backup (replaces current data):

```bash
docker compose exec -T db sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists' < backups/manual.dump
```

Candidate pictures live in the `uploads` Docker volume. Copy them out with:

```bash
docker compose cp api:/app/apps/api/uploads ./backups/uploads
```

## Updating

For the category-first release, use a fresh database and keep the old database with its matching application version. The migration refuses existing staged data.

```bash
git pull
```

```bash
docker compose up -d --build
```

Database migrations run automatically when the API container starts.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| `port is already allocated` | Another app uses the port. Set `WEB_PORT` in `.env`, e.g. `8090` |
| Clients cannot connect | Check the server IP, the firewall rule, and that all PCs are on the same network |
| API keeps restarting | `docker compose logs api`; usually a wrong value in `.env` |
| Forgot admin password | Change `ADMIN_USERNAME` to a new name and restart; the seed creates that admin |
| Photo upload says "over 25 MB" | Use a smaller copy; the server shrinks every photo anyway |
| Want sample data for a rehearsal | `docker compose exec api node dist/seed-demo.js` adds a demo event with 60 candidates |
