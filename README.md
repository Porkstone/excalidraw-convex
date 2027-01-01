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
leave test users and drawings behind in the deployment.

To deploy: `pnpm exec convex deploy --cmd "pnpm build" --cmd-url-env-var-name VITE_CONVEX_URL`,
then host `dist/` anywhere.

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

**Cleanup.** Daily crons delete drawings 30 days after they were trashed, traces
of deleted elements after 7 days, and uploads that were never saved.

## Using it in another app

Copy `convex/` and `src/sync/`. `SceneSync` and `ImageSync` don't depend on
React; `src/Editor.tsx` shows how to connect them to `<Excalidraw>`.

## Good to know

- Drawings are **not** end-to-end encrypted, unlike live sessions on
  excalidraw.com. Whoever runs the deployment can read them.
- Apart from sign-in attempts, nothing is rate limited. Add
  `@convex-dev/rate-limiter` before opening sign-up or edit links to the public.
- Accounts have no email address, so there is no password reset.
- An image stays stored until its drawing is deleted, even when it has been
  removed from the canvas, so that undo keeps working.
- Single elements over 1 MB (an extremely long freehand stroke) are not saved.
  The app says so when it happens.
