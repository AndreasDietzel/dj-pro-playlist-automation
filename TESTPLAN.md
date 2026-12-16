# Testplan

## Gemeinsamer Review-Test (Stand 2026-12-16)

Reihenfolge, ca. 30 min. Alles gegen die echte Library, Schreiben nur nach deinem Ja und nur mit geschlossenem djay.

| # | Schritt | Erwartung | Ok? |
|---|---|---|---|
| 1 | Claude Desktop neu starten, Tools prüfen (`build_set`, `check_set_flow`, `apple_music_review` sichtbar) | 17 Tools | |
| 2 | „Check Set <Playlist-Name>" | `propose_order` zuerst, `echteLueckenNachUmsortieren` kleiner als Lücken jetzt, Tracks ohne Key genannt | |
| 3 | Sortier-Vorschlag ansehen und in djay vergleichen | Du findest die neue Reihenfolge besser (Key-Clashes weg, Tempo ruhiger). Sonst: Gewicht `SMOOTHNESS_WEIGHT` in `src/sorter.ts` anpassen | |
| 4 | `check_set_flow` | Phasenübergänge mit Key-Check, Brücken-Bedarf an den Phasenwechseln | |
| 5 | Neues Set: 3–4 Seeds nennen, `build_set` mit 20 Tracks | Seeds in deiner Reihenfolge, Fülltracks passen zu deinem Geschmack, keine Weihnachtslieder o. Ä., Warnungen verständlich | |
| 6 | `apple_music_fill` mit den Fülltracks, in Apple Music hören, ❤/Dislike setzen | Playlist „DJ Vorschläge" gefüllt, fehlende Tracks mit Suchlink | |
| 7 | `apple_music_review` | Urteil je Track korrekt, Track-ID + Einfügeposition bei ❤-Tracks | |
| 8 | Abgelehnte → Gedächtnis, `build_set` erneut | Abgelehnte tauchen nicht wieder auf | |
| 9 | Neue Tracks in djay selbst zur Playlist hinzufügen, djay beenden, `get_set` → `propose_order` → `apply_order` **Dry-Run**, dann live | Kein Warnhinweis zu fehlenden Einträgen, Backups angelegt, **in djay steht in jeder Zeile Text**, Reihenfolge stimmt | |
| 10 | `restore_backup` Dry-Run (ohne live) | Slot sichtbar | |

Bekannte Grenzen: 16 Tracks ohne Key (in djay Cmd+A → Analyze), Playlist-Anlegen und Live-Write in die echte DB sind bisher nur gegen Kopien getestet.

---

## Ziel
Sichere, stabile und reproduzierbare Automatisierung von DJ Pro Playlists mit Mehrplaylist-Verarbeitung, Vollsync und Datenschutzfokus.

## Scope
- CLI-Kommandos: apply, runtime-apply, db-export, db-export-all, list-playlists, auto-sort-playlists, db-apply-order, db-apply-full, list-backups, restore
- Sortierlogik: inkrementell + lokale Optimierung
- Datenhaltung: 3-Backup-Rotation, DB-Reorder, DB-Vollsync (Add/Remove)
- Security: Pfadvalidierung, Secret-Leak-Vermeidung, redigierte Ausgaben, sichere Defaults

## Teststufen

### 1. Unit Tests
- Camelot/BPM-Scoring korrekt
- Anchor-Schutz bleibt erhalten
- Inkrementelle Inserts/Removes verändern Reihenfolge nur lokal
- Backup-Rotation hält genau 3 Backups

### 2. Integrations-Tests (DB-Fake)
- Playlist-Erkennung aus DB (Name, UUID, Count)
- Reorder-Writeback aktualisiert View-Map/Page konsistent
- Vollsync (Add/Remove) erzeugt korrekte Membership + View
- Integritätsprüfungen schlagen bei Inkonsistenz fehl

### 3. End-to-End lokal (echte DJ Pro Umgebung)
- Dry-Run Batch über alle Playlists
- Selektive Sortierung über Regex-Filter
- Live-Batch mit stop/start und Backup-Erstellung
- Restore von backup-1/2/3 und Sichtprüfung in DJ Pro

### 4. Security & Privacy Tests
- keine Datenordner/DB-Artefakte im Git-Status nach Standardlauf
- Berichte enthalten keine absoluten HOME-Pfade
- CLI lehnt sensible Schlüssel in Kontexten ab
- Vollsync ohne Bestätigungsflag wird geblockt

### 5. ISO25010-Qualitätskriterien
- Functional suitability: alle vorgesehenen Kommandos nutzbar
- Reliability: deterministische Ergebnisse, Rollback bei Fehlern
- Security: sichere Defaults, Datenminimierung, Leak-Schutz
- Maintainability: modulare Dateien, nachvollziehbare Tests
- Usability: konsistente Hilfeausgaben und klare Fehlermeldungen

## Abnahmekriterien (Definition of Done)
1. Build grün
2. Alle Tests grün
3. README vollständig und installierbar dokumentiert
4. Lokale Installation via npm link funktioniert
5. Security-Check: keine persönlichen Daten in versionierten Dateien
