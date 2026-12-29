# Flamingó navi

Játékos minimap valódi navigációval. Nincs build, nincs API-kulcs: statikus fájlok, bármilyen **https** tárhelyen futnak.

- `index.html`, `style.css`, `app.js` – az app
- `vendor/` – MapLibre GL JS 5.24.2 (BSD-3)
- Helyi próba: `python3 -m http.server` a mappában, majd http://localhost:8000

Szolgáltatások: OpenFreeMap (térkép), Photon és Nominatim (keresés), Valhalla és OSRM (útvonal). A keresők és az útvonaltervezők
nyilvános, garancia nélküli szerverek: saját használatra jók, sok felhasználóhoz saját vagy fizetős szerver kell. A címek az `app.js` tetején cserélhetők.
A keresett szöveg, a helyzeted és az úticél ezekhez a szolgáltatásokhoz jut el; más helyre az app nem küld adatot.

A színvilág (nappal, alkony, éjszaka) a Nap valódi állását követi az adott helyen; az `app.js` elején, a `LOOKS` alatt állítható.
