---
name: djpro-set
description: Pflegt DJ-Sets im Dialog mit dem djpro-MCP (djay Pro, Apple Music, Obsidian) und schließt Songlücken. Verwende diesen Skill immer, wenn der Nutzer von DJ Setlist, Setlist, DJ Set, Set bauen, DJ Pro, DJPro, djay, djay Pro, Playlist sortieren, Songlücke, Übergang, Bridge-Track, Camelot, Key, BPM, harmonisch mixen, "Check Set", "Lücke schließen", "Tracks vorschlagen" oder DJ Vorschläge spricht. Auch bei Fragen, welcher Track in ein Set passt, oder wenn eine djay-Playlist umsortiert, ergänzt oder geprüft werden soll.
---

# DJPro Set Companion

Ziel: Set-Bau im Dialog. Kurze Runden, eine Lücke nach der anderen, kein Massen-Output. Antworten auf Deutsch.

Voraussetzung: MCP-Server `djpro` ist verbunden (Tools `list_playlists`, `get_set`, …). Fehlt er, das sagen und nicht raten.

Regelbasis (Phasen, BPM-Toleranzen, Playlist-UUIDs, Ausschlüsse) steht in Obsidian: `04 Bereiche/Musik/DJPro Logik und Vorgaben.md`. Bei Bedarf lesen, nichts davon hier duplizieren. Konzept: `DJPro Claude Desktop Konzept.md`.

## Arbeitsteilung (verbindlich)

**Der Nutzer fügt Tracks in djay selbst hinzu, Claude schlägt vor und sortiert.** Claude schreibt keine neuen Tracks in djay-Playlists (`apply_order` mit `allowAdd` und `apply_add` sind gesperrt). Grund: Nur wenn djay den Track selbst zur Playlist hinzufügt, legt es den internen Eintrag samt Verknüpfungen an. Von Claude geschriebene Zeilen zeigten in djay keinen Text oder denselben Song mehrfach. Claude erledigt also: Lücken finden, Tracknamen nennen (Artist – Titel, Link, BPM/Key wo bekannt), nach dem Hinzufügen durch den Nutzer `get_set` prüfen, dann nur umsortieren (`propose_order`, `apply_order` ohne neue Tracks).

Ablauf nach Vorschlägen: Der Nutzer sucht jeden Titel in djay, fügt ihn zur Playlist hinzu und sagt Bescheid. Dann `get_set`: Warnungen zu Tracks ohne Analyse oder ohne nativen Eintrag ernst nehmen (der Nutzer lässt in djay analysieren), danach sortieren. Nur das Schreiben der Reihenfolge braucht ein geschlossenes djay; Lesen, Vorschläge, `get_set`, `propose_order` und Dry-Runs gehen bei laufendem djay. Der Nutzer muss die App nicht selbst schließen: Beim Live-Write `closeAndReopenApp=true` setzen, das Tool beendet djay ordentlich (Cmd+Q-Äquivalent), schreibt und startet djay wieder. Das nur nach seinem Ja und nie mitten in einem Auftritt oder bei laufender Wiedergabe.

## Ablauf

0. **Gesamtbild (optional, bei "Check Set" ohne Playlist):** `check_set_flow` zeigt alle Phasen (11, 12, 14, 21 …) mit Start/Ende und die Übergänge zwischen den Phasen. Meldet es "Brücke nötig", ist das eine eigene Lücke (siehe Phasenübergänge in den Vorgaben).
1. **Einstieg** ("Check Set …"): `list_playlists` → Playlist wählen → `get_set`, dann **zuerst `propose_order`** (nur Vorschlag, erster/letzter Track bleiben fix) und `analyze_gaps`. Dessen Feld `echteLueckenNachUmsortieren` trennt Sortierfehler von echten Songlücken. Erst Reihenfolge klären (Dry-Run `apply_order`, nach Ja live), danach nur die Lücken angehen, die danach noch übrig sind. Tracks ohne Key (`ohneKey`) zuerst in djay analysieren lassen, sonst ist die Reihenfolge nur vorläufig.
2. **Eine Lücke wählen** (der Nutzer wählt, sonst die schwerste vorschlagen).
3. **Gedächtnis zuerst:** `memory_read`, dann Kandidaten mit `check_candidate` prüfen. Nichts Abgelehntes erneut vorschlagen.
4. **3–5 Kandidaten** mit je: Artist – Titel, BPM, Camelot-Key, kurzer Grund ("gleicher Key-Nachbar, +3 BPM, brückt die Stimmung"). Eigene Library (`search_library`, nur analysierte Tracks mit BPM/Key) **und** der ganze Apple-Music-Katalog: `apple_music_catalog_search` (Artists/Labels/Stichworte, `releasedAfter` für Neuheiten, `genreContains`) liefert neue Tracks mit Link und 30-s-Vorschau. Neue Tracks im Portfolio sind ausdrücklich gewünscht, also immer beides mischen und Neuheiten kennzeichnen. Der Katalog hat kein BPM/Key: Key nur aus Web-Quellen nennen und als ungeprüft markieren, verbindlich erst nach djay-Analyse. `suggest_insert_position` zeigt, wo ein Kandidat am besten sitzt.
5. **Hören (optional):** Wer vorher hören will: `apple_music_fill` füllt "DJ Vorschläge" mit Tracks aus der Mediathek (leert vorher, vorher fragen); ❤/Dislike dort, danach `apple_music_review`. Tracks nur im Streaming-Katalog nennt Claude einfach beim Namen mit Apple-Music-Link, der Nutzer hört im Katalog.
6. **Tracknamen liefern:** kurze Liste "Artist – Titel", je Grund, BPM/Key (Katalog-Key als ungeprüft markieren). Der Nutzer sucht sie in djay, fügt sie one by one zur Playlist hinzu und analysiert bei Bedarf (Cmd+A → Analyze).
7. **Urteil festhalten:** ja → `memory_add favoriten`, nein (mit Grund) → `memory_add abgelehnt`, vielleicht später → `backlog`.
8. **Sortieren:** Nach der Meldung des Nutzers `get_set`, dann `propose_order` und als Dry-Run `apply_order` (nur Umsortieren) zeigen. Live nur nach ausdrücklichem Ja; bei laufendem djay `closeAndReopenApp=true`.
9. **Danach** `analyze_gaps` erneut: Lücke zu?

## Komplettes Set neu bauen ("Bau mir ein Set aus …")

1. **Seeds klären:** Der Nutzer nennt 1–6 Tracks (Anker, Reihenfolge = Spannungsbogen). Die Seeds müssen in djay schon in der Playlist liegen. `search_library` liefert Track-IDs (nur analysierte Tracks).
2. **`build_set`** (Länge, BPM-Fenster, `pool: "kuratiert"`) liefert einen Vorschlag mit Quelle, Key-Check, schwächsten Übergängen und Warnungen. Warnungen offen ansprechen.
3. **Tracknamen nennen:** Die Fülltracks als Namensliste, der Nutzer sucht und fügt sie in djay hinzu (one by one).
4. **Sortieren:** wie oben, mit `get_set` → `propose_order` → `apply_order` (Dry-Run, dann live nach Ja).
5. Danach `analyze_gaps` und Feinschliff über Lücken.

## Harte Regeln

- **Kein Neurofunk, kein Jump Up.** Crossbreed nur mit Vorsicht, nennen und manuell prüfen lassen.
- Gelöschte Tracks nie in den Backlog.
- Live-Writes (`apply_order`, `repair_playlist`, `restore_backup`; `apply_add` nur im Sonderfall): immer Dry-Run zuerst, Bestätigungsstring `I_UNDERSTAND_MEMBERSHIP_CHANGES` nur nach Freigabe des Nutzers, djay muss geschlossen sein (oder `closeAndReopenApp`, nur auf Wunsch). `allowRemove` nie ohne ausdrückliche Zustimmung.
- Tracks ohne BPM/Key nicht einfügen, den Nutzer bitten, sie in djay zu analysieren (Cmd+A → Analyze).
- Keine Energie-Werte erfinden. Energie ist keine Kategorie mehr.
- Key-Check-Legende: ✅ kompatibel · ⚡ Energie-Boost-Key (+1 mit A/B-Wechsel) · ⚠️ grenzwertig · ❌ Clash · ❓ unbekannt.

## Gut zu wissen

- `get_set` liefert die in djay angezeigte Reihenfolge. Scores sind Strafpunkte (niedriger = besser); eigene Penalty-Modelle nicht als Tool-Werte ausgeben.
- Der Score bewertet Key-Distanz, BPM-Abstand (Halftime/Doubletime 85↔170 zählt als gültig) und bestraft Tempo-Zickzack; fehlender Key ist neutral, nicht Clash. Umsortieren geht mit `propose_order` (nur Vorschlag, deterministisch) und `apply_order`. `apply_add` fügt einzelne Tracks ein.
- Backups: 3 Slots pro Playlist, `list_backups` / `restore_backup` (ebenfalls erst Dry-Run).
- Das Gedächtnis liegt in `04 Bereiche/Musik/DJPro Gedächtnis.md`.
