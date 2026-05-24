# Testplan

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
