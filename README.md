# DJ Pro Playlist Automation

CLI-Tooling fuer inkrementelles DJ-Pro-Playlist-Sorting mit Mehrplaylist-Automation, 3-stufiger Backup-Rotation und Security-by-default.

## Implementierte Funktionen

1. Inkrementelles Sortieren (Add/Remove ohne komplettes Neuordnen)
2. Lokale Optimierung bestehender Reihenfolgen mit Stabilitaetsfokus
3. Anchor-Schutz (`locked`, `bridgeStart`, `bridgeEnd`)
4. Exakt 3 rotierende Backups pro Playlist
5. Restore einzelner Backup-Slots
6. Auto-Erkennung aller Playlists aus DJ Pro (`list-playlists`)
7. Sortierung einzelner, mehrerer oder aller Playlists (`auto-sort-playlists`)
8. Playlist-Selektion per Regex, Min-Track-Filter, Protected-Pattern, Max-Limit
9. Dry-Run als sicherer Standard fuer Batch-Sortierung
10. Batch-Report mit Vorher/Nachher-Qualitaetsmetriken und ISO25010-Hinweisen
11. Kontrollierter Laufzeitmodus mit optionalem `djay` Stop/Start
12. Security-Guardrails: Pfadvalidierung, Redaction (`$HOME` -> `~`), Sensitive-Key-Checks
13. Bulk-Export mehrerer Playlists (`db-export-all`)

## Setup

```bash
npm install
npm run build
```

## Installation

Lokal als globales CLI installieren:

```bash
npm link
```

Danach stehen folgende Kommandos zur Verfuegung:

```bash
djpro-auto help
djpro-privacy-check
```

Deinstallation:

```bash
npm unlink -g dj-pro-playlist-automation
```

## Wichtiger Privacy-Hinweis

- Lokale Exporte und Reports koennen persoenliche Metadaten enthalten.
- `data/`, `reports/`, `exports/` und DB-Dateien sind via `.gitignore` ausgeschlossen.
- Siehe auch [SECURITY.md](SECURITY.md).

## JSON Formate

Playlist-Datei (`playlist.json`):

```json
[
  { "id": "t1", "title": "Track 1", "bpm": 128, "camelot": "8A" }
]
```

Change-Set (`changes.json`):

```json
{
  "added": [
    { "id": "t2", "title": "Track 2", "bpm": 129, "camelot": "9A" }
  ],
  "removedIds": ["t1"]
}
```

## CLI

Apply inkrementelle Aenderungen:

```bash
node build/cli.js apply --playlist data/playlist.json --changes data/changes.json --output data/playlist.json --backup-dir data/backups
```

Playlists automatisch erkennen:

```bash
node build/cli.js list-playlists --db "$HOME/Music/djay/djay Media Library.djayMediaLibrary/MediaLibrary.db"
```

Playlist direkt aus DJ Pro exportieren:

```bash
node build/cli.js db-export --db "$HOME/Music/djay/djay Media Library.djayMediaLibrary/MediaLibrary.db" --playlist-uuid <PLAYLIST_UUID> --output data/playlist.json
```

Mehrere oder alle Playlists exportieren:

```bash
node build/cli.js db-export-all --db "$HOME/Music/djay/djay Media Library.djayMediaLibrary/MediaLibrary.db" --out-dir exports --all true
```

Laufzeitmodus mit App-Stop/Start:

```bash
node build/cli.js runtime-apply --playlist data/playlist.json --changes data/changes.json --output data/playlist.json --backup-dir data/backups --stop-app true --start-app true
```

Alle oder ausgewaehlte Playlists automatisch optimieren (Dry-Run default):

```bash
node build/cli.js auto-sort-playlists \
  --db "$HOME/Music/djay/djay Media Library.djayMediaLibrary/MediaLibrary.db" \
  --all true \
  --playlist-filter "House|DnB" \
  --protected-playlists "Archive|DoNotTouch" \
  --min-tracks 8 \
  --max-playlists 20 \
  --dry-run true \
  --report reports/auto-sort-report.json
```

Live-Batch-Writeback (nicht Dry-Run):

```bash
node build/cli.js auto-sort-playlists \
  --db "$HOME/Music/djay/djay Media Library.djayMediaLibrary/MediaLibrary.db" \
  --playlist-uuids "UUID1,UUID2" \
  --dry-run false \
  --stop-app true \
  --start-app true \
  --backup-dir data/backups \
  --report reports/live-sort-report.json
```

Sortierreihenfolge in DJ Pro zurueckschreiben:

```bash
node build/cli.js db-apply-order --db "$HOME/Music/djay/djay Media Library.djayMediaLibrary/MediaLibrary.db" --playlist-uuid <PLAYLIST_UUID> --playlist data/playlist.json --stop-app true --start-app true
```

Vollsync mit Add/Remove-Mitgliedschaften (hoehere Wirkung, starke Schutzabfrage):

```bash
node build/cli.js db-apply-full \
  --db "$HOME/Music/djay/djay Media Library.djayMediaLibrary/MediaLibrary.db" \
  --playlist-uuid <PLAYLIST_UUID> \
  --playlist data/playlist.json \
  --confirm-membership-write I_UNDERSTAND_MEMBERSHIP_CHANGES \
  --stop-app true \
  --start-app true
```

`db-apply-full` fuehrt einen transaktionalen DB-Write mit Integritaetspruefungen aus.
Bei Fehlern wird der Vorgang automatisch zurueckgerollt.

Hinweis: `db-apply-order` schreibt aktuell nur die Reihenfolge vorhandener Playlist-Eintraege zurueck.
Add/Remove-Mitgliedschaften in der Playlist-DB werden bewusst noch nicht geschrieben.

Backups anzeigen:

```bash
node build/cli.js list-backups --backup-dir data/backups
```

Backup wiederherstellen:

```bash
node build/cli.js restore --slot 2 --output data/playlist.json --backup-dir data/backups
```

## Tests

```bash
npm test
```

Privacy-Preflight vor GitHub Push:

```bash
npm run privacy-check
```

Testplan:
- [TESTPLAN.md](TESTPLAN.md)

## ISO25010 Fokus (Kurz)

- Functional suitability: Einzeln/Mehrfach/Alle Playlist-Automation, Filter und Reports.
- Reliability: DB-Transaktionen, kontrollierter App-Lifecycle, rotierende Backups.
- Security: Safe defaults, Pfadvalidierung, Redaction, sensible-Key-Pruefung, Git-Leak-Schutz.
- Maintainability: modulare Architektur (`sorter`, `djay-db`, `security`, `runtime`).

## GitHub Hinweis

In diesem lokalen Projekt ist aktuell kein Remote konfiguriert. Zum Veroeffentlichen auf GitHub:

```bash
git remote add origin <PRIVATE_GITHUB_REPO_URL>
git add .
git commit -m "Finalize DJ Pro playlist automation"
git push -u origin main
```

Vor dem Push immer ausfuehren:

```bash
npm run privacy-check
```
