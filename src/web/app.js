const dbPathInput = document.getElementById("dbPath");
const loadBtn = document.getElementById("loadBtn");
const playlistSelect = document.getElementById("playlistSelect");
const dryRunCheckbox = document.getElementById("dryRun");
const stopAppCheckbox = document.getElementById("stopApp");
const startAppCheckbox = document.getElementById("startApp");
const sortBtn = document.getElementById("sortBtn");
const resultPre = document.getElementById("result");

dbPathInput.value = "~/Music/djay/djay Media Library.djayMediaLibrary/MediaLibrary.db";

function setResult(value) {
  resultPre.textContent = typeof value === "string" ? value : JSON.stringify(value, null, 2);
}

function currentSelection() {
  const option = playlistSelect.options[playlistSelect.selectedIndex];
  if (!option) {
    return null;
  }
  return {
    uuid: option.value,
    name: option.dataset.name || option.textContent || "",
  };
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
    if (!res.ok) {
      throw new Error(payload.error || "Playlist-Laden fehlgeschlagen");
    }

    playlistSelect.innerHTML = "";
    for (const p of payload.playlists) {
      const option = document.createElement("option");
      option.value = p.uuid;
      option.dataset.name = p.name;
      option.textContent = `${p.name} (${p.trackCount})`;
      playlistSelect.appendChild(option);
    }

    setResult({ loaded: payload.playlists.length, first: payload.playlists[0] || null });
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
      throw new Error(payload.error || "Sortierung fehlgeschlagen");
    }

    setResult(payload);
  } catch (error) {
    setResult(error instanceof Error ? error.message : String(error));
  }
}

loadBtn.addEventListener("click", () => {
  loadPlaylists();
});

sortBtn.addEventListener("click", () => {
  runSort();
});
