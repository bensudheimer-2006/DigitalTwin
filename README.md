<p align="center">
  <img src="docs/banner.png" alt="Digital Twin – Messroboter" width="100%">
</p>

<h1 align="center">Digital Twin · Messroboter</h1>

<p align="center">
  <strong>Ein digitaler Zwilling für einen 4-achsigen Messroboter, mit Live-Daten über MQTT und echter Hardware im Loop.</strong>
</p>

<p align="center">
  <img alt="JavaScript" src="https://img.shields.io/badge/JavaScript-ES_Modules-f7df1e?logo=javascript&logoColor=black">
  <img alt="Node.js" src="https://img.shields.io/badge/Node.js-Broker-339933?logo=nodedotjs&logoColor=white">
  <img alt="MQTT" src="https://img.shields.io/badge/MQTT-3.1.1-660066?logo=mqtt&logoColor=white">
  <img alt="WebGL2" src="https://img.shields.io/badge/WebGL2-3D-990000?logo=webgl&logoColor=white">
  <img alt="Raspberry Pi Pico W" src="https://img.shields.io/badge/Pico_W-MicroPython-c51a4a?logo=raspberrypi&logoColor=white">
  <img alt="Blender" src="https://img.shields.io/badge/Blender-Modell-e87d0d?logo=blender&logoColor=white">
</p>

---

Ein Roboterarm vermisst Leinwände an vier Eckpunkten und prüft, ob die Maße in der Toleranz liegen. Das Dashboard zeigt das Ganze als 3D-Zwilling im Browser, zusammen mit Messwerten, Gelenktemperaturen und Alarmen.

Ich bin **Ben Sudheimer** und bewerbe mich gerade um eine Ausbildung zum Fachinformatiker. Arbeitserfahrung habe ich noch keine, deshalb baue ich eigene Projekte für meine Bewerbungsmappe. Bei diesem hier wollte ich wissen, wie Software und echte Hardware zusammenspielen. Das Modell habe ich in Blender gebaut, die Daten laufen über MQTT, und ein Raspberry Pi Pico W liefert echte Temperaturwerte für das Handgelenk. Dreht man dort per Taster die Temperatur hoch, piept der Buzzer und der Roboter im Browser fährt in die Parkposition.

<p align="center">
  <img src="docs/dashboard.gif" alt="Digital Twin im Betrieb: Messzyklus, Temperaturalarm an Gelenk 4, Parkposition und Ersatzteil-Panel" width="100%">
</p>

## Funktionen

- **3D-Zwilling** mit inverser Kinematik und drei Kameras: seitlich, an der Messspitze und von oben
- **Messung** von sechs Abständen mit ±0,50 mm Toleranzprüfung, Zählern für i.O. und n.i.O. und einer Historie
- **Temperaturen** aller vier Gelenke mit 60-Sekunden-Verlauf, Warnung ab 60 °C und Alarm ab 70 °C
- **Steuerung:** Start, Pause, neue Leinwand, Geschwindigkeit, Alarm quittieren, Neustart erst unter 60 °C
- **Ersatzteile:** Bei einem Alarm springt das Panel zum betroffenen Gelenk, eine Bestellung geht per MQTT raus
- **MQTT-Log** mit Topic-Filter für die letzten 50 Nachrichten
- **Offline:** Alle Bibliotheken liegen lokal, ein CDN wird nicht gebraucht

## So hängt alles zusammen

```text
 Raspberry Pi Pico W  ── MQTT (TCP 1883) ──►  broker.js  ◄── MQTT (WebSocket 9001) ──  Dashboard im Browser
 Taster, Buzzer,                              MQTT-Broker                               3D-Zwilling, Simulation,
 Temperatur Gelenk 4                          + Webserver (HTTP 8000)                   Messung, Alarme
```

## Starten

Voraussetzung ist [Node.js](https://nodejs.org/). Weitere Pakete braucht es nicht.

```bash
node broker/broker.js
```

Danach im Browser **<http://localhost:8000/dashboard.html>** öffnen.

Läuft der Broker auf einem anderen Rechner, gibt man seine Adresse in der URL mit:
`dashboard.html?broker=ws://<IP>:9001`

## MQTT-Topics

| Topic | Inhalt |
|---|---|
| `roboter/gelenk4/temperatur` | Temperatur des Handgelenks (vom Pico W oder simuliert) |
| `roboter/gelenk4/temperatur/set` | Temperatur vom Dashboard aus setzen |
| `roboter/gelenk/{1-3}/temperatur` | Temperaturen der übrigen Gelenke |
| `roboter/messung` | Ergebnis eines Messzyklus |
| `roboter/position` · `roboter/zustand` | Position und Betriebszustand des Roboters |
| `roboter/alarm` · `roboter/alarm/quittieren` | Alarm und Quittierung |
| `roboter/steuerung` | Start, Pause und weitere Befehle |
| `roboter/bestellung` | Ersatzteilbestellung |
| `roboter/pico/status` · `roboter/twin/status` | Online-Status (Last Will) |

## Aufbau

```text
broker/   MQTT-Broker und Webserver ohne Abhängigkeiten (Node.js)
web/
├── dashboard.html
├── js/       Dashboard, 3D-Szene, inverse Kinematik, Simulation, MQTT-Anbindung
├── vendor/   lokale 3D-Engine, glTF-Loader, OrbitControls, MQTT-Client
├── models/   roboterarm.glb (aus Blender exportiert)
├── data/     Ersatzteile
└── css/
```

Die Firmware für den Pico W ist nicht Teil dieses Repos. Ohne Pico läuft Gelenk 4 einfach simuliert weiter.
