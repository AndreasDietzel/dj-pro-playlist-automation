const dbPathInput = document.getElementById("dbPath");
const loadBtn = document.getElementById("loadBtn");
const playlistSelect = document.getElementById("playlistSelect");
const dryRunCheckbox = document.getElementById("dryRun");
const stopAppCheckbox = document.getElementById("stopApp");
const startAppCheckbox = document.getElementById("startApp");
const sortBtn = document.getElementById("sortBtn");
const resultPre = document.getElementById("result");
const resultDetails = document.getElementById("resultDetails");
const tracksPanel = document.getElementById("tracksPanel");
const tracksTitle = document.getElementById("tracksTitle");
const tracksMeta = document.getElementById("tracksMeta");
const trackListEl = document.getElementById("trackList");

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
    tracksMeta.innerHTML = `<span class="meta-badge">${tracks.length} Tracks</span>`;
    tracksTitle.textContent = "3. Trackliste";
  }

  trackListEl.innerHTML = "";
  for (let i = 0; i < displayList.length; i++) {
    const track = displayList[i];
    const origIdx = beforePos ? beforePos.get(track.id) : null;
    const delta = (origIdx !== null && origIdx !== undefined) ? origIdx - i : 0;
    const moved = delta !== 0;

    const item = document.createElement("div");
    item.className = "track-item" + (moved ? " moved" : "");

    const num = document.createElement("span");
    num.className = "track-num";
    num.textContent = String(i + 1);

    const info = document.createElement("span");
    info.className = "track-info";
    const artistText = track.artist ? ` — ${track.artist}` : "";
    info.textContent = (track.title ?? "Unknown") + artistText;

    const bpmEl = document.createElement("span");
    bpmEl.className = "track-bpm";
    bpmEl.textContent = track.bpm ? `${track.bpm} BPM` : "";

    const keyEl = document.createElement("span");
    keyEl.className = "track-key";
    keyEl.textContent = track.camelot ?? "";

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

    trackListEl.appendChild(item);
  }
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
        stopAppCheckbox.checked = true;
        startAppCheckbox.checked = true;
        setResult(`⚠️ ${payload.error}\n\n→ „djay stoppen & neustarten" wurde automatisch aktiviert. Bitte nochmals sortieren.`);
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
playlistSelect.addEventListener("change", loadTracks);
