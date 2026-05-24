const dbPathInput = document.getElementById("dbPath");
const loadBtn = document.getElementById("loadBtn");
const playlistSelect = document.getElementById("playlistSelect");
const dryRunCheckbox = document.getElementById("dryRun");
const stopAppCheckbox = document.getElementById("stopApp");
const startAppCheckbox = document.getElementById("startApp");
const sortBtn = document.getElementById("sortBtn");
const saveManualBtn = document.getElementById("saveManualBtn");
const tracksFooter = document.getElementById("tracksFooter");
const trackAnalysisEl = document.getElementById("trackAnalysis");
const resultPre = document.getElementById("result");
const resultDetails = document.getElementById("resultDetails");
const tracksPanel = document.getElementById("tracksPanel");
const tracksTitle = document.getElementById("tracksTitle");
const tracksMeta = document.getElementById("tracksMeta");
const trackListEl = document.getElementById("trackList");
const djayWaitBanner = document.getElementById("djayWaitBanner");
const djayWaitMsg = document.getElementById("djayWaitMsg");
const djayWaitCancel = document.getElementById("djayWaitCancel");

// Camelot wheel → musical key (standard notation)
const CAMELOT_KEYS = {
  "1A": "Am",  "1B": "C",
  "2A": "Em",  "2B": "G",
  "3A": "Bm",  "3B": "D",
  "4A": "F#m", "4B": "A",
  "5A": "C#m", "5B": "E",
  "6A": "G#m", "6B": "B",
  "7A": "Ebm", "7B": "F#",
  "8A": "Bbm", "8B": "Db",
  "9A": "Fm",  "9B": "Ab",
  "10A": "Cm", "10B": "Eb",
  "11A": "Gm", "11B": "Bb",
  "12A": "Dm", "12B": "F",
};

function camelotToKey(camelot) {
  if (!camelot) return "";
  return CAMELOT_KEYS[camelot.toUpperCase()] ?? "";
}

// ── Transition-Analyse ────────────────────────────────────────────────────────
const HARD_TRANSITION_THRESHOLD = 7.0; // Penalty-Score ab dem eine Transition als schwierig gilt

function camelotDistanceJS(a, b) {
  if (!a || !b) return 4;
  const ca = a.trim().toUpperCase();
  const cb = b.trim().toUpperCase();
  const aNum = parseInt(ca.slice(0, -1), 10);
  const bNum = parseInt(cb.slice(0, -1), 10);
  const aKey = ca.slice(-1);
  const bKey = cb.slice(-1);
  if (isNaN(aNum) || isNaN(bNum)) return 4;
  const circular = Math.min(Math.abs(aNum - bNum), 12 - Math.abs(aNum - bNum));
  if (aNum === bNum && aKey === bKey) return 0;
  if (circular === 1 && aKey === bKey) return 1;
  if (aNum === bNum && aKey !== bKey) return 1;
  if (circular === 1 && aKey !== bKey) return 2;
  return circular + (aKey === bKey ? 0 : 1) + 1;
}

function transitionPenalty(a, b) {
  if (!a || !b || !a.camelot || !b.camelot || !a.bpm || !b.bpm) return null;
  const keyPenalty = camelotDistanceJS(a.camelot, b.camelot) * 2;
  const bpmPenalty = Math.min(Math.abs(a.bpm - b.bpm) * 0.25, 8);
  return keyPenalty + bpmPenalty;
}

function isUnanalyzed(track) {
  return !track.camelot || !track.bpm || track.bpm === 0;
}

// Findet Camelot-Keys, die als Brücke zwischen zwei Keys dienen können
function bridgeKeys(camelotA, camelotB, count = 5) {
  if (!camelotA || !camelotB) return [];
  const cA = camelotA.toUpperCase();
  const cB = camelotB.toUpperCase();
  const candidates = [];
  for (let num = 1; num <= 12; num++) {
    for (const letter of ['A', 'B']) {
      const k = `${num}${letter}`;
      if (k === cA || k === cB) continue; // nicht die Tracks selbst empfehlen
      const dA = camelotDistanceJS(cA, k);
      const dB = camelotDistanceJS(cB, k);
      candidates.push({ key: k, maxDist: Math.max(dA, dB), totalDist: dA + dB });
    }
  }
  candidates.sort((a, b) => a.totalDist - b.totalDist || a.maxDist - b.maxDist);
  return candidates.slice(0, count);
}

// tracks currently displayed (for manual reorder)
let currentTracks = [];
let manuallyReordered = false;
let dragSrcEl = null;

// djay polling state
let djayPollTimer = null;
let djayRetryFn = null;

function startDjayWait(retryFn) {
  djayRetryFn = retryFn;
  if (djayPollTimer) clearInterval(djayPollTimer);
  djayWaitBanner.hidden = false;
  djayWaitMsg.textContent = retryFn
    ? "djay Pro läuft noch — bitte manuell beenden. Speicherung startet automatisch …"
    : "djay Pro läuft gerade — zum Sortieren und Speichern bitte beenden.";
  djayPollTimer = setInterval(async () => {
    try {
      const res = await fetch("/api/app-status");
      const { running } = await res.json();
      if (!running) {
        stopDjayWait();
        if (djayRetryFn) {
          djayWaitBanner.hidden = false;
          djayWaitMsg.textContent = "djay Pro beendet — speichere jetzt …";
          await djayRetryFn();
          djayWaitBanner.hidden = true;
        }
      }
    } catch { /* Netzwerkfehler, nächstes Intervall */ }
  }, 2000);
}

function stopDjayWait() {
  if (djayPollTimer) { clearInterval(djayPollTimer); djayPollTimer = null; }
  djayWaitBanner.hidden = true;
  djayRetryFn = null;
}

djayWaitCancel.addEventListener("click", stopDjayWait);

dbPathInput.value = "~/Music/djay/djay Media Library.djayMediaLibrary/MediaLibrary.db";

function setResult(value) {
  resultPre.textContent = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  resultDetails.open = true;
}

function currentSelection() {
  const option = playlistSelect.options[playlistSelect.selectedIndex];
  if (!option) return null;
  return { uuid: option.value, name: option.dataset.name || option.textContent || "" };
}

function renderTrackList(tracks, afterTracks) {
  tracksPanel.hidden = false;

  // ── Duplikate entfernen (nach ID, dann nach Titel+Artist) ───────────────────
  let dedupedTracks = tracks;
  let removedCount = 0;
  if (tracks && tracks.length > 0) {
    const seenIds = new Set();
    const seenTitleArtist = new Set();
    dedupedTracks = tracks.filter(t => {
      if (seenIds.has(t.id)) return false;
      seenIds.add(t.id);
      // Zweite Prüfung: gleicher Titel + gleicher Artist → Duplikat
      const key = `${(t.title ?? "").toLowerCase().trim()}|||${(t.artist ?? "").toLowerCase().trim()}`;
      if (key !== "|||" && seenTitleArtist.has(key)) return false;
      seenTitleArtist.add(key);
      return true;
    });
    removedCount = tracks.length - dedupedTracks.length;
  }
  tracks = dedupedTracks;

  if (!tracks || tracks.length === 0) {
    tracksTitle.textContent = "3. Trackliste";
    tracksMeta.innerHTML = `<span class="meta-badge warn">Playlist leer</span>`;
    trackListEl.innerHTML = `<p class="empty-hint">Diese Playlist enthält noch keine Tracks in djay.</p>`;
    sortBtn.disabled = true;
    sortBtn.title = "Playlist ist leer";
    return;
  }

  sortBtn.disabled = false;
  sortBtn.title = "";

  tracksPanel.hidden = false;
  const displayList = afterTracks ?? tracks;
  const beforePos = afterTracks ? new Map(tracks.map((t, i) => [t.id, i])) : null;

  if (afterTracks) {
    const movedCount = displayList.filter((t, i) => {
      const orig = beforePos.get(t.id);
      return orig !== undefined && orig !== i;
    }).length;
    tracksMeta.innerHTML = movedCount > 0
      ? `<span class="meta-badge moved">${movedCount} Tracks bewegt</span>`
      : `<span class="meta-badge ok">Bereits optimal</span>`;
    tracksTitle.textContent = "3. Trackliste — Nach Sortierung";
  } else {
    const dupBadge = removedCount > 0
      ? `<span class="meta-badge warn">${removedCount} Doppler entfernt</span>`
      : "";
    tracksMeta.innerHTML = `<span class="meta-badge">${tracks.length} Tracks</span>${dupBadge}`;
    tracksTitle.textContent = "3. Trackliste";
  }

  // Store current order for manual save
  manuallyReordered = false;
  currentTracks = displayList.map(t => ({ id: t.id }));

  trackListEl.innerHTML = "";
  trackAnalysisEl.hidden = true;
  trackAnalysisEl.innerHTML = "";

  // Vorberechnen: Penalty für jede Transition i→i+1
  const penalties = displayList.map((track, i) => {
    if (i === displayList.length - 1) return null;
    return transitionPenalty(track, displayList[i + 1]);
  });

  const hardTransitions = []; // { index, fromTrack, toTrack, penalty }

  for (let i = 0; i < displayList.length; i++) {
    const track = displayList[i];
    const origIdx = beforePos ? beforePos.get(track.id) : null;
    const delta = (origIdx !== null && origIdx !== undefined) ? origIdx - i : 0;
    const moved = delta !== 0;
    const unanalyzed = isUnanalyzed(track);
    const penalty = penalties[i];
    const hardNext = !unanalyzed && penalty !== null && penalty >= HARD_TRANSITION_THRESHOLD;

    if (hardNext) hardTransitions.push({ index: i, fromTrack: track, toTrack: displayList[i + 1], penalty });

    const item = document.createElement("div");
    let cls = "track-item";
    if (moved) cls += " moved";
    if (unanalyzed) cls += " unanalyzed";
    else if (hardNext) cls += " hard-next";
    item.className = cls;
    item.draggable = true;
    item.dataset.id = track.id;

    const handle = document.createElement("span");
    handle.className = "drag-handle";
    handle.textContent = "⠿";
    handle.setAttribute("aria-hidden", "true");

    const num = document.createElement("span");
    num.className = "track-num";
    num.textContent = String(i + 1);

    const info = document.createElement("span");
    info.className = "track-info";
    const artistText = track.artist ? ` — ${track.artist}` : "";
    info.textContent = (track.title ?? "Unknown") + artistText;

    const bpmEl = document.createElement("span");
    bpmEl.className = "track-bpm";
    bpmEl.textContent = track.bpm ? `${track.bpm} BPM` : "– BPM";

    const keyEl = document.createElement("span");
    keyEl.className = "track-key";
    const musicalKey = camelotToKey(track.camelot);
    if (musicalKey && track.camelot) {
      const keyName = document.createElement("span");
      keyName.className = "track-key-name";
      keyName.textContent = musicalKey;
      const keyCam = document.createElement("span");
      keyCam.className = "track-key-cam";
      keyCam.textContent = track.camelot.toUpperCase();
      keyEl.appendChild(keyName);
      keyEl.appendChild(keyCam);
    } else {
      keyEl.textContent = "–";
    }

    item.appendChild(handle);
    item.appendChild(num);
    item.appendChild(info);
    item.appendChild(bpmEl);
    item.appendChild(keyEl);

    if (afterTracks) {
      const badge = document.createElement("span");
      if (moved) {
        badge.className = `badge-move ${delta > 0 ? "up" : "down"}`;
        badge.textContent = delta > 0 ? `↑${delta}` : `↓${Math.abs(delta)}`;
      } else {
        badge.className = "badge-move same";
        badge.textContent = "—";
      }
      item.appendChild(badge);
    }

    // Drag-and-drop handlers
    item.addEventListener("dragstart", (e) => {
      dragSrcEl = item;
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", item.dataset.id);
      setTimeout(() => item.classList.add("dragging"), 0);
    });
    item.addEventListener("dragend", () => {
      item.classList.remove("dragging");
      trackListEl.querySelectorAll(".track-item").forEach(el => el.classList.remove("drag-over-top", "drag-over-bottom"));
    });
    item.addEventListener("dragover", (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      if (dragSrcEl === item) return;
      const rect = item.getBoundingClientRect();
      const isTop = e.clientY < rect.top + rect.height / 2;
      item.classList.toggle("drag-over-top", isTop);
      item.classList.toggle("drag-over-bottom", !isTop);
    });
    item.addEventListener("dragleave", () => {
      item.classList.remove("drag-over-top", "drag-over-bottom");
    });
    item.addEventListener("drop", (e) => {
      e.preventDefault();
      item.classList.remove("drag-over-top", "drag-over-bottom");
      if (!dragSrcEl || dragSrcEl === item) return;
      const rect = item.getBoundingClientRect();
      if (e.clientY < rect.top + rect.height / 2) {
        trackListEl.insertBefore(dragSrcEl, item);
      } else {
        trackListEl.insertBefore(dragSrcEl, item.nextSibling);
      }
      afterDropRenumber();
    });

    trackListEl.appendChild(item);

    // Übergangs-Gap nach diesem Track (falls hard transition i→i+1)
    if (hardNext) {
      trackListEl.appendChild(makeTransitionGap(track, displayList[i + 1], penalty));
    }
  }

  // ── Legende & Brücken-Panel ──────────────────────────────────────────────
  const hasUnanalyzed = displayList.some(isUnanalyzed);
  if (hasUnanalyzed || hardTransitions.length > 0) {
    trackAnalysisEl.hidden = false;
    // Legende
    const legend = document.createElement("div");
    legend.className = "track-legend";
    legend.innerHTML = [
      "<span class='legend-title'>Legende:</span>",
      hasUnanalyzed ? "<span class='legend-item'><span class='legend-dot dot-red'></span>Noch nicht in djay analysiert (kein BPM / keine Tonart)</span>" : "",
      hardTransitions.length > 0 ? "<span class='legend-item'><span class='legend-dot dot-yellow'></span>Schwieriger Übergang — ⚠ = Brückentrack empfohlen</span>" : "",
    ].filter(Boolean).join("");
    trackAnalysisEl.appendChild(legend);

    // Brücken-Empfehlungen
    if (hardTransitions.length > 0) {
      const bridgeSection = document.createElement("div");
      bridgeSection.className = "bridge-section";
      const heading = document.createElement("div");
      heading.className = "bridge-heading";
      heading.innerHTML = `<span class="bridge-heading-icon">↯</span> ${hardTransitions.length} schwierige ${hardTransitions.length === 1 ? "Transition" : "Transitionen"} — Brückentrack empfohlen`;
      bridgeSection.appendChild(heading);

      hardTransitions.forEach((ht, idx) => {
        const a = ht.fromTrack;
        const b = ht.toTrack;
        const bridges = bridgeKeys(a.camelot, b.camelot, 5);
        const bpmMin = Math.min(a.bpm || 0, b.bpm || 0);
        const bpmMax = Math.max(a.bpm || 0, b.bpm || 0);
        const bpmLabel = bpmMin && bpmMax ? (bpmMin === bpmMax ? `${bpmMin} BPM` : `${bpmMin}–${bpmMax} BPM`) : "";

        const difficulty = ht.penalty >= 14 ? { label: "Sehr schwer", cls: "diff-hard" }
          : ht.penalty >= 10 ? { label: "Schwer", cls: "diff-medium" }
          : { label: "Mittel", cls: "diff-easy" };

        const bridgeKeyLabels = bridges.map(bk => {
          const name = camelotToKey(bk.key);
          return `<span class="bridge-key" title="Camelot: ${bk.key}">${name || bk.key}</span>`;
        }).join("");

        const card = document.createElement("div");
        card.className = "bridge-card";
        card.innerHTML = `
          <div class="bridge-card-header">
            <span class="bridge-num">#${idx + 1}</span>
            <span class="bridge-card-title">Brückentrack zwischen:</span>
            <span class="bridge-difficulty ${difficulty.cls}">${difficulty.label}</span>
          </div>
          <div class="bridge-card-tracks">
            <span class="bridge-from" title="${a.title ?? ""}">„${a.title ?? "?"}"</span>
            <span class="bridge-arrow">→</span>
            <span class="bridge-to" title="${b.title ?? ""}">„${b.title ?? "?"}"</span>
          </div>
          <div class="bridge-card-hint">
            ${bpmLabel ? `<span class="bridge-hint-label">Tempo:</span><span class="bridge-bpm">~${bpmLabel}</span><span class="bridge-sep">·</span>` : ""}
            <span class="bridge-hint-label">Passende Tonarten:</span>
            ${bridgeKeyLabels}
          </div>
        `;
        bridgeSection.appendChild(card);
      });
      trackAnalysisEl.appendChild(bridgeSection);
    }
  }

  tracksFooter.hidden = false;
}

function makeTransitionGap(fromTrack, toTrack, penalty) {
  const gap = document.createElement("div");
  gap.className = "transition-gap";
  const bridges = bridgeKeys(fromTrack.camelot, toTrack.camelot, 4);
  const bpmA = fromTrack.bpm || 0;
  const bpmB = toTrack.bpm || 0;
  const bpmHint = bpmA && bpmB ? `~${Math.min(bpmA, bpmB)}–${Math.max(bpmA, bpmB)} BPM` : "";
  const keyHint = bridges.map(bk => camelotToKey(bk.key) || bk.key).join(" · ");
  const hintParts = [bpmHint, keyHint].filter(Boolean);
  gap.innerHTML = `<span class="gap-icon">⚠</span><span class="gap-label">Brückentrack einfügen</span>${hintParts.length ? `<span class="gap-sep">·</span><span class="gap-hint">${hintParts.join(" · ")}</span>` : ""}`;
  return gap;
}

function afterDropRenumber() {
  manuallyReordered = true;
  const items = Array.from(trackListEl.querySelectorAll(".track-item"));
  currentTracks = items.map(el => ({ id: el.dataset.id }));
  items.forEach((el, i) => {
    const numEl = el.querySelector(".track-num");
    if (numEl) numEl.textContent = String(i + 1);
  });
  tracksMeta.innerHTML = `<span class="meta-badge warn">Reihenfolge geändert – nicht gespeichert</span>`;
}

async function saveManualOrder() {
  const dbPath = dbPathInput.value.trim();
  const selected = currentSelection();
  if (!dbPath || !selected || currentTracks.length === 0) return;

  const trackIds = currentTracks.map(t => t.id);
  const body = {
    dbPath,
    playlistUuid: selected.uuid,
    trackIds,
    dryRun: dryRunCheckbox.checked,
    stopApp: stopAppCheckbox.checked,
    startApp: startAppCheckbox.checked,
  };

  setResult("Speichere manuelle Reihenfolge...");
  try {
    const res = await fetch("/api/apply-order", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const payload = await res.json();
    if (!res.ok) {
      if (payload.djayRunning) {
        setResult(`⚠️ djay Pro läuft — bitte manuell beenden.`);
        startDjayWait(saveManualOrder);
      } else {
        throw new Error(payload.error || "Speichern fehlgeschlagen");
      }
      return;
    }
    manuallyReordered = false;
    tracksMeta.innerHTML = payload.dryRun
      ? `<span class="meta-badge ok">Dry-Run – so würde gespeichert werden</span>`
      : `<span class="meta-badge ok">Reihenfolge gespeichert ✓</span>`;
    const { trackIds: _ids, ...summary } = payload;
    setResult(summary);
  } catch (error) {
    setResult(error instanceof Error ? error.message : String(error));
  }
}

async function checkDjayStatus() {
  if (djayPollTimer) return; // bereits am Pollen
  try {
    const res = await fetch("/api/app-status");
    const { running } = await res.json();
    if (running) startDjayWait(null);
  } catch { /* ignorieren */ }
}

async function loadTracks() {
  const dbPath = dbPathInput.value.trim();
  const sel = currentSelection();
  if (!dbPath || !sel) return;

  sortBtn.disabled = false;
  sortBtn.title = "";
  try {
    const res = await fetch(`/api/tracks?dbPath=${encodeURIComponent(dbPath)}&playlistUuid=${encodeURIComponent(sel.uuid)}`);
    const payload = await res.json();
    if (!res.ok) throw new Error(payload.error);
    renderTrackList(payload.tracks);
    await checkDjayStatus();
  } catch {
    tracksPanel.hidden = true;
  }
}

async function loadPlaylists() {
  const dbPath = dbPathInput.value.trim();
  if (!dbPath) {
    setResult("Bitte zuerst einen DB-Pfad eingeben.");
    return;
  }

  setResult("Lade Playlists...");
  try {
    const res = await fetch(`/api/playlists?dbPath=${encodeURIComponent(dbPath)}`);
    const payload = await res.json();
    if (!res.ok) throw new Error(payload.error || "Playlist-Laden fehlgeschlagen");

    playlistSelect.innerHTML = "";
    for (const p of payload.playlists) {
      const option = document.createElement("option");
      option.value = p.uuid;
      option.dataset.name = p.name;
      option.textContent = `${p.name} (${p.trackCount})`;
      playlistSelect.appendChild(option);
    }

    setResult({ loaded: payload.playlists.length, first: payload.playlists[0] || null });
    await loadTracks();
  } catch (error) {
    setResult(error instanceof Error ? error.message : String(error));
  }
}

async function runSort() {
  const dbPath = dbPathInput.value.trim();
  const selected = currentSelection();
  if (!dbPath || !selected) {
    setResult("Bitte DB laden und eine Playlist auswählen.");
    return;
  }

  const body = {
    dbPath,
    playlistUuid: selected.uuid,
    dryRun: dryRunCheckbox.checked,
    stopApp: stopAppCheckbox.checked,
    startApp: startAppCheckbox.checked,
    // Always send current displayed order so the optimizer starts from it
    // (preserves manual drag-and-drop positioning, especially first/last tracks)
    trackIds: currentTracks.map(t => t.id),
  };

  setResult("Sortierung läuft...");
  try {
    const res = await fetch("/api/sort", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

    const payload = await res.json();

    if (!res.ok) {
      if (payload.djayRunning) {
        setResult(`⚠️ djay Pro läuft — bitte manuell beenden.`);
        startDjayWait(runSort);
      } else {
        throw new Error(payload.error || "Sortierung fehlgeschlagen");
      }
      return;
    }

    if (payload.before && payload.after) {
      renderTrackList(payload.before, payload.after);
    }

    const { before, after, ...summary } = payload;
    setResult(summary);
  } catch (error) {
    setResult(error instanceof Error ? error.message : String(error));
  }
}

loadBtn.addEventListener("click", loadPlaylists);
sortBtn.addEventListener("click", runSort);
saveManualBtn.addEventListener("click", saveManualOrder);
playlistSelect.addEventListener("change", loadTracks);
