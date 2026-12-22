import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { getTerrains, getTrace } from "../api";
import { nombre } from "../carnet";
import Profil, { profil } from "./ProfilAltitude";
import { Segmente } from "./ui";

const ALTITUDE = "#30B0C7"; // couleur de l'altitude dans les courbes de la fiche
const PIED = /course|trail|marche|rando/;
const TYPES_TERRAIN = { sentier: "sentier", chemin: "chemin", bitume: "route" };

// maplibre 6 (ESM) : le worker est un fichier à part, à servir depuis nos propres assets
export async function chargerMaplibre() {
  const [maplibregl, { default: worker }] = await Promise.all([
    import("maplibre-gl"),
    import("maplibre-gl/dist/maplibre-gl-worker.mjs?url"),
    import("maplibre-gl/dist/maplibre-gl.css"),
  ]);
  maplibregl.setWorkerUrl(worker);
  return maplibregl;
}

// Fonds gratuits, sans clé : plan OSM, imagerie Esri, relief AWS (Terrarium) pour la 3D.
export const STYLE = {
  version: 8,
  sources: {
    plan: {
      type: "raster", tileSize: 256, maxzoom: 19,
      tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
      attribution: "© OpenStreetMap",
    },
    satellite: {
      type: "raster", tileSize: 256, maxzoom: 19,
      tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"],
      attribution: "Esri, Maxar, Earthstar Geographics",
    },
    relief: {
      type: "raster-dem", tileSize: 256, maxzoom: 15, encoding: "terrarium",
      tiles: ["https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"],
    },
  },
  layers: [
    { id: "plan", type: "raster", source: "plan" },
    { id: "satellite", type: "raster", source: "satellite", layout: { visibility: "none" } },
  ],
};

// Limites administratives et noms de lieux par-dessus les fonds : tuiles vectorielles OpenFreeMap
// (sans clé, schéma OpenMapTiles). Chaque niveau apparaît au zoom où les tuiles le fournissent, puis
// reste visible en zoomant : pays partout, régions dès le zoom 5, départements dès le 9, communes dès
// le 11. Les traits passent sous les tracés (avant la couche `avant`), les noms au-dessus de tout.
const POLICES = "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf";
// [couche, niveaux administratifs, zoom d'apparition, opacité, largeurs (zoom d'apparition, 14, 17), tirets]
// Une limite partagée porte le niveau le plus haut : le contour d'une commune en bord de département
// est tracé comme une limite de département
const NIVEAUX = [
  ["limites-communes", 7, 8, 11, 0.85, [0.9, 1.5, 2], [2.5, 2.5]],
  ["limites-departements", 5, 6, 9, 0.92, [1.2, 2, 2.6], [6, 3]],
  ["limites-regions", 3, 4, 5, 0.96, [1.4, 2.6, 3.2], [9, 3, 1.5, 3]],
  ["limites-pays", 0, 2, 0, 1, [1.5, 3.4, 4], null],
];
// Chaque niveau s'affirme en un demi-zoom au lieu de surgir d'un coup
const fondu = (zoom, max) => (zoom ? ["interpolate", ["linear"], ["zoom"], zoom, max * 0.6, zoom + 0.5, max] : max);
export function ajouterLimites(m, avant) {
  m.setGlyphs(POLICES);
  m.addSource("limites", { type: "vector", url: "https://tiles.openfreemap.org/planet", attribution: "© OpenMapTiles © OpenStreetMap" });
  const niveau = ["get", "admin_level"];
  const terre = ["!=", ["get", "maritime"], 1];
  const largeur = (zoom, facteur, ajout, [loin, pres, tout_pres]) =>
    ["interpolate", ["linear"], ["zoom"], Math.max(zoom, 3), loin * facteur + ajout, 14, pres * facteur + ajout, 17, tout_pres * facteur + ajout];
  // Halos sombres et flous d'abord, sous tous les traits : ils restent lisibles sur l'imagerie claire comme sombre
  for (const halo of [true, false]) {
    for (const [id, de, jusqua, zoom, opacite, largeurs, tirets] of NIVEAUX) {
      m.addLayer({ id: halo ? `${id}-halo` : id, type: "line", source: "limites", "source-layer": "boundary", minzoom: zoom,
        layout: { "line-join": "round", "line-cap": halo || !tirets ? "round" : "butt" },
        filter: ["all", terre, [">=", niveau, de], ["<=", niveau, jusqua]],
        paint: halo
          ? { "line-color": "#0b1220", "line-opacity": fondu(zoom, 0.5), "line-blur": 2, "line-width": largeur(zoom, 1.4, 2.4, largeurs) }
          : { "line-color": "#fff", "line-opacity": fondu(zoom, opacite), ...(tirets ? { "line-dasharray": tirets } : {}),
            "line-width": largeur(zoom, 1, 0, largeurs) } }, avant);
    }
  }
  // Noms, en français quand il existe : régions (zooms 5 à 10), puis villes, puis pays (jusqu'au zoom 8),
  // les derniers ajoutés gardant la place en cas de chevauchement
  const classe = ["get", "class"];
  const nom = ["coalesce", ["get", "name:fr"], ["get", "name"]];
  const texte = { "text-color": "#fff", "text-halo-color": "rgba(11,18,32,0.85)", "text-halo-width": 1.5, "text-halo-blur": 0.5 };
  m.addLayer({ id: "limites-noms-regions", type: "symbol", source: "limites", "source-layer": "place", minzoom: 5, maxzoom: 10,
    filter: ["==", classe, "state"],
    layout: { "text-field": nom, "text-font": ["Noto Sans Regular"], "text-transform": "uppercase", "text-letter-spacing": 0.14,
      "text-max-width": 7, "text-padding": 10, "text-size": ["interpolate", ["linear"], ["zoom"], 5, 9.5, 9, 13] },
    paint: { ...texte, "text-opacity": ["interpolate", ["linear"], ["zoom"], 5, 0, 5.5, 0.9, 9.3, 0.9, 10, 0] } });
  // Grandes villes d'abord (rang OpenMapTiles), toutes les villes au zoom 8, les bourgs au 10, les villages au 11
  const rang = ["coalesce", ["get", "rank"], 50];
  m.addLayer({ id: "limites-noms", type: "symbol", source: "limites", "source-layer": "place", minzoom: 3,
    filter: ["any",
      ["all", ["==", classe, "city"], ["<=", rang, ["step", ["zoom"], 2, 4, 3, 5, 4, 6, 6, 7, 7, 8, 99]]],
      ["all", ["==", classe, "town"], [">=", ["zoom"], 10]],
      ["all", ["==", classe, "village"], [">=", ["zoom"], 11]]],
    layout: {
      "text-field": nom, "text-max-width": 8, "text-padding": 6,
      "text-font": ["match", classe, "village", ["literal", ["Noto Sans Regular"]], ["literal", ["Noto Sans Bold"]]],
      "text-size": ["interpolate", ["linear"], ["zoom"], 3, 11, 8, ["match", classe, "city", 13.5, 11], 14, ["match", classe, "city", 19, "town", 15, 13]],
      "symbol-sort-key": ["+", ["match", classe, "city", 0, "town", 100, 200], rang],
    },
    paint: texte });
  m.addLayer({ id: "limites-noms-pays", type: "symbol", source: "limites", "source-layer": "place", maxzoom: 8,
    // Les micro-États et dépendances (rang élevé) attendent qu'on s'approche
    filter: ["all", ["==", classe, "country"], ["<=", rang, ["step", ["zoom"], 2, 5, 3, 6, 99]]],
    layout: { "text-field": nom, "text-font": ["Noto Sans Bold"], "text-transform": "uppercase", "text-letter-spacing": 0.18,
      "text-max-width": 7, "text-padding": 8, "symbol-sort-key": rang,
      "text-size": ["interpolate", ["linear"], ["zoom"], 2, ["match", rang, 1, 11, 2, 10, 9], 6, ["match", rang, 1, 17, 2, 15, 11.5]] },
    paint: { ...texte, "text-opacity": ["interpolate", ["linear"], ["zoom"], 7, 1, 8, 0] } });
}
// Sur l'imagerie : traits blancs sur halo sombre, et noms. Sur un plan, le fond porte déjà les noms :
// seules les limites restent, en violet (comme sur les cartes papier), sans halo
export function fondLimites(m, satellite) {
  if (!m.getLayer("limites-noms")) return;
  for (const id of ["limites-noms-regions", "limites-noms", "limites-noms-pays", ...NIVEAUX.map(([n]) => `${n}-halo`)]) {
    m.setLayoutProperty(id, "visibility", satellite ? "visible" : "none");
  }
  for (const [id, , , zoom, opacite] of NIVEAUX) {
    m.setPaintProperty(id, "line-color", satellite ? "#fff" : "#8E24AA");
    m.setPaintProperty(id, "line-opacity", fondu(zoom, satellite ? opacite : opacite * 0.75));
  }
}

// Boutons pour tourner la carte : plus simple que le geste à deux doigts ou le clic droit,
// plus un bouton « Recentrer » (s'il est fourni) qui garde l'angle et l'inclinaison
const FLECHE = (sens) => `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="margin:auto${sens > 0 ? ";transform:scaleX(-1)" : ""}"><path d="M4 12a8 8 0 1 0 2.6-5.9"/><path d="M4 3v4.5h4.5"/></svg>`;
const CADRE = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="margin:auto"><path d="M4 9V5a1 1 0 0 1 1-1h4M15 4h4a1 1 0 0 1 1 1v4M20 15v4a1 1 0 0 1-1 1h-4M9 20H5a1 1 0 0 1-1-1v-4"/><circle cx="12" cy="12" r="2.5"/></svg>`;
export function controleRotation(auDebut, recentrer) {
  let boite, cible = null;
  return {
    onAdd(m) {
      boite = document.createElement("div");
      boite.className = "maplibregl-ctrl maplibregl-ctrl-group";
      for (const [sens, titre] of [[-1, "Tourner la carte à gauche"], [1, "Tourner la carte à droite"]]) {
        const b = document.createElement("button");
        b.type = "button"; b.title = titre; b.setAttribute("aria-label", titre);
        b.style.color = "#333";
        b.innerHTML = FLECHE(sens);
        b.addEventListener("click", () => {
          auDebut?.();
          // Clics rapprochés : on repart de l'angle visé, pas de l'angle en cours d'animation
          cible = (m.isMoving() && cible != null ? cible : m.getBearing()) + sens * 45;
          m.easeTo({ bearing: cible, duration: 450 });
        });
        boite.appendChild(b);
      }
      if (recentrer) {
        const b = document.createElement("button");
        const titre = "Recentrer sur le tracé";
        b.type = "button"; b.title = titre; b.setAttribute("aria-label", titre);
        b.style.color = "#333";
        b.innerHTML = CADRE;
        b.addEventListener("click", () => { auDebut?.(); recentrer(); });
        boite.appendChild(b);
      }
      return boite;
    },
    onRemove() { boite?.remove(); },
  };
}
// Molette et pavé tactile : deux doigts à l'horizontale ou Shift + molette pour tourner,
// Alt + molette pour incliner ; rotation à deux doigts sur le pavé d'un Mac (Safari).
// Écouté en capture sur le conteneur pour passer avant le zoom de MapLibre.
export function tournerALaSouris(m, el, auDebut) {
  el.addEventListener("wheel", (e) => {
    if (e.ctrlKey) return; // pincement du pavé tactile : zoom
    const k = e.deltaMode === 1 ? 16 : 1;
    const dx = e.deltaX * k, dy = e.deltaY * k;
    const horizontal = Math.abs(dx) > 1.5 * Math.abs(dy);
    if (!e.shiftKey && !e.altKey && !horizontal) return;
    e.preventDefault();
    e.stopPropagation();
    auDebut?.();
    const d = Math.abs(dx) > Math.abs(dy) ? dx : dy;
    if (e.altKey) m.setPitch(Math.max(0, Math.min(m.getMaxPitch(), m.getPitch() - d * 0.15)));
    else m.setBearing(m.getBearing() + d * 0.2);
  }, { capture: true, passive: false });
  // Rotation au pavé tactile du Mac (événements gesture de Safari). Sur iPhone et iPad, Safari émet
  // aussi ces événements pour deux doigts posés : on les laisse à MapLibre, sinon le cap imposé ici
  // coupe le pincement en cours (zoom saccadé, aléatoire).
  let cap0 = 0, doigts = 0, actif = false;
  const compter = (e) => { doigts = e.touches.length; };
  for (const t of ["touchstart", "touchend", "touchcancel"]) el.addEventListener(t, compter, { capture: true, passive: true });
  el.addEventListener("gesturestart", (e) => {
    e.preventDefault(); // jamais de zoom de la page entière
    actif = doigts === 0;
    if (actif) { auDebut?.(); cap0 = m.getBearing(); }
  });
  el.addEventListener("gesturechange", (e) => {
    e.preventDefault();
    if (actif && Math.abs(e.rotation) > 3) m.setBearing(cap0 - e.rotation);
  });
}
export function Bascule({ options, valeur, onChange }) {
  return (
    <div className="flex rounded-[9px] bg-black/55 backdrop-blur p-0.5 text-[12px] font-semibold">
      {options.map(([k, label]) => (
        <button type="button" key={k} onClick={() => onChange(k)}
          className={`px-2.5 py-1 rounded-[7px] transition ${valeur === k ? "bg-white text-black" : "text-white"}`}>
          {label}
        </button>
      ))}
    </div>
  );
}

// ── Survol : position et cap le long du tracé ──────────────────────────────
const RAD = Math.PI / 180;
function distM(a, b) {
  const x = (b[0] - a[0]) * RAD * Math.cos(((a[1] + b[1]) / 2) * RAD), y = (b[1] - a[1]) * RAD;
  return 6371000 * Math.hypot(x, y);
}
function preparer(points, dplusTotal) {
  const coords = points.map((p) => [p[1], p[0]]);
  const cumul = [0];
  for (let i = 1; i < coords.length; i++) cumul.push(cumul[i - 1] + distM(coords[i - 1], coords[i]));
  // D+ cumulé (montées de plus de 3 m, pour ignorer le bruit de l'altitude), recalé sur le D+ de la séance
  const dplus = [0];
  let ref = points[0]?.[2], monte = 0;
  for (let i = 1; i < points.length; i++) {
    const z = points[i][2];
    if (z != null && ref != null) {
      if (z - ref >= 3) { monte += z - ref; ref = z; } else if (z < ref) ref = z;
    } else if (z != null) ref = z;
    dplus.push(monte);
  }
  const k = dplusTotal != null && monte > 0 ? dplusTotal / monte : 1;
  return { coords, cumul, temps: points.map((p) => p[3] ?? 0), dplus: dplus.map((v) => v * k), total: cumul.at(-1) };
}
// Point situé à `d` mètres du départ (interpolé entre deux points du tracé).
function pointA(g, d) {
  let lo = 0, hi = g.cumul.length - 1;
  while (hi - lo > 1) { const mi = (lo + hi) >> 1; if (g.cumul[mi] <= d) lo = mi; else hi = mi; }
  const f = Math.min(1, Math.max(0, (d - g.cumul[lo]) / (g.cumul[hi] - g.cumul[lo] || 1)));
  const a = g.coords[lo], b = g.coords[hi];
  return { i: lo, pos: [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f], t: g.temps[lo] + (g.temps[hi] - g.temps[lo]) * f,
    dp: g.dplus[lo] + (g.dplus[hi] - g.dplus[lo]) * f };
}
// Tracé coloré : allure, pente ou fréquence cardiaque de chaque portion, lissées sur ±60 m
const RAMPE = ["#2F7DF6", "#19B5C9", "#34C759", "#FFCC00", "#FF9500", "#FF3B30"];
const PALIERS_PENTE = [[-8, "#5856D6"], [-3, "#19B5C9"], [3, "#34C759"], [8, "#FF9500"], [Infinity, "#FF3B30"]];
const chronoAllure = (v) => { const s = Math.round(3600 / v); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };

function mesures(points, g, mode, cardio) {
  const n = points.length, val = new Array(n).fill(null);
  if (mode === "fc") {
    const lignes = (cardio ?? []).filter((l) => l.fc != null && l.t != null);
    let j = 0;
    for (let i = 0; i < n && lignes.length; i++) {
      while (j < lignes.length - 1 && lignes[j + 1].t <= g.temps[i]) j++;
      if (Math.abs(lignes[j].t - g.temps[i]) < 60) val[i] = lignes[j].fc;
    }
    return val;
  }
  let a = 0, b = 0;
  for (let i = 0; i < n; i++) {
    while (a < i && g.cumul[i] - g.cumul[a] > 60) a++;
    while (b < n - 1 && g.cumul[b] - g.cumul[i] < 60) b++;
    const d = g.cumul[b] - g.cumul[a];
    if (d < 20) continue;
    if (mode === "pente") {
      if (points[a][2] != null && points[b][2] != null) val[i] = ((points[b][2] - points[a][2]) / d) * 100;
    } else {
      const t = g.temps[b] - g.temps[a];
      if (t > 0) val[i] = (d / t) * 3.6; // km/h
    }
  }
  return val;
}

// Portions de même couleur, et bornes de l'échelle (les 5 % extrêmes de chaque côté sont écrêtés)
function colorer(points, g, mode, cardio) {
  const val = mesures(points, g, mode, cardio);
  const tri = val.filter((v) => v != null).sort((x, y) => x - y);
  if (tri.length < 10) return null;
  const bas = tri[Math.floor(tri.length * 0.05)], haut = tri[Math.floor(tri.length * 0.95)];
  const teinte = (v) => {
    if (v == null) return "#8E8E93";
    if (mode === "pente") return PALIERS_PENTE.find(([max]) => v < max)[1];
    const f = haut > bas ? (v - bas) / (haut - bas) : 0.5;
    return RAMPE[Math.max(0, Math.min(RAMPE.length - 1, Math.floor(f * RAMPE.length)))];
  };
  const features = [];
  for (let i = 1; i < points.length; i++) {
    const c = teinte(val[i]), der = features.at(-1);
    if (der?.properties.c === c) der.geometry.coordinates.push(g.coords[i]);
    else features.push({ type: "Feature", properties: { c }, geometry: { type: "LineString", coordinates: [g.coords[i - 1], g.coords[i]] } });
  }
  return { bas, haut, donnees: { type: "FeatureCollection", features } };
}

function LegendeTrace({ mode, echelle, pied }) {
  if (mode === "pente") {
    return (
      <p className="flex flex-wrap justify-center gap-x-3 gap-y-1 text-[12px] text-label-2 chiffres">
        {["< −8 %", "−8 à −3 %", "plat", "3 à 8 %", "> 8 %"].map((l, i) => (
          <span key={l} className="flex items-center gap-1.5"><i className="w-2.5 h-2.5 rounded-full" style={{ background: PALIERS_PENTE[i][1] }} />{l}</span>
        ))}
      </p>
    );
  }
  const dire = (v) => (mode === "fc" ? `${Math.round(v)} bpm` : pied ? `${chronoAllure(v)} /km` : `${nombre(v, 0)} km/h`);
  return (
    <p className="flex items-center justify-center gap-2 text-[12px] text-label-2 chiffres">
      {dire(echelle.bas)}
      <span aria-hidden className="h-2 w-32 rounded-full" style={{ background: `linear-gradient(to right, ${RAMPE.join(", ")})` }} />
      {dire(echelle.haut)}
    </p>
  );
}

function cap(a, b) {
  const y = Math.sin((b[0] - a[0]) * RAD) * Math.cos(b[1] * RAD);
  const x = Math.cos(a[1] * RAD) * Math.sin(b[1] * RAD) - Math.sin(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.cos((b[0] - a[0]) * RAD);
  return Math.atan2(y, x) / RAD;
}
// La caméra MapLibre est d'autant plus proche du sol que la carte est petite : on dézoome
// en proportion pour garder la même hauteur de vue qu'en plein écran (sinon elle traverse le relief).
function cameraSurvol(m, km) {
  const h = m.getContainer().clientHeight || 700;
  const zoom = (km < 25 ? 15.3 : 14.4) + Math.log2(Math.min(1, h / 700));
  return { zoom, pitch: h < 450 ? 55 : 62 };
}
// Distance caméra → point visé (m) à ce zoom : MapLibre place la caméra à 0,5 / tan(fov / 2) hauteurs d'écran.
function distanceCamera(m, zoom, lat) {
  const h = m.getContainer().clientHeight || 700;
  const fov = (m.getVerticalFieldOfView?.() ?? 36.87) * RAD;
  return (h / 2 / Math.tan(fov / 2)) * (40075016.686 * Math.cos(lat * RAD)) / (512 * 2 ** zoom);
}
// Inclinaison la plus forte (≤ `base`) pour laquelle la ligne caméra → curseur reste au-dessus du relief :
// dans les grosses pentes, la caméra se redresse (elle monte) au lieu de traverser la montagne.
const MARGE_RELIEF = 60;
function pitchDegage(m, pos, alt, bearing, zoom, base) {
  const L = distanceCamera(m, zoom, pos[1]);
  const b = bearing * RAD, kLat = 1 / 111320, kLon = 1 / (111320 * Math.cos(pos[1] * RAD));
  for (let p = base; p > 20; p -= 4) {
    const D = L * Math.sin(p * RAD), H = L * Math.cos(p * RAD);
    const libre = [0.2, 0.4, 0.6, 0.8, 1].every((f) => {
      const x = f * D; // en arrière du curseur, côté caméra
      const z = m.queryTerrainElevation([pos[0] - Math.sin(b) * x * kLon, pos[1] - Math.cos(b) * x * kLat]);
      return z == null || alt + f * H >= z + MARGE_RELIEF;
    });
    if (libre) return p;
  }
  return 20;
}
const chrono = (s) => {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = Math.floor(s % 60);
  return `${h ? `${h}:` : ""}${String(m).padStart(h ? 2 : 1, "0")}:${String(sec).padStart(2, "0")}`;
};

// Carte du tracé GPS d'une activité : plan ou satellite, 2D ou 3D (relief).
// `position` / `onPosition` (facultatifs) : part du parcours (0 → 1) montrée par le curseur,
// partagée avec les courbes de la fiche ; sans eux, le profil garde son propre curseur.
// ── Sous la carte : Waze jusqu'au départ, GPX vers l'appli de navigation ──
const TYPE_GPX = { course: "running", trail: "trail_running", randonnee: "hiking", marche: "walking", velo: "cycling", velotaf: "cycling", gravel: "cycling", vtt: "mountain_biking" };

function fichierGpx(points, debut, titre, sport) {
  const echap = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const t0 = debut ? Date.parse(debut) : NaN;
  const pts = points.map(([lat, lon, ele, s]) =>
    `<trkpt lat="${lat}" lon="${lon}">${ele != null ? `<ele>${ele}</ele>` : ""}${!isNaN(t0) && s != null ? `<time>${new Date(t0 + s * 1000).toISOString()}</time>` : ""}</trkpt>`).join("\n");
  const contenu = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Mon Carnet" xmlns="http://www.topografix.com/GPX/1/1">
<metadata><name>${echap(titre)}</name></metadata>
<trk><name>${echap(titre)}</name><type>${TYPE_GPX[sport] ?? "running"}</type><trkseg>
${pts}
</trkseg></trk>
</gpx>
`;
  const base = titre.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^\w-]+/g, "-").replace(/^-|-$/g, "").toLowerCase().slice(0, 60);
  return new File([contenu], `${base || "trace"}.gpx`, { type: "application/gpx+xml" });
}

// Même méthode que l'export des itinéraires : un vrai .gpx téléchargé. Sur iPhone, Safari l'affiche
// et propose de l'ouvrir dans WorkOutDoors (ou l'appli qui lit les GPX) ; la feuille de partage, elle, ne le propose pas.
function telechargerGpx(fichier) {
  const url = URL.createObjectURL(fichier);
  const a = document.createElement("a");
  a.href = url; a.download = fichier.name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Applis de navigation proposées pour rejoindre le départ (liens universels : l'appli s'ouvre si elle est installée)
const GPS = [
  ["Plans", (la, lo) => `https://maps.apple.com/?daddr=${la},${lo}&dirflg=d`],
  ["Google Maps", (la, lo) => `https://www.google.com/maps/dir/?api=1&destination=${la},${lo}&travelmode=driving`],
  ["Waze", (la, lo) => `https://waze.com/ul?ll=${la},${lo}&navigate=yes`],
];

function ChoixGps({ depart, className, children }) {
  const [pos, setPos] = useState(null);
  const btn = useRef(null);
  const ouvrir = () => {
    const r = btn.current.getBoundingClientRect();
    const gauche = Math.max(12, r.left);
    setPos(r.top > window.innerHeight * 0.55
      ? { bottom: window.innerHeight - r.top + 8, left: gauche, origine: "bottom left" }
      : { top: r.bottom + 8, left: gauche, origine: "top left" });
  };
  const fermer = () => setPos(null);
  return (
    <>
      <button ref={btn} type="button" onClick={ouvrir} aria-haspopup="menu" aria-expanded={!!pos} className={className}>{children}</button>
      {pos && createPortal(
        <div className="fixed inset-0 z-[60]" onClick={fermer} onTouchMove={fermer} onWheel={fermer}>
          <div role="menu" className="menu-verre fixed" onClick={(e) => e.stopPropagation()}
            style={{ top: pos.top, bottom: pos.bottom, left: pos.left, transformOrigin: pos.origine }}>
            <p className="px-4 pt-2 pb-1 text-[12px] text-label-2">Aller au départ avec…</p>
            {GPS.map(([nom, lien]) => (
              <a key={nom} role="menuitem" href={lien(depart[0], depart[1])} target="_blank" rel="noopener noreferrer"
                onClick={fermer} className="menu-item">
                <span className="flex-1 truncate">{nom}</span>
              </a>
            ))}
          </div>
        </div>,
        document.body
      )}
    </>
  );
}

function ActionsTrace({ data, titre, sport }) {
  const depart = data.points[0];
  const jour = data.debut?.slice(0, 10);
  const nom = [titre || "Tracé", jour].filter(Boolean).join(" ");
  const lien = "flex-1 inline-flex items-center justify-center gap-1.5 h-8 rounded-full border border-separateur text-[12px] font-medium text-label-2 active:opacity-60 transition";
  return (
    <div className="flex gap-2">
      <ChoixGps depart={depart} className={lien}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="w-3.5 h-3.5" aria-hidden>
          <path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z" /><circle cx="12" cy="10" r="2.3" />
        </svg>
        Aller au départ
      </ChoixGps>
      <button type="button" onClick={() => telechargerGpx(fichierGpx(data.points, data.debut, nom, sport))} className={lien}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="w-3.5 h-3.5" aria-hidden>
          <path d="M12 4v11M7 10l5 5 5-5M5 20h14" />
        </svg>
        Ouvrir le GPX
      </button>
    </div>
  );
}

export default function CarteTrace({ activiteId, position, onPosition, titre, sport, cardio }) {
  const conteneur = useRef(null);
  const cadre = useRef(null);
  const carte = useRef(null);
  const geo = useRef(null);
  const survol = useRef({ d: 0, cap: null, alt: null, pitch: null, raf: 0, dernier: 0, actif: false, maj: 0 });
  const [lecture, setLecture] = useState(false);
  const [vitesse, setVitesse] = useState(1); // ×1 ou ×2
  const vitesseRef = useRef(1);
  const [plein, setPlein] = useState(false);
  const [progres, setProgres] = useState(null); // { f, km, t, dp } pendant un survol
  const [prete, setPrete] = useState(false);
  const [fond, setFond] = useState("satellite");
  const [vue, setVue] = useState("2d");
  const [teinte, setTeinte] = useState("uni"); // uni | allure | pente | fc
  const { data, isLoading, isError } = useQuery({
    queryKey: ["trace", activiteId], queryFn: () => getTrace(activiteId), staleTime: Infinity,
  });
  // Profil d'altitude sous la carte (seulement si le tracé a des altitudes)
  const avecAltitude = !!data?.points?.some((p) => p[2] != null);
  const { data: terrain } = useQuery({
    queryKey: ["terrains", activiteId], queryFn: () => getTerrains(activiteId), staleTime: Infinity,
    enabled: avecAltitude, retry: false,
  });
  const [repereLocal, setRepereLocal] = useState(null); // indice du point montré par le doigt sur le profil
  // Distance cumulée de chaque point : passage indice ↔ part du parcours
  const cumul = useMemo(() => (data?.points ? profil(data.points).map((p) => p[0]) : []), [data]);
  const pilote = !!onPosition;
  const repere = useMemo(() => {
    if (!pilote) return repereLocal;
    if (position == null || cumul.length < 2) return null;
    const d = position * cumul.at(-1);
    let lo = 0, hi = cumul.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (cumul[mid] < d) lo = mid + 1; else hi = mid; }
    if (lo > 0 && d - cumul[lo - 1] < cumul[lo] - d) lo--;
    return lo;
  }, [pilote, repereLocal, position, cumul]);
  const setRepere = (i) => (pilote
    ? onPosition(i == null || !cumul.at(-1) ? null : cumul[i] / cumul.at(-1))
    : setRepereLocal(i));
  const alts = useMemo(() => (data?.points ?? []).map((p) => p[2]).filter((a) => a != null), [data]);

  useEffect(() => {
    if (!data?.points?.length || !conteneur.current) return;
    let annule = false;
    (async () => {
      const maplibregl = await chargerMaplibre();
      if (annule) return;
      geo.current = preparer(data.points, data.dplus_m);
      const { coords } = geo.current;
      const bornes = coords.reduce((b, c) => b.extend(c), new maplibregl.LngLatBounds(coords[0], coords[0]));
      const m = new maplibregl.Map({
        container: conteneur.current, style: STYLE, bounds: bornes,
        fitBoundsOptions: { padding: 30 }, maxPitch: 75, attributionControl: { compact: true },
      });
      carte.current = m;
      m.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "top-right");
      // Tourner à la main met le survol en pause, comme un glissé
      const arreter = () => survol.current.actif && pause();
      m.addControl(controleRotation(arreter, () =>
        m.fitBounds(bornes, { padding: 30, bearing: m.getBearing(), pitch: m.getPitch(), duration: 700 })), "top-right");
      tournerALaSouris(m, conteneur.current, arreter);
      // iPhone : pas de plein écran pour un élément → « pseudo » plein écran (CSS), à l'entrée comme à la sortie
      const pseudo = !cadre.current.requestFullscreen && !cadre.current.webkitRequestFullscreen;
      const ecran = new maplibregl.FullscreenControl({ container: cadre.current, pseudo });
      ecran.on("fullscreenstart", () => setPlein(true));
      ecran.on("fullscreenend", () => setPlein(false));
      m.addControl(ecran, "top-right");
      m.on("load", () => {
        m.addSource("trace", { type: "geojson", data: { type: "Feature", geometry: { type: "LineString", coordinates: coords } } });
        m.addLayer({ id: "trace-bord", type: "line", source: "trace",
          layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": "#fff", "line-width": 6 } });
        m.addLayer({ id: "trace", type: "line", source: "trace",
          layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": "#FF3B30", "line-width": 3.5 } });
        m.addSource("teintes", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
        m.addLayer({ id: "teintes", type: "line", source: "teintes",
          layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": ["get", "c"], "line-width": 4 } });
        m.addSource("bouts", { type: "geojson", data: { type: "FeatureCollection", features: [
          { type: "Feature", properties: { c: "#34C759" }, geometry: { type: "Point", coordinates: coords[0] } },
          { type: "Feature", properties: { c: "#1C1C1E" }, geometry: { type: "Point", coordinates: coords.at(-1) } },
        ] } });
        m.addLayer({ id: "bouts", type: "circle", source: "bouts",
          paint: { "circle-radius": 6, "circle-color": ["get", "c"], "circle-stroke-color": "#fff", "circle-stroke-width": 2 } });
        const vide = { type: "FeatureCollection", features: [] };
        m.addSource("parcouru", { type: "geojson", data: vide });
        m.addLayer({ id: "parcouru", type: "line", source: "parcouru",
          layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": "#FF3B30", "line-width": 4.5 } });
        m.addSource("curseur", { type: "geojson", data: vide });
        m.addLayer({ id: "curseur", type: "circle", source: "curseur",
          paint: { "circle-radius": 7, "circle-color": "#FF3B30", "circle-stroke-color": "#fff", "circle-stroke-width": 3 } });
        m.addSource("repere", { type: "geojson", data: vide });
        m.addLayer({ id: "repere", type: "circle", source: "repere",
          paint: { "circle-radius": 6, "circle-color": "#FF3B30", "circle-stroke-color": "#fff", "circle-stroke-width": 2.5 } });
        m.on("dragstart", () => survol.current.actif && pause());
        setPrete(true);
      });
    })();
    return () => { annule = true; cancelAnimationFrame(survol.current.raf); survol.current.actif = false; carte.current?.remove(); carte.current = null; setPrete(false); };
  }, [data]);

  // Couleurs du tracé selon la mesure choisie
  const coloration = useMemo(
    () => (teinte === "uni" || !data?.points?.length ? null : colorer(data.points, preparer(data.points, data.dplus_m), teinte, cardio)),
    [teinte, data, cardio]);
  const avecTemps = (data?.points?.at(-1)?.[3] ?? 0) > 0;
  const teintes = [["uni", "Uni"], avecTemps && ["allure", PIED.test(sport ?? "") ? "Allure" : "Vitesse"], avecAltitude && ["pente", "Pente"],
    avecTemps && cardio?.some((l) => l.fc != null) && ["fc", "Cardio"]].filter(Boolean);
  useEffect(() => {
    if (!prete || !carte.current) return;
    carte.current.getSource("teintes").setData(coloration?.donnees ?? { type: "FeatureCollection", features: [] });
  }, [coloration, prete]);

  // Point du profil sous le doigt, repéré sur la carte
  useEffect(() => {
    const m = carte.current;
    if (!prete || !m) return;
    const p = repere != null ? data.points[repere] : null;
    m.getSource("repere").setData({ type: "FeatureCollection", features: p
      ? [{ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: [p[1], p[0]] } }] : [] });
  }, [repere, prete]);

  useEffect(() => {
    const m = carte.current;
    if (!prete || !m) return;
    m.setLayoutProperty("plan", "visibility", fond === "plan" ? "visible" : "none");
    m.setLayoutProperty("satellite", "visibility", fond === "satellite" ? "visible" : "none");
  }, [fond, prete]);

  useEffect(() => {
    const m = carte.current;
    if (!prete || !m) return;
    if (vue === "3d") {
      m.setTerrain({ source: "relief", exaggeration: 1.5 });
      if (!survol.current.actif) m.easeTo({ pitch: 60, duration: 800 });
    } else {
      m.setTerrain(null);
      if (!survol.current.actif) m.easeTo({ pitch: 0, bearing: 0, duration: 800 });
    }
  }, [vue, prete]);

  // Place le curseur à `d` mètres et colore la partie déjà parcourue.
  function afficher(d) {
    const m = carte.current, g = geo.current;
    const p = pointA(g, d);
    m.getSource("parcouru").setData({ type: "Feature", geometry: { type: "LineString", coordinates: [...g.coords.slice(0, p.i + 1), p.pos] } });
    m.getSource("curseur").setData({ type: "Feature", geometry: { type: "Point", coordinates: p.pos } });
    return p;
  }

  // Altitude du relief sous le point (la caméra doit la viser, sinon le curseur est décentré).
  function altitude(pos) {
    return carte.current?.queryTerrainElevation(pos) ?? 0;
  }

  function attenuer(oui) {
    const m = carte.current;
    m.setPaintProperty("trace", "line-opacity", oui ? 0.35 : 1);
    m.setPaintProperty("trace-bord", "line-opacity", oui ? 0.35 : 1);
    m.setPaintProperty("teintes", "line-opacity", oui ? 0.35 : 1);
  }

  function pause() {
    const s = survol.current;
    cancelAnimationFrame(s.raf);
    s.actif = false;
    setLecture(false);
  }

  // Fin du survol : retour à la vue d'ensemble.
  function terminer() {
    pause();
    survol.current.d = 0;
    setTimeout(() => {
      const m = carte.current, g = geo.current;
      if (survol.current.actif || !m) return;
      m.getSource("parcouru").setData({ type: "FeatureCollection", features: [] });
      m.getSource("curseur").setData({ type: "FeatureCollection", features: [] });
      attenuer(false);
      setProgres(null);
      const lon = g.coords.map((c) => c[0]), lat = g.coords.map((c) => c[1]);
      m.fitBounds([[Math.min(...lon), Math.min(...lat)], [Math.max(...lon), Math.max(...lat)]],
        { padding: 30, bearing: 0, pitch: m.getTerrain() ? 60 : 0, duration: 1500 });
    }, 1200);
  }

  function jouer() {
    const m = carte.current, g = geo.current, s = survol.current;
    if (!m || !g || g.total < 50) return;
    const km = g.total / 1000;
    const duree = Math.min(75000, Math.max(20000, km * 3500)); // durée du survol (ms)
    const avance = Math.max(120, g.total * 0.015);              // la caméra vise ce point devant
    s.actif = true;
    setLecture(true);
    setVue("3d");
    attenuer(true);
    const depart = afficher(s.d);
    if (s.cap == null || s.d === 0) s.cap = cap(depart.pos, pointA(g, s.d + avance).pos);
    s.alt = null;
    s.pitch = null;
    const boucle = (ts) => {
      if (!s.actif) return;
      const dt = Math.min(100, ts - (s.dernier || ts));
      s.dernier = ts;
      s.d = Math.min(g.total, s.d + (g.total * dt * vitesseRef.current) / duree);
      const p = afficher(s.d);
      const c = cap(p.pos, pointA(g, s.d + avance).pos);
      s.cap += (((((c - s.cap) % 360) + 540) % 360) - 180) * Math.min(1, dt / 700); // virages lissés
      const z = altitude(p.pos);
      s.alt = s.alt == null ? z : s.alt + (z - s.alt) * Math.min(1, dt / 250); // lissé
      // Inclinaison dégagée du relief, ici et un peu plus loin (anticipation), lissée :
      // la caméra se redresse vite devant une pente et revient doucement ensuite.
      const cadrage = cameraSurvol(m, km);
      const loin = pointA(g, s.d + avance).pos;
      const cible = Math.min(pitchDegage(m, p.pos, s.alt, s.cap, cadrage.zoom, cadrage.pitch),
        pitchDegage(m, loin, altitude(loin), s.cap, cadrage.zoom, cadrage.pitch));
      s.pitch = s.pitch == null ? cible : s.pitch + (cible - s.pitch) * Math.min(1, dt / (cible < s.pitch ? 300 : 1500));
      m.jumpTo({ center: p.pos, elevation: s.alt, bearing: s.cap, zoom: cadrage.zoom, pitch: s.pitch });
      if (ts - s.maj > 120 || s.d >= g.total) { s.maj = ts; setProgres({ f: s.d / g.total, km: s.d / 1000, t: p.t, dp: p.dp }); }
      if (s.d >= g.total) { terminer(); return; }
      s.raf = requestAnimationFrame(boucle);
    };
    // Approche de la caméra, puis départ
    const vue0 = cameraSurvol(m, km);
    s.pitch = pitchDegage(m, depart.pos, altitude(depart.pos), s.cap, vue0.zoom, vue0.pitch);
    m.flyTo({ center: depart.pos, elevation: altitude(depart.pos), zoom: vue0.zoom, pitch: s.pitch, bearing: s.cap, duration: s.d === 0 ? 2000 : 600, essential: true });
    m.once("moveend", () => { if (s.actif) { s.dernier = 0; s.raf = requestAnimationFrame(boucle); } });
  }

  // Clic sur la barre de progression : se place à cet endroit du tracé.
  function chercher(e) {
    const g = geo.current, s = survol.current;
    if (!g || !prete) return;
    const r = e.currentTarget.getBoundingClientRect();
    const f = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    s.d = f * g.total;
    attenuer(true);
    const p = afficher(s.d);
    setProgres({ f, km: s.d / 1000, t: p.t, dp: p.dp });
    if (!s.actif) carte.current.easeTo({ center: p.pos, elevation: altitude(p.pos), duration: 400 });
  }

  if (isError) return null;
  return (
    <div className="space-y-1.5">
      {/* className fixe : MapLibre y ajoute lui-même « maplibregl-pseudo-fullscreen » (plein écran sur iPhone) */}
      <div ref={cadre} className="relative h-72 rounded-[14px] overflow-hidden bg-remplissage">
        <div ref={conteneur} className="w-full h-full" />
        {isLoading && <p className="absolute inset-0 grid place-items-center text-[13px] text-label-2">Chargement du tracé…</p>}
        <div style={plein ? { top: "calc(var(--haut-lisible) + 8px)" } : undefined}
          className={`absolute top-2 left-2 flex flex-col gap-1.5 items-start transition-opacity ${lecture ? "opacity-0 pointer-events-none" : ""}`}>
          <Bascule options={[["plan", "Plan"], ["satellite", "Satellite"]]} valeur={fond} onChange={setFond} />
          <Bascule options={[["2d", "2D"], ["3d", "3D"]]} valeur={vue} onChange={setVue} />
        </div>
        {prete && (
          <div style={plein ? { bottom: "calc(env(safe-area-inset-bottom) + 12px)" } : undefined}
            className="absolute bottom-3 left-2 flex items-center gap-2">
            <button type="button" onClick={() => (lecture ? pause() : jouer())}
              aria-label={lecture ? "Pause" : "Survoler le tracé"}
              className="w-9 h-9 grid place-items-center rounded-full bg-black/55 backdrop-blur text-white active:scale-95 transition">
              {lecture ? (
                <svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor"><rect x="2" y="1" width="3.5" height="12" rx="1" /><rect x="8.5" y="1" width="3.5" height="12" rx="1" /></svg>
              ) : (
                <svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor"><path d="M3 1.5v11a.8.8 0 0 0 1.2.7l9-5.5a.8.8 0 0 0 0-1.4l-9-5.5A.8.8 0 0 0 3 1.5z" /></svg>
              )}
            </button>
            {(lecture || progres) && (
              <button type="button" onClick={() => { const v = vitesse === 1 ? 2 : 1; vitesseRef.current = v; setVitesse(v); }}
                aria-label={`Vitesse ×${vitesse === 1 ? 2 : 1}`}
                className={`h-9 px-3 rounded-full backdrop-blur text-[13px] font-semibold chiffres active:scale-95 transition ${vitesse === 2 ? "bg-white text-black" : "bg-black/55 text-white"}`}>
                ×2
              </button>
            )}
            {progres && (
              <span className="rounded-[8px] bg-black/55 backdrop-blur px-2 py-1 text-[12px] font-semibold text-white chiffres">
                {progres.km.toFixed(1).replace(".", ",")} km · {Math.round(progres.dp)} m · {chrono(progres.t)}
              </span>
            )}
          </div>
        )}
        {prete && (
          <div onClick={chercher} style={plein ? { bottom: "env(safe-area-inset-bottom)" } : undefined}
            className="absolute bottom-0 inset-x-0 h-2.5 flex items-end cursor-pointer">
            <div className="h-[3px] w-full bg-black/30">
              <div className="h-full bg-[#FF3B30]" style={{ width: `${(progres?.f ?? 0) * 100}%` }} />
            </div>
          </div>
        )}
      </div>
      {data && teintes.length > 1 && (
        <div className="space-y-2 py-1">
          <Segmente label="Couleur du tracé" options={teintes} valeur={teinte} onChange={setTeinte} />
          {coloration && <LegendeTrace mode={teinte} echelle={coloration} pied={PIED.test(sport ?? "")} />}
        </div>
      )}
      {data && (
        <p className="text-[12px] text-label-2 text-center chiffres">
          Tracé GPS · {data.distance_km?.toFixed(2).replace(".", ",")} km
          {data.dplus_m != null && ` · ${nombre(data.dplus_m, 0)} m D+`}
          {terrain?.repartition && Object.entries(TYPES_TERRAIN)
            .filter(([k]) => terrain.repartition[k] > 0)
            .map(([k, l]) => ` · ${terrain.repartition[k]} % ${l}`).join("")}
        </p>
      )}
      {data?.points?.length > 0 && <ActionsTrace data={data} titre={titre} sport={sport} />}
      {avecAltitude && (
        <div className="card px-4 pt-3 pb-3 !mt-4">
          <Profil points={data.points} couleur={ALTITUDE} hauteur={110} detail axes terrains={terrain?.terrains}
            curseur={repere} onCurseur={setRepere} entete={(l) => (
              <div className="mb-1">
                <div className="flex items-baseline justify-between gap-3">
                  <h3 className="text-[13px] font-semibold uppercase tracking-[0.02em]" style={{ color: ALTITUDE }}>Dénivelé</h3>
                  <p className="text-[12px] text-label-2 chiffres shrink-0 truncate">
                    {l ? [`${nombre(l.km, 2)} km`, l.pente != null && `${l.pente > 0 ? "+" : l.pente < 0 ? "−" : ""}${Math.abs(l.pente)} %`, l.terrain]
                      .filter(Boolean).join(" · ")
                      : `min ${Math.round(Math.min(...alts))} · max ${Math.round(Math.max(...alts))}`}
                  </p>
                </div>
                <p className="text-[24px] font-semibold leading-tight chiffres">
                  {l ? Math.round(l.alt) : data.dplus_m ?? "—"}
                  <span className="text-[13px] font-medium text-label-2 ml-1">{l ? "m" : "m D+"}</span>
                </p>
              </div>
            )} />
        </div>
      )}
    </div>
  );
}
