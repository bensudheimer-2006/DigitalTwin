/**
 * Zentrale Konfiguration für Digital Twin & Dashboard ("Messroboter")
 * Gemäß Abschnitt 6, 7.2, 8.1, 9.4 und 9.5 des Datenblatts.
 */

// Broker-URL bestimmen: Standard ws://localhost:9001, überschreibbar per ?broker=ws://192.168.x.x:9001
function ermittleBrokerUrl() {
  if (typeof window !== "undefined") {
    const params = new URLSearchParams(window.location.search);
    const paramBroker = params.get("broker");
    if (paramBroker && paramBroker.trim().length > 0) {
      return paramBroker.trim();
    }
    const host = window.location.hostname;
    if (host && host !== "localhost" && host !== "127.0.0.1") {
      return `ws://${host}:9001`;
    }
  }
  return "ws://localhost:9001";
}

export const BROKER_URL = ermittleBrokerUrl();

// Temperatur-Grenzwerte (Abschnitt 9.5)
export const WARNUNG_C = 60.0;
export const ALARM_C = 70.0;
export const NEUSTART_UNTER_C = 60.0;

// Temperaturmodell & Steuerung (Abschnitt 9.4 & 10.1)
export const T_UMGEBUNG_C = 22.0;
export const SLIDER_MIN_C = 20;
export const SLIDER_MAX_C = 100;
export const FEHLER_AUSLOESEN_C = 75;
export const VERLAUF_FENSTER_S = 60; // 60 Sekunden Verlaufsgrafik im Dashboard
export const MQTT_LOG_LIMIT = 50;    // Letzte 50 MQTT-Nachrichten im Log
export const MESSUNG_HISTORIE_LIMIT = 10; // Letzte 10 Messzyklen in der Tabelle

// Armlängen & Tischgeometrie in Metern (Abschnitt 7.2)
export const L1 = 0.45; // Oberarm
export const L2 = 0.40; // Unterarm
export const L3 = 0.10; // Messtaster
export const TISCH_BREITE_M = 1.20;
export const TISCH_TIEFE_M = 0.80;
export const TISCH_HOEHE_M = 0.75;
export const LEINWAND_DICKE_M = 0.02;

// Messbereich & Toleranzen in Millimetern (Abschnitt 9.1 & 9.2)
export const LEINWAND_MIN_BREITE_MM = 300;
export const LEINWAND_MAX_BREITE_MM = 900;
export const LEINWAND_MIN_HOEHE_MM = 200;
export const LEINWAND_MAX_HOEHE_MM = 700;
export const TOLERANZ_MM = 0.5;
export const MESSRAUSCHEN_SIGMA_MM = 0.05;

// Geschwindigkeit (Abschnitt 6 & 10.1)
export const GESCHWINDIGKEIT_MIN = 0.5;
export const GESCHWINDIGKEIT_MAX = 3.0;
export const GESCHWINDIGKEIT_STANDARD = 1.0;

// Gelenk-Definitionen (Abschnitt 9.4 & 10.3)
export const GELENKE = [
  {
    nr: 1,
    name: "Basis",
    kurzname: "J1_Basis",
    normalbereich: "30–35 °C",
    zielTempNormal: 32.5,
    standardQuelle: "sim"
  },
  {
    nr: 2,
    name: "Schulter",
    kurzname: "J2_Schulter",
    normalbereich: "35–40 °C",
    zielTempNormal: 37.5,
    standardQuelle: "sim"
  },
  {
    nr: 3,
    name: "Ellbogen",
    kurzname: "J3_Ellbogen",
    normalbereich: "40–45 °C",
    zielTempNormal: 42.5,
    standardQuelle: "sim"
  },
  {
    nr: 4,
    name: "Handgelenk / Spitze",
    kurzname: "J4_Handgelenk",
    normalbereich: "45–52 °C",
    zielTempNormal: 48.0,
    standardQuelle: "pico"
  }
];

// Verbindliche MQTT-Topics (Abschnitt 6)
export const TOPICS = {
  PICO_STATUS: "roboter/pico/status",
  TWIN_STATUS: "roboter/twin/status",
  GELENK4_TEMP: "roboter/gelenk4/temperatur",
  GELENK4_TEMP_SET: "roboter/gelenk4/temperatur/set",
  MESSUNG: "roboter/messung",
  POSITION: "roboter/position",
  ZUSTAND: "roboter/zustand",
  ALARM: "roboter/alarm",
  ALARM_QUITTIEREN: "roboter/alarm/quittieren",
  STEUERUNG: "roboter/steuerung",
  BESTELLUNG: "roboter/bestellung",

  /**
   * Gibt das Temperatur-Topic für ein Gelenk (1–4) gemäß Abschnitt 6 zurück:
   * - Gelenk 1–3: "roboter/gelenk/{1-3}/temperatur"
   * - Gelenk 4:   "roboter/gelenk4/temperatur"
   */
  gelenkTemperatur(gelenkNr) {
    if (Number(gelenkNr) === 4) {
      return "roboter/gelenk4/temperatur";
    }
    return `roboter/gelenk/${gelenkNr}/temperatur`;
  },

  /**
   * Gibt das Set-Topic zum manuellen Übersteuern der Temperatur eines Gelenks (1–4) zurück:
   * - Gelenk 1–3: "roboter/gelenk/{1-3}/temperatur/set"
   * - Gelenk 4:   "roboter/gelenk4/temperatur/set"
   */
  gelenkTemperaturSet(gelenkNr) {
    if (Number(gelenkNr) === 4) {
      return "roboter/gelenk4/temperatur/set";
    }
    return `roboter/gelenk/${gelenkNr}/temperatur/set`;
  }
};

export const CONFIG = {
  BROKER_URL,
  WARNUNG_C,
  ALARM_C,
  NEUSTART_UNTER_C,
  T_UMGEBUNG_C,
  SLIDER_MIN_C,
  SLIDER_MAX_C,
  FEHLER_AUSLOESEN_C,
  VERLAUF_FENSTER_S,
  MQTT_LOG_LIMIT,
  MESSUNG_HISTORIE_LIMIT,
  L1,
  L2,
  L3,
  TISCH_BREITE_M,
  TISCH_TIEFE_M,
  TISCH_HOEHE_M,
  LEINWAND_DICKE_M,
  LEINWAND_MIN_BREITE_MM,
  LEINWAND_MAX_BREITE_MM,
  LEINWAND_MIN_HOEHE_MM,
  LEINWAND_MAX_HOEHE_MM,
  TOLERANZ_MM,
  MESSRAUSCHEN_SIGMA_MM,
  GESCHWINDIGKEIT_MIN,
  GESCHWINDIGKEIT_MAX,
  GESCHWINDIGKEIT_STANDARD,
  GELENKE,
  TOPICS
};

export default CONFIG;
