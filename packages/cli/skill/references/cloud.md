# A cloud deck in a local folder

A deck in the user's liebstoeckel workspace (the hosted dashboard) can be mirrored into a
folder on this machine. While `dev --live` runs, an edit in the workspace is written into
the folder, and a file saved in the folder goes to the workspace. The cloud commands are
"coming soon" in the public CLI: they work against a private control plane the user
signs in to.

## Attach

```bash
liebstoeckel attach <deck id or workspace link> --json
liebstoeckel attach <deck> --into <path> --json   # clone into this folder (missing or empty)
liebstoeckel attach <deck> --dir <folder> --json  # continue in this folder, which has the deck
```

The workspace link (`https://<app>/decks/<id>/edit`) names the server too; a bare id uses
the server the user is signed in to. Never pass `--dir` and `--into` together (usage
error, exit 2).

Without `--dir`/`--into`, attach looks for a folder that names the deck: the current
folder, its parents up to the home folder, and up to three levels below (not
`node_modules`, `dist`, `build`, `out`, `coverage`, `vendor` or hidden folders). One
match: it continues there. None or several: it asks (below).

Continuing pulls the workspace's edits first; cloning writes the deck's files and pictures
into the new folder. A folder without `node_modules` gets the deck's dependencies
installed (no install scripts). Then attach runs `liebstoeckel dev --live` in the same
process and keeps running, like `dev`. Run it as a background task (Claude Code) or in a
separate terminal; never wait for it to exit.

With `--json`, stdout gets two lines: attach's result, then dev's startup line.

```json
{ "ok": true, "deck": { "id": "<id>", "title": "Q3 Talk" }, "dir": "/abs/q3-talk", "action": "cloned", "source": { "role": "edit", "enabled": false }, "written": ["..."], "packageJson": "written", "installed": true }
{ "ok": true, "url": "http://localhost:3000", "port": 3000, "_instructions": "..." }
```

- `action`: `cloned` or `continued`.
- `source.role`: `edit`, or `read` for a member who may only view; then `source.readOnly`
  says why the folder's own changes stay local. Tell the user: the preview runs and follows
  the workspace, but edits made in the folder are not shared.
- Tell the user `dir` and `url`. Then work in `dir` as with any deck (the `build --check`
  loop, dev mode); every saved file reaches the workspace while attach runs.

Attaching runs the deck's code on this machine (the dev server builds it). Attach the
decks the user asks for, not others. It does not trust the deck for `build`: if
`build --check` later fails with `untrusted deck`, ask the user as usual.

## Questions: `attach_question` (exit 2)

Attach never guesses where a deck goes. In JSON mode an open question is the one document
on stdout, and nothing was changed (no folder, no live source turned on, no sign-in):

```json
{
  "ok": false,
  "code": "attach_question",
  "error": "No folder here is linked to the deck \"Q3 Talk\" (<id>). Where should it be cloned?",
  "hint": "run it again with your answer, for example `liebstoeckel attach <id> --into ./q3-talk`",
  "question": "folder",
  "choices": [
    { "id": "clone", "label": "clone into ./q3-talk", "args": ["--into", "./q3-talk"] },
    { "id": "path", "label": "clone into another folder of your choosing, for example one inside your repo", "args": ["--into", "<path>"] }
  ]
}
```

- `question`: `folder` (where to clone, or which of several folders to continue in: those
  choices carry `--dir`) or `target_exists` (the `--into` folder holds other files,
  another deck, or is a file).
- Ask the user: show `error` and the `label` of each choice. Do not choose for them, not
  even the first one.
- Run `liebstoeckel attach <same deck> <chosen args> --json`. For `<path>`, use the folder
  the user names (relative to where you run the command).
- The answer can lead to another question (the folder they named holds other files):
  ask again the same way.

## Other codes

| `code` | What to do |
| --- | --- |
| `not_logged_in` | The user signs in, never you. Show the hint's command (`liebstoeckel login --api <server>`) for them to run in their terminal; it opens a page in their browser. Then attach again. |
| `server_mismatch` | The deck is on another server than the one signed in to; the sign-in is never sent elsewhere. Same fix: the user runs the hint's `liebstoeckel login --api <origin>`. |
| `insecure_server` | The link or `package.json` names a server that is not https. Ask the user for the right link. |
| `not_found` | None of the user's workspaces holds that deck (or, with `--org`, that one does not). Check the id with the user; if they are signed in with another account than the deck's team uses, they sign in again. `liebstoeckel orgs --json` lists their workspaces. |
| `deck_mismatch` | The `--dir` folder, or the folder's `package.json` vs `.liebstoeckel/sync.json`, names another deck. Show the user the error and the hint; do not delete or edit either file without their go. |
| `conflict` | Continuing pulled the workspace's edits and some files conflict (`conflicts` lists them). Resolve the conflict markers with the user, then attach again. |
| `no_live_source` | The deck has no live source yet and the user may not turn it on. Tell them to ask the deck's owner. |
| `empty_deck` | The deck has no source files in the cloud yet. |
| `install_failed`, `dev_failed` | The folder is ready; the hint is the command to run once the cause is fixed. |

## The deck id in `package.json`

A linked deck folder names its cloud deck in `package.json`:

```json
"liebstoeckel": { "deck": "<deck id>", "server": "https://<app-host>" }
```

`push --source` and attach write it. `push`, `pull`, `sync` and `dev --live` find the deck
from it first, then from this machine's `.liebstoeckel/sync.json` (Git-ignored; it holds
the last checkpoint). Committed, it links every clone of the user's repository: in a fresh
clone, `attach` from the repository root finds the deck folder, and `pull` /
`dev --live` work in it (the first sync merges from the deck checkpoint the clone's files
or last commit match, so an unedited clone catches up cleanly; only when none matches do
files that differ get conflict markers, nothing is lost).

- Leave the field alone unless the user asks. Never point `server` somewhere else.
- The field names no workspace: the CLI finds the deck among the user's workspaces by its
  id and remembers which in `sync.json`. `--org <slug>` (also on `dev --live`) names it outright.
- The user's own GitHub or GitLab repository is theirs: liebstoeckel never syncs with it.
  Committing and pushing the folder stays a normal Git decision for the user.

## Pull and dev --live

```bash
liebstoeckel pull --json          # merge the workspace's edits into the folder: { ok, deckId, deckFrom, kind, written, conflicts, head }
liebstoeckel dev --live           # serve and mirror, both ways, while it runs
```

`kind` is `in-sync`, `pulled`, `merged` or `conflict` (`ok: false`, exit 1: resolve the
markers, then pull again). With view access only, the folder's own changes stay local:
`kind: "pulled"` with `unshared: true`. A folder that names no deck fails with
`not_linked`.
