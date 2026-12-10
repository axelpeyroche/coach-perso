import { useEffect, useRef, useState } from "react";
import { chargerMaplibre } from "./CarteTrace";
import { couleurTrace, etatTournee, projecteur, scenarioTournee, tuilesTournee, versLonLat } from "../tracesRecap";

// Ouverture du récap : la photo satellite en plein écran, qui voyage d'un lieu à l'autre pendant que
// tous les tracés de l'année se dessinent, chacun à la couleur de son sport.
// La caméra et le dessin suivent l'avancée de la page (avance : ref 0 → 1) : la pause de la story les fige.

const TUILES = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/";
const FOND = {
  version: 8,
  sources: {
    satellite: {
      type: "raster", tileSize: 256, maxzoom: 19,
      tiles: [`${TUILES}{z}/{y}/{x}`],
    },
  },
  layers: [
    { id: "fond", type: "background", paint: { "background-color": "#0b0f14" } },
    { id: "satellite", type: "raster", source: "satellite",
      paint: { "raster-brightness-max": 0.78, "raster-saturation": -0.15, "raster-fade-duration": 200 } },
  ],
};

// Marges de la zone utile (px) : l'en-tête en haut, le titre et la légende en bas
export const MARGES = { haut: 128, bas: 250, cote: 22 };
const ATTENTE_TUILES = 2500;     // on n'attend pas plus les premières tuiles

export default function RecapCarte({ prep, avance, duree, tenir }) {
  const boite = useRef(null), toile = useRef(null), compteur = useRef(null);
  const [pret, setPret] = useState(false);

  // La story attend la carte (et ses premières tuiles) avant de tourner
  useEffect(() => {
    if (pret) { tenir?.(false); return undefined; }
    tenir?.(true);
    return () => tenir?.(false);
  }, [pret, tenir]);

  useEffect(() => {
    const el = boite.current;
    if (!el || !prep) return undefined;
    let carte = null, image = 0, fini = false, sc = null, L = 0, H = 0, dpr = 1;
    const mesurer = () => {
      L = el.clientWidth; H = el.clientHeight;
      dpr = Math.min(2, window.devicePixelRatio || 1);
      const c = toile.current;
      c.width = Math.round(L * dpr); c.height = Math.round(H * dpr);
      sc = scenarioTournee(prep, L, H, MARGES);
    };
    mesurer();
    // Les tuiles des vols et des lieux visités se chargent en avance (cache du navigateur), 6 à la fois
    const stop = new AbortController();
    const file = tuilesTournee(sc, H);
    const suivante = () => {
      const cle = file.shift();
      if (!cle || stop.signal.aborted) return;
      fetch(TUILES + cle, { mode: "cors", credentials: "same-origin", signal: stop.signal })
        .then((r) => r.blob()).catch(() => {}).finally(suivante);
    };
    for (let i = 0; i < 6; i++) suivante();
    const placer = (cam) => carte?.jumpTo({ center: versLonLat(cam.x, cam.y), zoom: cam.z, bearing: 0, pitch: 0 });

    const dessiner = () => {
      const t = Math.min(sc.duree, (avance?.current ?? 1) * duree);
      const { cam, dessines, etape } = etatTournee(sc, t);
      placer(cam);
      const ctx = toile.current.getContext("2d");
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, L, H);
      const { k, ox, oy } = projecteur(cam, L, H);
      const complets = Math.floor(dessines), partiel = dessines - complets;
      const chemins = new Map();
      let tete = null;
      const ajouter = (tr, part) => {
        let p = chemins.get(tr.sport);
        if (!p) chemins.set(tr.sport, (p = new Path2D()));
        let reste = part >= 1 ? Infinity : Math.max(2, Math.round(tr.points * part));
        for (const m of tr.morceaux) {
          if (reste <= 0) break;
          const n = Math.min(m.length / 2, reste);
          reste -= n;
          let px = m[0] * k + ox, py = m[1] * k + oy;
          p.moveTo(px, py);
          for (let i = 1; i < n; i++) {
            const x = m[2 * i] * k + ox, y = m[2 * i + 1] * k + oy;
            if (i < n - 1 && Math.abs(x - px) + Math.abs(y - py) < 1.4) continue;   // moins d'un pixel et demi : inutile
            p.lineTo(x, y);
            px = x; py = y;
          }
          if (part < 1) tete = [px, py, tr.sport];
        }
      };
      for (let j = 0; j < complets && j < prep.ordre.length; j++) ajouter(prep.traces[prep.ordre[j]], 1);
      if (partiel > 0 && complets < prep.ordre.length) ajouter(prep.traces[prep.ordre[complets]], partiel);

      ctx.lineJoin = "round"; ctx.lineCap = "round";
      const epais = Math.max(1.6, Math.min(3, 1.2 + (cam.z - 10) * 0.25));
      ctx.strokeStyle = "rgba(0,0,0,0.55)"; ctx.lineWidth = epais + 2.2;
      for (const p of chemins.values()) ctx.stroke(p);
      ctx.globalAlpha = 0.92; ctx.lineWidth = epais;
      for (const [sport, p] of chemins) { ctx.strokeStyle = couleurTrace(sport); ctx.stroke(p); }
      ctx.globalAlpha = 1;
      if (tete) {
        ctx.fillStyle = "#fff"; ctx.shadowColor = couleurTrace(tete[2]); ctx.shadowBlur = 10;
        ctx.beginPath(); ctx.arc(tete[0], tete[1], 3.6, 0, 2 * Math.PI); ctx.fill();
        ctx.shadowBlur = 0;
      }
      // Vue d'ensemble : un lieu trop petit pour qu'on voie ses tracés reçoit un point
      if (etape.ensemble) {
        for (const lieu of prep.lieux) {
          const [x0, y0, x1, y1] = lieu.boite;
          if ((x1 - x0) * k > 14 && (y1 - y0) * k > 14) continue;
          const x = ((x0 + x1) / 2) * k + ox, y = ((y0 + y1) / 2) * k + oy;
          ctx.beginPath(); ctx.arc(x, y, 5.5, 0, 2 * Math.PI);
          ctx.fillStyle = couleurTrace(prep.traces[lieu.membres[0]].sport); ctx.fill();
          ctx.lineWidth = 2; ctx.strokeStyle = "#fff"; ctx.stroke();
        }
      }
      // Compteur : date du tracé en cours et kilomètres cumulés
      if (compteur.current) {
        const n = Math.min(prep.ordre.length, Math.ceil(dessines));
        let km = 0;
        for (let j = 0; j < complets && j < prep.ordre.length; j++) km += prep.traces[prep.ordre[j]].km;
        const tr = prep.traces[prep.ordre[Math.max(0, n - 1)]];
        const fin = etape.ensemble;
        compteur.current.dataset.visible = n > 0 ? "1" : "0";
        compteur.current.querySelector("[data-date]").textContent = fin ? "Toute l’année" : dateCourte(tr?.jour);
        compteur.current.querySelector("[data-km]").textContent =
          `${Math.round(fin ? prep.traces.reduce((s, x) => s + x.km, 0) : km).toLocaleString("fr-FR")} km`;
        compteur.current.querySelector("[data-nb]").textContent = `${(fin ? prep.ordre.length : complets).toLocaleString("fr-FR")} tracé${(fin ? prep.ordre.length : complets) > 1 ? "s" : ""}`;
      }
    };
    const boucle = () => {
      if (fini) return;
      dessiner();
      image = requestAnimationFrame(boucle);
    };
    const redim = () => { mesurer(); carte?.resize(); };
    window.addEventListener("resize", redim);

    (async () => {
      try {
        const maplibregl = await chargerMaplibre();
        if (fini) return;
        const depart = etatTournee(sc, 0).cam;
        carte = new maplibregl.Map({
          container: el.querySelector("[data-carte]"), style: FOND, interactive: false, attributionControl: false,
          center: versLonLat(depart.x, depart.y), zoom: depart.z, fadeDuration: 0, maxTileCacheSize: 400,
        });
        let attente = null;
        const partir = () => { clearTimeout(attente); if (!fini) setPret(true); };
        carte.once("idle", partir);
        attente = setTimeout(partir, ATTENTE_TUILES);
        carte.on("error", () => { /* tuile manquante : le fond sombre reste */ });
      } catch {
        if (!fini) setPret(true);      // pas de WebGL : les tracés se dessinent sur fond sombre
      }
    })();
    image = requestAnimationFrame(boucle);
    return () => {
      fini = true;
      stop.abort();
      cancelAnimationFrame(image);
      window.removeEventListener("resize", redim);
      carte?.remove();
    };
  }, [prep, avance, duree]);

  return (
    <div ref={boite} className="absolute inset-0 overflow-hidden bg-[#0b0f14] pointer-events-none" aria-hidden="true">
      <div className="absolute inset-0"><div data-carte="" className="w-full h-full" /></div>
      <canvas ref={toile} className="absolute inset-0 w-full h-full" />
      {/* Voiles : l'en-tête et le texte du bas restent lisibles sur n'importe quelle photo */}
      <div className="absolute inset-x-0 top-0 h-[180px] bg-gradient-to-b from-black/80 via-black/40 to-transparent" />
      <div className="absolute inset-x-0 bottom-0 h-[340px] bg-gradient-to-t from-black/90 via-black/60 to-transparent" />
      <div className="absolute inset-x-0 mx-auto max-w-[430px] px-[18px]" style={{ top: "calc(var(--haut-lisible) + 66px)" }}>
        <div ref={compteur} data-visible="0"
          className="recap-compteur inline-flex items-baseline gap-2 rounded-full bg-black/55 backdrop-blur px-3 py-1.5 text-white">
          <span data-date="" className="text-[13px] font-semibold" />
          <span data-km="" className="text-[13px] font-semibold tabular-nums text-[#FFD60A]" />
          <span data-nb="" className="text-[12px] text-white/70 tabular-nums" />
        </div>
      </div>
      {!pret && (
        <div className="absolute inset-0 grid place-items-center">
          <span className="w-6 h-6 rounded-full border-2 border-white/25 border-t-white animate-spin" />
        </div>
      )}
      <span className="absolute right-2 text-[9px] text-white/50" style={{ bottom: "calc(env(safe-area-inset-bottom) + 4px)" }}>
        Esri, Maxar, Earthstar Geographics
      </span>
    </div>
  );
}

const MOIS_COURTS = ["janv.", "févr.", "mars", "avril", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."];
function dateCourte(iso) {
  if (!iso) return "";
  const [, m, j] = iso.split("-").map(Number);
  return `${j === 1 ? "1er" : j} ${MOIS_COURTS[m - 1]}`;
}
