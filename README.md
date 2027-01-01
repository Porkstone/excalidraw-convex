# excalidraw-convex

A [Convex](https://convex.dev) backend for [Excalidraw](https://github.com/excalidraw/excalidraw):
saved drawings, live collaboration, images, share links and accounts. It comes
with a small React app that uses all of it.

## Run it

```sh
pnpm install
pnpm dev
```

The first run asks whether to use a Convex account or a local deployment. No
environment variables are needed.

```sh
pnpm test         # backend tests, in memory
pnpm test:e2e     # two browsers against the deployment in .env.local
pnpm build        # typecheck and build the app
```

The end-to-end tests need `pnpm exec playwright install chromium` once, and
leave test users and drawings behind in the deployment. Each run signs up four
users, and sign-ups are limited to 20 an hour.

## Deploy

The repo is set up for Vercel (web app) and Convex (backend):

1. Create a Convex project with a production deployment, and a deploy key for it.
2. Import the repo in Vercel and add the key as the environment variable
   `CONVEX_DEPLOY_KEY`, for Production only.
3. Push to `main`.

Vercel runs `pnpm run vercel-build`, which builds the web app and deploys the
backend along with it. Other branches are not deployed. Several Vercel projects
can share the repo, each with a Convex deployment of its own.

## Backend API (`convex/`)

| Functions | |
| --- | --- |
| `drawings.create` `list` `get` `rename` `setLinkAccess` `trash` `restore` `deleteForever` | Managing drawings |
| `elements.changes` `push` `setAppState` | Syncing the scene |
| `files.generateUploadUrl` `save` `list` | Images, up to 4 MB each |
| `presence.heartbeat` `select` `leave` `list` | Who is here and what they have selected |
| `cursors.*` | Live cursors, for `@convex-dev/batched-replay`'s React hooks |
| `auth.*` `users.me` | Accounts with username and password (Convex Auth) |

**Access.** A drawing belongs to the user who created it. The owner can let
anyone with the link view or edit, no account needed: pass the link's `shareKey`
along with the `drawingId`. Going back to private invalidates old links for good.

**Sync.** Each element is a document with a position (`rev`) in its drawing's
change log. Clients load the log once and then subscribe to what comes after
their cursor, so an edit sends only the elements that changed. Conflicts are
settled by the rule Excalidraw itself uses (higher `version`, then lower
`versionNonce`), on the server and in the clients, so everyone ends up with the
same scene. Two people changing the *same* element at the same moment: one wins.

**Rate limits.** See `convex/limits.ts`. Signed-in users are counted by account
and guests by IP address. Sign-ups, new drawings, edits, uploads, cursors and the
growth of stored data are all limited, with plenty of room for normal use. Over
the limit, functions throw `RATE_LIMITED`; the app keeps unsaved edits and tries
again.

**Cleanup.** Daily crons delete drawings 30 days after they were trashed, traces
of deleted elements after 7 days, and uploads that were never saved.

## Using it in another app

Copy `convex/` and `src/sync/`. `SceneSync` and `ImageSync` don't depend on
React; `src/Editor.tsx` shows how to connect them to `<Excalidraw>`.

## Good to know

- Drawings are **not** end-to-end encrypted, unlike live sessions on
  excalidraw.com. Whoever runs the deployment can read them.
- Anyone can sign up. Rate limits apply to writes only: Convex has no way to
  limit queries, so keep an eye on usage, or cap it with
  `convex deployment usage-limits`.
- Accounts have no email address, so there is no password reset.
- An image stays stored until its drawing is deleted, even when it has been
  removed from the canvas, so that undo keeps working.
- Single elements over 1 MB (an extremely long freehand stroke) are not saved.
  The app says so when it happens.

## License

[MIT](LICENSE)
