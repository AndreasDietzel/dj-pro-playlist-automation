# DJPro Set Companion (MCP)

```text
    ____      ______                 ______
   / __ \    / / __ \_________      / ____/___  ____ ___  ____  ____ _____  (_)___  ____
  / / / /_  / / /_/ / ___/ __ \    / /   / __ \/ __ `__ \/ __ \/ __ `/ __ \/ / __ \/ __ \
 / /_/ / /_/ / ____/ /  / /_/ /   / /___/ /_/ / / / / / / /_/ / /_/ / / / / / /_/ / / / /
/_____/\____/_/   /_/   \____/    \____/\____/_/ /_/ /_/ .___/\__,_/_/ /_/_/\____/_/ /_/
                                                      /_/
```

> Unofficial. Nicht mit Algoriddim verbunden. „djay Pro" ist eine Marke der Algoriddim GmbH. Kein Algoriddim-Code enthalten; Zugriff nur auf die lokale `MediaLibrary.db` des Nutzers (Interoperabilität, § 69e UrhG).

MCP-Server für **Claude Desktop**: DJ-Sets im Dialog bauen und verbessern. Claude liest deine djay-Pro-Playlists, findet Songlücken, schlägt Tracks vor (aus deiner Library und dem ganzen Apple-Music-Katalog), merkt sich deinen Geschmack in Obsidian und sortiert die Playlist nach Harmonie (Camelot), BPM und Tempo-Verlauf.

Ersetzt das frühere HTML-Frontend (Git-Historie, Branch `main`).

## Arbeitsweise: du fügst hinzu, Claude sortiert

```text
  Claude                         Du in djay                  Claude
  ──────                         ──────────                  ──────
  Lücke finden / Set bauen  ──►  Titel suchen, zur       ──►  get_set prüft, propose_order,
  Tracknamen vorschlagen         Playlist hinzufügen,         apply_order (Dry-Run, dann live)
  (Library + Katalog)            Analyse laufen lassen
```

Neue Tracks fügst du in djay selbst zur Playlist hinzu (Suche → zur Playlist). Nur dann legt djay den internen Eintrag samt Verknüpfungen an; von außen geschriebene Zeilen zeigen in djay keinen Text oder denselben Song mehrfach. Claude liefert Tracknamen, prüft mit `get_set` und sortiert danach. `apply_add` und Hinzufügen per `apply_order` sind standardmäßig gesperrt (`allowAdd`). `repair_playlist` ergänzt fehlende Verknüpfungen nach früheren Writes.

## Tools

| Tool | Art | Zweck |
|---|---|---|
| `list_playlists` | lesen | alle djay-Playlists |
| `get_set` | lesen | Tracks mit BPM, Key, ΔBPM, Key-Check; warnt bei Tracks ohne Eintrag oder Analyse |
| `search_library` | lesen | Track-ID in der djay-Library finden |
| `analyze_gaps` | lesen | Lücken: harmonie, bpm-sprung, analyse-fehlt, pool-klein; zeigt, welche nach Umsortieren echte Lücken bleiben |
| `check_set_flow` | lesen | alle Phasen-Playlists und die Übergänge dazwischen, Brücken-Bedarf |
| `suggest_insert_position` | lesen | beste Stelle für einen Kandidaten |
| `build_set` | lesen | komplettes Set aus wenigen Seed-Tracks, aufgefüllt aus der Library (Beam-Search entlang BPM-Kurve und Key-Wanderung) |
| `propose_order` | lesen | global optimierte Reihenfolge (Key, BPM, Tempo-Glättung; erster/letzter Track fix) |
| `apple_music_catalog_search` | online | ganzer Apple-Music-Katalog: Neuheiten nach Datum/Genre, Link + Vorschau, ohne BPM/Key |
| `apple_music_fill` / `apple_music_review` | Music.app | Vorschlags-Playlist füllen; nach dem Hören ❤/Dislike auslesen |
| `memory_read` / `memory_add` / `check_candidate` | Obsidian | Favoriten, Abgelehnt, Backlog |
| `apply_order` | **schreibt djay** | Reihenfolge schreiben (Entfernen nur mit `allowRemove`, Hinzufügen nur mit `allowAdd`) |
| `repair_playlist` | **schreibt djay** | fehlende Verknüpfungen ergänzen, additiv |
| `apply_add` | **schreibt djay** | Sonderfall (`allowAdd`) |
| `list_backups` / `restore_backup` | **schreibt djay** | 3 Slots pro Playlist |

## Bewertung der Übergänge

Strafpunkte, niedriger ist besser: Key-Distanz im Camelot-Rad (×2) plus BPM-Abstand (0,25 pro BPM, Deckel 8). Halftime/Doubletime (z. B. 85 ↔ 170) zählt als gültiger Übergang, ein fehlender Key ist neutral statt Clash. Zusätzlich bestraft eine Glättung Zickzack im Tempo (hoch-runter-hoch); gleichmäßige Rampen kosten nichts. Die Suche ist deterministisch (Simulated Annealing mit festem Seed plus Or-opt/2-opt).

## Sicherheit

- Dry-Run ist Standard; Live nur mit `confirm: I_UNDERSTAND_MEMBERSHIP_CHANGES`
- Schreiben nur bei geschlossenem djay: `closeAndReopenApp: true` beendet und startet die App automatisch. Lesen und Dry-Runs gehen bei laufendem djay.
- Vor jedem Write: Kopie der `MediaLibrary.db` (3 Stück) + Playlist-Backup (3 Slots)
- Transaktion mit Integritätsprüfung, Rollback bei Fehler
- Unanalysierte Tracks (BPM/Key fehlen) werden nie eingefügt
- Die djay-Datenbank ist reverse-engineered. Nach jedem djay-Update zuerst nur lesen und prüfen.

## Setup

```bash
npm install
npm run build
```

Claude Desktop (`~/Library/Application Support/Claude/claude_desktop_config.json`):

```json
"djpro": { "command": "/usr/local/bin/node", "args": ["<repo>/build/mcp-server.js"] }
```

Claude Desktop neu starten.

Pfad zu deinem Obsidian-Vault (für das Gedächtnis `04 Bereiche/Musik/DJPro Gedächtnis.md`): Umgebungsvariable `DJPRO_VAULT` setzen oder den Pfad in `data/vault-path.txt` schreiben (lokal, nicht im Git). Weitere optionale Variablen: `DJPRO_DB`, `DJPRO_BACKUP_DIR`, `DJPRO_APP`, `DJPRO_SET_PREFIX` (Namenspräfix der Set-Playlists für `check_set_flow`, Standard `DJSet`, z. B. „DJSet 11 House …").

Der Skill (`skill/djpro-set`) beschreibt den Dialogablauf für Claude.

## Entwicklung

```bash
npm test
```

Engine: `djay-db`, `tsaf`, `sorter`, `setbuilder`, `camelot`, `gaps`, `applemusic`, `vault`, `backup`, `runtime`, `security`. CLI (`cli.ts`) bleibt als Notausgang erhalten.
