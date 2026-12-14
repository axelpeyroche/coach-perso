import { useEffect, useRef } from "react";
import { chargerMaplibre, STYLE } from "./CarteTrace";
import Profil from "./ProfilAltitude";
import { nombre } from "../carnet";
import * as T from "../pages/itineraireTrace";

// Lecture d'un fichier GPX dans le navigateur : points [lat, lon, alt] et nom éventuel
export function lireGpx(texte) {
  const doc = new DOMParser().parseFromString(texte, "application/xml");
  let noeuds = [...doc.getElementsByTagName("trkpt")];
  if (!noeuds.length) noeuds = [...doc.getElementsByTagName("rtept")];
  const points = noeuds.map((n) => {
    const ele = n.getElementsByTagName("ele")[0];
    return [Number(n.getAttribute("lat")), Number(n.getAttribute("lon")), ele ? Math.round(Number(ele.textContent) * 10) / 10 : null];
  }).filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));
  return { points, nom: doc.getElementsByTagName("name")[0]?.textContent?.trim() || null };
}

// Tracé prêt à enregistrer comme parcours : allégé à 6 000 points, distance, D+, boucle ou non
export function resumerTrace(points) {
  let pts = points;
  if (pts.length > 6000) { const pas = Math.ceil(pts.length / 6000); pts = pts.filter((_, i) => i % pas === 0 || i === pts.length - 1); }
  if (pts.length < 2) return null;
  const total = T.cumul(pts).at(-1);
  return {
    points: pts,
    distance_km: Math.round(total / 10) / 100,
    dplus_m: T.denivele(pts),
    boucle: T.distM(pts[0], pts.at(-1)) < 150 && total > 1000,
  };
}

// Aperçu d'un tracé : carte (plan OSM) cadrée sur le parcours, départ vert, arrivée noire, profil dessous
export default function ApercuParcours({ points, hauteur = 180 }) {
  const conteneur = useRef(null);
  useEffect(() => {
    if (!points?.length || points.length < 2) return;
    let annule = false, m = null;
    (async () => {
      const maplibregl = await chargerMaplibre();
      if (annule || !conteneur.current) return;
      const coords = points.map((p) => [p[1], p[0]]);
      const bornes = coords.reduce((b, c) => b.extend(c), new maplibregl.LngLatBounds(coords[0], coords[0]));
      m = new maplibregl.Map({
        container: conteneur.current, style: STYLE, bounds: bornes, fitBoundsOptions: { padding: 24 },
        attributionControl: { compact: true }, dragRotate: false, pitchWithRotate: false, cooperativeGestures: true,
      });
      m.on("load", () => {
        m.addSource("trace", { type: "geojson", data: { type: "Feature", geometry: { type: "LineString", coordinates: coords } } });
        m.addLayer({ id: "trace-bord", type: "line", source: "trace",
          layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": "#fff", "line-width": 6 } });
        m.addLayer({ id: "trace", type: "line", source: "trace",
          layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": "#FF3B30", "line-width": 3.5 } });
        m.addSource("bouts", { type: "geojson", data: { type: "FeatureCollection", features: [
          { type: "Feature", properties: { c: "#34C759" }, geometry: { type: "Point", coordinates: coords[0] } },
          { type: "Feature", properties: { c: "#1C1C1E" }, geometry: { type: "Point", coordinates: coords.at(-1) } },
        ] } });
        m.addLayer({ id: "bouts", type: "circle", source: "bouts",
          paint: { "circle-radius": 6, "circle-color": ["get", "c"], "circle-stroke-color": "#fff", "circle-stroke-width": 2 } });
      });
    })();
    return () => { annule = true; m?.remove(); };
  }, [points]);

  if (!points?.length || points.length < 2) return null;
  const total = T.cumul(points).at(-1) / 1000;
  return (
    <div className="space-y-2">
      <div ref={conteneur} className="w-full rounded-xl overflow-hidden bg-remplissage" style={{ height: hauteur }} />
      <p className="text-[12px] text-label-2 chiffres">{nombre(total, total < 10 ? 2 : 1)} km · {T.denivele(points)} m D+</p>
      <Profil points={points} couleur="#30B0C7" hauteur={70} detail axes />
    </div>
  );
}
