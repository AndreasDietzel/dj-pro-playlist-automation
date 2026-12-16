#!/bin/zsh
# Kopiert pro Enter den nächsten Suchbegriff aus einer Liste in die Zwischenablage.
# Nutzung: scripts/next-track.sh data/set33-suchliste.txt [ab-Nummer]
# In djay: Suchfeld anklicken, Cmd+V, Treffer zur Playlist hinzufügen, Terminal, Enter.
file="${1:?Liste angeben}"
start="${2:-1}"
total=$(grep -c . "$file")
n=0
while IFS= read -r line || [[ -n "$line" ]]; do
  [[ -z "$line" ]] && continue
  n=$((n+1))
  (( n < start )) && continue
  printf "%s" "$line" | pbcopy
  printf "\n[%d/%d] in Zwischenablage:  %s\n" "$n" "$total" "$line"
  if (( n < total )); then printf "Enter = nächster Track (Strg+C = Ende) "; read -r _ </dev/tty; fi
done < "$file"
printf "\nFertig: alle %d Tracks durch.\n" "$total"
