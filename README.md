# Arbeitszeit – Android-App mit Excel-Monatsexport

**Paket:** de.arbeitszeit.app · Version 1.0 · minSdk 24 / targetSdk 34 · keine Berechtigungen

Die Quellen wurden aus der ursprünglichen APK rekonstruiert und um Wochenbericht,
Abwesenheiten (Urlaub/Krank) und einen Export in eine Excel-Jahresdatei erweitert.

## Aufbau
- Schlanker Java-Wrapper: eine `MainActivity` mit `WebView`, die `assets/index.html` über
  `androidx.webkit.WebViewAssetLoader` unter `https://appassets.androidplatform.net/` lädt.
- JS-Brücke `window.Android`:
  - `saveFile(name, mime, text)` – Textdatei (CSV/JSON) nach „Downloads“
  - `saveBase64(name, mime, b64)` – Binärdatei (z. B. .xlsx) nach „Downloads“
  - `toast(msg)` – Android-Toast
- Daten liegen in `localStorage["arbeitszeit.v1"]` (Einträge, laufende Zeit, Abwesenheiten, Einstellungen).

## Web-App (`app/src/main/assets/`)
- `index.html`, `app.js`, `style.css` – Stempeln, Einträge, Bericht, Optionen.
- `xlsx-monat.js` – trägt einen Monat in eine vorhandene Excel-Jahresdatei ein
  (Spalte C Beginn, D/E Pause, F Ende, H Soll falls leer, K Notiz; Abwesenheiten als Text über C:J).
  Formeln, Formate und Diagramme der Vorlage bleiben erhalten, Excel rechnet beim Öffnen neu.
- `vendor/fflate.js` – ZIP-Bibliothek (fflate 0.8.2, MIT).

## Bauen
**Android Studio/Gradle:** Projekt öffnen (der Gradle-Wrapper wird erzeugt) und `assembleRelease` bauen,
anschließend mit eigenem Schlüssel signieren.

**Ohne Gradle (`tools/buildapk.py`):** ersetzt Dateien in einer vorhandenen APK, setzt `debuggable=false`,
richtet die ZIP-Einträge aus und signiert mit v1 + v2:

```
python3 tools/buildapk.py basis.apk ausgabe.apk schluessel.p12 PASSWORT ersatz-ordner/
```

Benötigt Python 3 mit `cryptography`.

## Nicht im Repository
Schlüssel (`*.p12`, `*.keystore`), Passwörter, APKs und Excel-/JSON-Dateien mit persönlichen
Daten sind per `.gitignore` ausgeschlossen.

## Hinweis
`MainActivity.java` ist aus der DEX-Datei nachgebaut (funktional gleich, nicht byte-identisch);
die Version von `androidx.webkit` ist geschätzt.
