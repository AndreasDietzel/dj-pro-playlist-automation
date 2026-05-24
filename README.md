# DJ Pro Playlist Automation

[![Build](https://img.shields.io/badge/build-passing-00b894)](https://github.com/AndreasDietzel/dj-pro-playlist-automation)
[![Tests](https://img.shields.io/badge/tests-7%20passing-0984e3)](https://github.com/AndreasDietzel/dj-pro-playlist-automation)
[![Security](https://img.shields.io/badge/privacy-check%20enabled-6c5ce7)](SECURITY.md)
[![License](https://img.shields.io/badge/license-ISC-f39c12)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D18-2d3436)](https://nodejs.org/)

```text
+--------------------------------------------------------------------------------+
|                                                                                |
|   _____    _   ____            ____  _             _ _     _                  |
|  |  __ \  | | |  _ \          |  _ \| |           | (_)   | |                 |
|  | |  | | | | | |_) |  _ __   | |_) | | __ _ _   _| |_ ___| |_                |
|  | |  | | | | |  _ <  | '_ \  |  __/| |/ _` | | | | | / __| __|               |
|  | |__| | | | | |_) | | |_) | | |   | | (_| | |_| | | \__ \ |_                |
|  |_____/  |_| |____/  | .__/  |_|   |_|\__,_|\__, |_|_|___/\__|               |
|                       | |                      __/ |                            |
|                       |_|                     |___/                             |
|                                                                                |
|   _         _                        _   _                                     |
|  / \  _   _| |_ ___  _ __ ___   __ _| |_(_) ___  _ __                          |
| / _ \| | | | __/ _ \| '_ ` _ \ / _` | __| |/ _ \| '_ \                         |
|/ ___ \ |_| | || (_) | | | | | | (_| | |_| | (_) | | | |                        |
|/_/   \_\__,_|\__\___/|_| |_| |_|\__,_|\__|_|\___/|_| |_|                        |
|                                                                                |
|      N E O N   M I X   E N G I N E   F O R   D J A Y   P R O                  |
|                                                                                |
+--------------------------------------------------------------------------------+
```

CLI-Tooling fuer inkrementelles DJ-Pro-Playlist-Sorting mit Mehrplaylist-Automation, 3-stufiger Backup-Rotation und Security-by-default.

## Warum dieses Tool?

Dieses Projekt hilft dir, DJ Pro Playlists konsistent und sicher zu pflegen:

- Neue Tracks werden sinnvoll eingepasst statt chaotisch angehaengt
- Bestehende Reihenfolgen bleiben stabil und nachvollziehbar
- Mehrere Playlists koennen automatisiert verarbeitet werden
- Sicherheitsleitplanken verhindern versehentliche Datenleaks

## Highlights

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

## Quick Start (60 Sekunden)

```bash
git clone https://github.com/AndreasDietzel/dj-pro-playlist-automation.git
cd dj-pro-playlist-automation
npm install
npm run build
npm link
djpro-auto help
```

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

## Typische Workflows

### 1) Playlists ansehen

```bash
djpro-auto list-playlists --db "$HOME/Music/djay/djay Media Library.djayMediaLibrary/MediaLibrary.db"
```

### 2) Dry-Run ueber alle relevanten Playlists

```bash
djpro-auto auto-sort-playlists \
  --db "$HOME/Music/djay/djay Media Library.djayMediaLibrary/MediaLibrary.db" \
  --all true \
  --playlist-filter "House|DnB" \
  --dry-run true \
  --report reports/auto-sort-report.json
```

### 3) Live-Sortierung mit Sicherheitsnetz

```bash
djpro-auto auto-sort-playlists \
  --db "$HOME/Music/djay/djay Media Library.djayMediaLibrary/MediaLibrary.db" \
  --playlist-uuids "UUID1,UUID2" \
  --dry-run false \
  --stop-app true \
  --start-app true \
  --backup-dir data/backups \
  --report reports/live-sort-report.json
```

### 4) Vollsync inklusive Add/Remove

```bash
djpro-auto db-apply-full \
  --db "$HOME/Music/djay/djay Media Library.djayMediaLibrary/MediaLibrary.db" \
  --playlist-uuid <PLAYLIST_UUID> \
  --playlist data/playlist.json \
  --confirm-membership-write I_UNDERSTAND_MEMBERSHIP_CHANGES \
  --stop-app true \
  --start-app true
```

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

Alle Kommandos:

```bash
djpro-auto help
```

Apply inkrementelle Aenderungen:

```bash
djpro-auto apply --playlist data/playlist.json --changes data/changes.json --output data/playlist.json --backup-dir data/backups
```

Playlists automatisch erkennen:

```bash
djpro-auto list-playlists --db "$HOME/Music/djay/djay Media Library.djayMediaLibrary/MediaLibrary.db"
```

Playlist direkt aus DJ Pro exportieren:

```bash
djpro-auto db-export --db "$HOME/Music/djay/djay Media Library.djayMediaLibrary/MediaLibrary.db" --playlist-uuid <PLAYLIST_UUID> --output data/playlist.json
```

Mehrere oder alle Playlists exportieren:

```bash
djpro-auto db-export-all --db "$HOME/Music/djay/djay Media Library.djayMediaLibrary/MediaLibrary.db" --out-dir exports --all true
```

Laufzeitmodus mit App-Stop/Start:

```bash
djpro-auto runtime-apply --playlist data/playlist.json --changes data/changes.json --output data/playlist.json --backup-dir data/backups --stop-app true --start-app true
```

Alle oder ausgewaehlte Playlists automatisch optimieren (Dry-Run default):

```bash
djpro-auto auto-sort-playlists \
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
djpro-auto auto-sort-playlists \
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
djpro-auto db-apply-order --db "$HOME/Music/djay/djay Media Library.djayMediaLibrary/MediaLibrary.db" --playlist-uuid <PLAYLIST_UUID> --playlist data/playlist.json --stop-app true --start-app true
```

Vollsync mit Add/Remove-Mitgliedschaften (hoehere Wirkung, starke Schutzabfrage):

```bash
djpro-auto db-apply-full \
  --db "$HOME/Music/djay/djay Media Library.djayMediaLibrary/MediaLibrary.db" \
  --playlist-uuid <PLAYLIST_UUID> \
  --playlist data/playlist.json \
  --confirm-membership-write I_UNDERSTAND_MEMBERSHIP_CHANGES \
  --stop-app true \
  --start-app true
```

`db-apply-full` fuehrt einen transaktionalen DB-Write mit Integritaetspruefungen aus.
Bei Fehlern wird der Vorgang automatisch zurueckgerollt.

Backups anzeigen:

```bash
djpro-auto list-backups --backup-dir data/backups
```

Backup wiederherstellen:

```bash
djpro-auto restore --slot 2 --output data/playlist.json --backup-dir data/backups
```

## Tests

```bash
npm test
```

Privacy-Preflight vor GitHub Push:

```bash
npm run privacy-check
```

## Projektdokumente

- [SECURITY.md](SECURITY.md)
- [TESTPLAN.md](TESTPLAN.md)

## ISO25010 Fokus (Kurz)

- Functional suitability: Einzeln/Mehrfach/Alle Playlist-Automation, Filter und Reports.
- Reliability: DB-Transaktionen, kontrollierter App-Lifecycle, rotierende Backups.
- Security: Safe defaults, Pfadvalidierung, Redaction, sensible-Key-Pruefung, Git-Leak-Schutz.
- Maintainability: modulare Architektur (`sorter`, `djay-db`, `security`, `runtime`).
