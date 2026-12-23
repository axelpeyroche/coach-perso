import { memo, useCallback, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ReferenceArea, ReferenceLine } from "recharts";
import CadreGraphique from "./CadreGraphique";
import { getFlux } from "../api";
import { sportInfo, fmtDuree, nombre, APPUIE } from "../carnet";
import Feuille from "./Feuille";
import CarteTrace from "./CarteTrace";
import ModalActivite from "./ModalActivite";
import EnteteFiche, { ancre } from "./EnteteFiche";
import Sommaire from "./Sommaire";
import { allureAjustee, Decoupage, enMouvement, MemeParcours, Partager, SegmentsSeance } from "./FicheExtras";
import { BilanSeance, Intervalles, PrevuRealise, RespectPlan, useBilan } from "./FicheSeance";
import { Portion, Repartition } from "./FicheAnalyse";
import Comparer from "./Comparaison";
import { BoutonPDF } from "./BilanBlocs";
import EcartCalculs from "./EcartCalculs";
import { Segmente } from "./ui";
import { axeX, axeY, grille } from "./graphiques";

const PIED = new Set(["course", "trail", "marche", "randonnee"]);

// Décimales affichées selon la grandeur
const DECIMALES = { fc: 0, cadence: 0, altitude: 0, puissance: 0, contact: 0, temperature: 0, vitesse: 1,
  oscillation: 1, foulee: 2, ratio_vertical: 1, pente: 1, respiration: 0 };

const mmss = (s) => {
  if (s == null || !isFinite(s)) return "—";
  const m = Math.floor(s / 60), sec = Math.round(s % 60);
  return sec === 60 ? `${m + 1}:00` : `${m}:${String(sec).padStart(2, "0")}`;
};
const chrono = (s) => {
  if (s == null) return "—";
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = Math.floor(s % 60);
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
};
// Pas de graduation « ronds » : 1-2-5 × 10ⁿ, ou des durées pour l'allure et le temps
function pasJoli(etendue, cible, choix) {
  const brut = etendue / cible || 1;
  if (choix) return choix.find((c) => c >= brut) ?? choix[choix.length - 1];
  const p = 10 ** Math.floor(Math.log10(brut)), n = brut / p;
  return (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * p;
}
const graduations = (min, max, pas) => {
  const g = [];
  for (let v = Math.ceil(min / pas - 1e-9) * pas; v <= max + 1e-9; v += pas) g.push(+v.toFixed(6));
  return g;
};
const PAS_ALLURE = [5, 10, 15, 20, 30, 60, 120, 300];
const PAS_TEMPS = [60, 120, 300, 600, 900, 1200, 1800, 3600, 7200, 10800];

const quantile = (tri, q) => tri[Math.min(tri.length - 1, Math.max(0, Math.floor(q * (tri.length - 1))))];

// Prépare les courbes : une ligne par point (temps, distance, valeur de chaque flux).
// En course à pied, la vitesse devient une allure (min/km), axe inversé : plus haut = plus vite.
function preparer(flux, sport) {
  if (!flux?.series?.length) return null;
  // Les séries « superposées » (vitesse ajustée à la pente) se dessinent en pointillés sur leur série de base
  const dessus = flux.series.filter((s) => s.superpose);
  const series = flux.series.filter((s) => !s.superpose).map((s) => ({ ...s, dec: DECIMALES[s.cle] ?? 1 }));
  const versAllure = (data) => data.map((x) => (x != null && x >= 3 ? 3600 / x : null));
  const iv = series.findIndex((s) => s.cle === "vitesse");
  const pied = PIED.has(sport) && iv >= 0;
  if (pied) {
    const v = series[iv];
    series[iv] = { ...v, cle: "allure", nom: "Allure", unite: "/km", allure: true, data: versAllure(v.data) };
  }
  for (const d of dessus) {
    const base = series.find((s) => s.cle === d.superpose || (d.superpose === "vitesse" && s.cle === "allure"));
    if (!base) continue;
    base.dessus = { cle: d.cle, nom: pied ? "Allure ajustée" : d.nom, data: pied ? versAllure(d.data) : d.data };
  }
  const lignes = flux.temps.map((t, i) => {
    const l = { t, d: flux.distance?.[i] ?? null };
    for (const s of series) {
      l[s.cle] = s.data[i];
      if (s.dessus) l[s.dessus.cle] = s.dessus.data[i];
    }
    return l;
  });
  for (const s of series) {
    const vals = s.data.filter((x) => x != null);
    const tri = [...vals].sort((a, b) => a - b);
    s.moy = vals.reduce((a, b) => a + b, 0) / (vals.length || 1);
    // Allure moyenne = distance / temps : moyenne des vitesses, pas des allures instantanées
    if (s.allure) s.moy = 3600 / (vals.reduce((a, b) => a + 3600 / b, 0) / (vals.length || 1));
    s.min = tri[0];
    s.max = tri[tri.length - 1];
    // Le haut du graphe va jusqu'au pic (la courbe ne déborde pas) ; le bas reste resserré pour que
    // les arrêts n'écrasent pas la courbe (en allure, axe inversé : le haut est l'allure la plus rapide)
    let bas = s.allure ? s.min : quantile(tri, 0.02), haut = s.allure ? quantile(tri, 0.98) : s.max;
    const marge = (haut - bas) * 0.1 || Math.abs(haut) * 0.05 || 1;
    bas -= marge; haut += marge;
    if (s.min >= 0) bas = Math.max(0, bas);
    const pas = pasJoli(haut - bas, 3, s.allure ? PAS_ALLURE : null);
    s.domaine = [Math.floor(bas / pas) * pas, Math.ceil(haut / pas) * pas];
    s.ticks = graduations(s.domaine[0], s.domaine[1], pas);
    s.decAxe = Math.max(0, -Math.floor(Math.log10(pas) + 1e-9));
  }
  return { series, lignes };
}

const fmtVal = (s, v) => (v == null ? "—" : s.allure ? mmss(v) : nombre(v, s.dec));

// Une courbe : mémorisée pour ne pas tout redessiner pendant le survol
const Graphe = memo(function Graphe({ s, lignes, axe, ticksX, onSurvol, repere, zone, onGlisser }) {
  const id = `deg-${s.cle}`;
  // Glisser à la souris : du point d'appui au point de relâche, la portion à analyser
  const appui = useRef(null);
  const idx = (e) => (e?.activeTooltipIndex != null ? Number(e.activeTooltipIndex) : null);
  return (
    <div className="h-[132px] md:h-[150px] -mx-1 select-none" style={{ touchAction: "pan-y" }}
      onTouchEnd={() => onSurvol(null)} onTouchCancel={() => onSurvol(null)}>
      <CadreGraphique label={s.nom} width="100%" height="100%">
        <AreaChart data={lignes} syncId="seance" margin={{ top: 6, right: 0, bottom: 0, left: 0 }}
          onMouseMove={(e) => onSurvol(idx(e))}
          onMouseDown={(e) => { appui.current = idx(e); }}
          onMouseUp={(e) => {
            const a = appui.current, b = idx(e);
            appui.current = null;
            if (a != null && b != null && Math.abs(b - a) >= 3) onGlisser?.(Math.min(a, b), Math.max(a, b));
          }}
          onMouseLeave={() => { appui.current = null; onSurvol(null); }}>
          <defs>
            <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={s.couleur} stopOpacity={0.45} />
              <stop offset="100%" stopColor={s.couleur} stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <CartesianGrid {...grille} />
          <XAxis dataKey={axe} type="number" domain={["dataMin", "dataMax"]} {...axeX} ticks={ticksX} interval="preserveStartEnd"
            tickFormatter={(v) => (axe === "d" ? `${nombre(v, Number.isInteger(v) ? 0 : 1)} km` : chrono(v))} />
          <YAxis {...axeY} width={40} domain={s.domaine} ticks={s.ticks} reversed={!!s.allure} allowDataOverflow
            tickFormatter={(v) => (s.allure ? mmss(v) : nombre(v, Math.min(2, s.decAxe)))} />
          {zone && <ReferenceArea x1={zone[0]} x2={zone[1]} fill="currentColor" fillOpacity={0.1} stroke="currentColor" strokeOpacity={0.3} />}
          {/* Position montrée depuis le profil de dénivelé */}
          {repere != null && <ReferenceLine x={repere} stroke="currentColor" strokeOpacity={0.35} strokeWidth={1} />}
          <Tooltip content={() => null} cursor={{ stroke: "currentColor", strokeOpacity: 0.35, strokeWidth: 1 }} />
          <Area type="monotone" dataKey={s.cle} stroke={s.couleur} strokeWidth={1.8} fill={`url(#${id})`}
            baseValue={s.allure ? "dataMax" : "dataMin"} connectNulls={false} isAnimationActive={false}
            dot={false} activeDot={{ r: 4, strokeWidth: 2, stroke: "rgb(var(--surface))", fill: s.couleur }} />
          {/* Allure (ou vitesse) ajustée à la pente, en pointillés */}
          {s.dessus && (
            <Area type="monotone" dataKey={s.dessus.cle} stroke="currentColor" strokeOpacity={0.55} strokeWidth={1.2}
              strokeDasharray="3 3" fill="none" connectNulls={false} isAnimationActive={false} dot={false} activeDot={false} />
          )}
        </AreaChart>
      </CadreGraphique>
    </div>
  );
});

function Tuile({ label, valeur, unite, couleur }) {
  if (valeur == null || valeur === "—") return null;
  return (
    <div className="card px-3.5 py-3 min-w-0">
      <p className="text-[12px] text-label-2 truncate">{label}</p>
      <p className="text-[22px] leading-tight font-semibold chiffres truncate" style={couleur ? { color: couleur } : undefined}>
        {valeur}{unite && <span className="text-[13px] font-medium text-label-2 ml-0.5">{unite}</span>}
      </p>
    </div>
  );
}

const COULEURS_ZONES = ["rgb(var(--gray))", "rgb(var(--blue))", "rgb(var(--green))", "rgb(var(--orange))", "rgb(var(--red))"];

function ZonesFC({ zones }) {
  const total = zones.reduce((a, z) => a + (z.min_passees || 0), 0);
  if (!total) return null;
  return (
    <div className="card p-4 space-y-3">
      <h3 className="text-[15px] font-semibold">Zones cardiaques</h3>
      <div className="flex h-3 rounded-full overflow-hidden gap-[2px]">
        {zones.map((z, i) => z.min_passees > 0 && (
          <span key={i} style={{ width: `${(z.min_passees / total) * 100}%`, background: COULEURS_ZONES[i] }} />
        ))}
      </div>
      <div className="grid grid-cols-5 gap-1 text-center">
        {zones.map((z, i) => (
          <div key={i} className="min-w-0">
            <p className="text-[11px] font-semibold" style={{ color: COULEURS_ZONES[i] }}>Z{i + 1}</p>
            <p className="text-[13px] font-semibold chiffres">{fmtDuree(Math.round(z.min_passees * 60))}</p>
            <p className="text-[10px] text-label-2 chiffres truncate">
              {z.min == null ? `< ${z.max}` : z.max == null ? `≥ ${z.min}` : `${z.min}–${z.max}`}
            </p>
          </div>
        ))}
      </div>
    </div>
  );
}

function Squelette() {
  return (
    <div className="space-y-3 animate-pulse">
      {[0, 1, 2].map((i) => <div key={i} className="card h-[178px]" />)}
    </div>
  );
}

// Fiche détaillée d'une séance : chiffres clés, carte, zones et toutes les
// courbes synchronisées (FC, allure, cadence, altitude, oscillation, foulée…).
// Toucher ou survoler une courbe affiche la valeur au même instant sur toutes.
// Passer d'une séance à l'autre sans refermer la fiche : boutons, ou balayage horizontal de l'en-tête
function Voisines({ id, voisines, onChanger, children }) {
  const depart = useRef(null);
  const i = voisines?.findIndex((v) => v.id === id) ?? -1;
  const recente = i > 0 ? voisines[i - 1] : null;
  const ancienne = i >= 0 && i < voisines.length - 1 ? voisines[i + 1] : null;
  if (!onChanger || (!recente && !ancienne)) return children;
  const bouton = (cible, libelle, sens) => (
    <button type="button" disabled={!cible} onClick={() => onChanger(cible)}
      className="h-9 px-3 rounded-full bg-remplissage text-[13px] font-medium disabled:opacity-35 active:scale-95 transition flex items-center gap-1">
      {sens < 0 && <span aria-hidden>‹</span>}{libelle}{sens > 0 && <span aria-hidden>›</span>}
    </button>
  );
  return (
    <div className="space-y-2.5" style={{ touchAction: "pan-y" }}
      onTouchStart={(e) => { const t = e.touches[0]; depart.current = [t.clientX, t.clientY]; }}
      onTouchEnd={(e) => {
        if (!depart.current) return;
        const t = e.changedTouches[0], dx = t.clientX - depart.current[0], dy = t.clientY - depart.current[1];
        depart.current = null;
        if (Math.abs(dx) < 60 || Math.abs(dx) < 2 * Math.abs(dy)) return;
        const cible = dx < 0 ? ancienne : recente;
        if (cible) onChanger(cible);
      }}>
      {children}
      <div className="flex items-center justify-between gap-2 no-print">
        {bouton(recente, "Plus récente", -1)}
        <span className="text-[12px] text-label-2 chiffres">{i + 1} / {voisines.length}</span>
        {bouton(ancienne, "Plus ancienne", 1)}
      </div>
    </div>
  );
}

export default function FicheActivite({ activite: initiale, onClose, voisines, onChanger }) {
  const [a, setA] = useState(initiale);
  const [edition, setEdition] = useState(false);
  const [axe, setAxe] = useState("d");
  const [index, setIndex] = useState(null);
  // Portion analysée : indices de début et de fin dans les courbes
  const [portion, setPortion] = useState(null);
  const onGlisser = useCallback((i0, i1) => setPortion([i0, i1]), []);
  const s = sportInfo(a.sport);
  const det = a.details || {};

  const { data: bilan } = useBilan(a.id);
  // Étapes du plan retrouvées dans l’enregistrement : elles remplacent les répétitions devinées
  const etapesPlan = !!bilan?.execution && bilan.execution.mode !== "theorique";
  const { data: flux, isLoading } = useQuery({
    queryKey: ["flux", a.id], queryFn: () => getFlux(a.id), staleTime: 30 * 60 * 1000,
  });
  const prepa = useMemo(() => preparer(flux, a.sport), [flux, a.sport]);
  const axeEff = prepa && !flux.distance ? "t" : axe;
  // Curseur partagé avec le profil de dénivelé (sous la carte), repéré par la part du parcours
  const [depuisProfil, setDepuisProfil] = useState(false);
  const [posProfil, setPosProfil] = useState(null);
  const onSurvol = useCallback((i) => { setIndex(i); setDepuisProfil(false); }, []);
  // Repère de chaque ligne le long du parcours : distance, sinon temps (trous comblés)
  const reperes = useMemo(() => {
    if (!prepa) return null;
    const dist = !!flux.distance;
    let dernier = 0;
    const r = prepa.lignes.map((l) => { const v = dist ? l.d : l.t; if (v != null) dernier = v; return dernier; });
    return r.at(-1) ? r : null;
  }, [prepa, flux]);
  const onPositionProfil = useCallback((r) => {
    setDepuisProfil(true);
    setPosProfil(r);
    if (r == null || !reperes) { setIndex(null); return; }
    const cible = r * reperes.at(-1);
    let lo = 0, hi = reperes.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (reperes[mid] < cible) lo = mid + 1; else hi = mid; }
    setIndex(lo);
  }, [reperes]);
  const position = depuisProfil ? posProfil
    : index != null && reperes ? reperes[index] / reperes.at(-1) : null;
  const ticksX = useMemo(() => {
    if (!prepa) return undefined;
    const vals = prepa.lignes.map((l) => l[axeEff]).filter((v) => v != null);
    if (vals.length < 2) return undefined;
    const min = vals[0], max = vals[vals.length - 1];
    return graduations(min, max, pasJoli(max - min, window.innerWidth < 768 ? 4 : 7, axeEff === "t" ? PAS_TEMPS : null))
      .filter((v) => v > min);
  }, [prepa, axeEff]);
  const point = index != null ? prepa?.lignes[index] : null;
  // Bornes de la portion sur l'axe affiché (distance ou temps), trous de distance comblés
  const zone = useMemo(() => {
    if (!portion || !prepa) return null;
    const val = (i, sens) => {
      for (let k = i; k >= 0 && k < prepa.lignes.length; k += sens) if (prepa.lignes[k][axeEff] != null) return prepa.lignes[k][axeEff];
      return null;
    };
    const x1 = val(portion[0], 1), x2 = val(portion[1], -1);
    return x1 != null && x2 != null && x2 > x1 ? [x1, x2] : null;
  }, [portion, prepa, axeEff]);

  const pied = PIED.has(a.sport);
  // Données essentielles seulement ; foulée, pas, dérive… restent dans les analyses
  // Comme Strava : temps et allure en mouvement (pauses enlevées), puis le temps total
  const mv = enMouvement(a, flux);
  // Moyenne d'allure / de vitesse des courbes = celle des tuiles (distance / temps de déplacement)
  const moyenne = (serie) => (serie.cle === "allure" && mv.allure) || (serie.cle === "vitesse" && mv.vitesse) || serie.moy;
  const tuiles = [
    ["Distance", a.distance_km != null ? nombre(a.distance_km, 2) : null, "km"],
    [mv.pause ? "Temps de déplacement" : "Durée", mv.duree ? fmtDuree(mv.duree) : null],
    pied ? ["Allure moy.", mv.allure ? mmss(mv.allure) : null, "/km"]
      : ["Vitesse moy.", mv.vitesse ? nombre(mv.vitesse) : null, "km/h"],
    ["Dénivelé +", a.dplus_m || null, "m"],
    ["Calories", a.calories ? nombre(a.calories, 0) : null, "kcal"],
    ["Temps total", mv.pause ? fmtDuree(a.duree_sec) : null],
    // Équivalent sur le plat (course et trail avec altitude)
    ["Allure ajustée", allureAjustee(a, flux) ? mmss(allureAjustee(a, flux)) : null, "/km"],
    ["FC moyenne", a.fc_moyenne_bpm, "bpm", "rgb(var(--pink))"],
    ["FC max", a.fc_max_bpm, "bpm", "rgb(var(--pink))"],
    [a.rpe_estime ? "Effort estimé" : "Effort", a.rpe != null ? a.rpe : null, "/10"],
    // Puissance : utile à vélo seulement (estimée par la montre en course)
    ["Puissance moy.", !pied && det.puissance_moy_w ? Math.round(det.puissance_moy_w) : null, "W"],
  ].filter((t) => t[1] != null);

  return (
    <>
      <Feuille large onClose={onClose} titre={a.sport_label || s.label}
        action={<button type="button" className="btn-texte" onClick={() => setEdition(true)}>Modifier</button>}>

        <Voisines id={a.id} voisines={voisines} onChanger={onChanger}><EnteteFiche a={a} /></Voisines>

        <Sommaire selecteur="h3.font-semibold:not(.uppercase), h2.tracking-tight" minimum={4} />

        <BilanSeance a={a} onChange={setA} />

        {tuiles.length > 0 && (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5">
            {tuiles.map(([l, v, u, c]) => <Tuile key={l} label={l} valeur={v} unite={u} couleur={c} />)}
          </div>
        )}

        {det.trace && (
          <div id={ancre(a.id, "carte")} className="scroll-mt-16">
            <CarteTrace activiteId={a.id} position={position} onPosition={onPositionProfil} titre={a.titre || a.sport_label || s.label} sport={a.sport}
              cardio={prepa?.lignes} />
          </div>
        )}

        <PrevuRealise id={a.id} />

        <RespectPlan id={a.id} total={flux?.decoupage?.splits?.at(-1)?.fin_km} onPosition={onPositionProfil} />

        <Intervalles intervalles={etapesPlan || ["footing", "recuperation", "sortie_longue"].includes(a.type_seance?.cle) ? null : flux?.intervalles} total={flux?.decoupage?.splits?.at(-1)?.fin_km} onPosition={onPositionProfil} />

        <Decoupage decoupage={flux?.decoupage} sport={a.sport} onPosition={onPositionProfil} />

        {Array.isArray(det.zones_fc) && <ZonesFC zones={det.zones_fc} />}

        {det.trace && <div id={ancre(a.id, "parcours")} className="empty:hidden scroll-mt-16"><MemeParcours activite={a} /></div>}
        <div id={ancre(a.id, "segments")} className="empty:hidden scroll-mt-16"><SegmentsSeance activite={a} avecTrace={!!det.trace} /></div>

        {prepa && <Repartition activite={a} lignes={prepa.lignes} pied={pied} />}

        {prepa && <Comparer activite={a} flux={flux} />}

        <section className="space-y-3">
          <div className="flex items-center justify-between gap-3 px-1">
            <h2 className="text-[20px] font-bold tracking-tight">Courbes</h2>
            {prepa && flux.distance && (
              <Segmente className="w-[180px]" valeur={axe} onChange={setAxe}
                options={[["d", "Distance"], ["t", "Temps"]]} />
            )}
          </div>

          {/* Repère commun : position du doigt / de la souris sur les courbes */}
          {prepa && (
            <p className="px-1 -mt-1 text-[13px] text-label-2 chiffres h-4">
              {point
                ? `${point.d != null ? `${nombre(point.d, 2)} km · ` : ""}${chrono(point.t)}`
                : `${APPUIE} une courbe pour lire les valeurs`}
            </p>
          )}

          {prepa && prepa.lignes.length > 12 && (portion
            ? <Portion activite={a} lignes={prepa.lignes} portion={portion} onChange={setPortion} pied={pied} />
            : (
              <button type="button" className="btn-gris btn-sm"
                onClick={() => { const n = prepa.lignes.length - 1; setPortion([Math.round(n / 3), Math.round((2 * n) / 3)]); }}>
                Analyser une portion
              </button>
            ))}

          {isLoading ? <Squelette /> : prepa ? (
            <div className="grid gap-3">
              {/* L'altitude est déjà montrée par le profil sous la carte */}
              {prepa.series.filter((serie) => !(det.trace && serie.cle === "altitude")).map((serie) => {
                const v = point ? point[serie.cle] : null;
                return (
                  <div key={serie.cle} className="card px-4 pt-3 pb-2">
                    <div className="flex items-baseline justify-between gap-3">
                      <h3 className="text-[13px] font-semibold uppercase tracking-[0.02em] truncate" style={{ color: serie.couleur }}>
                        {serie.nom}
                        {serie.allure && <span className="ml-1.5 normal-case font-normal text-label-2">plus vite en haut</span>}
                      </h3>
                      <p className="text-[12px] text-label-2 chiffres shrink-0">
                        {point ? "" : serie.allure
                          ? `moy. ${mmss(moyenne(serie))} · meilleure ${mmss(serie.min)}`
                          : `moy. ${fmtVal(serie, moyenne(serie))} · max ${fmtVal(serie, serie.max)}`}
                      </p>
                    </div>
                    <p className="text-[24px] font-semibold leading-tight chiffres">
                      {fmtVal(serie, point ? v : moyenne(serie))}
                      <span className="text-[13px] font-medium text-label-2 ml-1">{serie.unite}</span>
                    </p>
                    <Graphe s={serie} lignes={prepa.lignes} axe={axeEff} ticksX={ticksX} onSurvol={onSurvol} zone={zone} onGlisser={onGlisser}
                      repere={depuisProfil && point ? point[axeEff] : null} />
                  </div>
                );
              })}
              {flux.source === "trace" && (
                <p className="text-[12px] text-label-2 px-1">
                  Courbes recalculées depuis le tracé GPS. Les séances reçues d'Intervals.icu affichent aussi la FC, la cadence, l'oscillation verticale, la foulée…
                </p>
              )}
            </div>
          ) : (
            <div className="card p-5 text-center space-y-1">
              <p className="text-[28px]">📈</p>
              <p className="text-[15px] font-semibold">Pas de courbes pour cette séance</p>
              <p className="text-[13px] text-label-2">
                {flux?.sans_heures
                  ? "Le tracé GPS ne contient pas d'heures : la vitesse et le découpage ne peuvent pas être calculés."
                  : "Elles viennent d'Intervals.icu (séances de ta montre) ou d'un tracé GPS importé."}
              </p>
            </div>
          )}
          {flux?.avertissement && <p className="text-[12px] text-ios-orange px-1">{flux.avertissement}</p>}
        </section>

        <div className="no-print grid gap-2.5 sm:grid-cols-2">
          <Partager activite={a} avecTrace={!!det.trace} flux={flux} />
          <BoutonPDF />
          {a.id != null && <EcartCalculs activiteId={a.id} />}
        </div>

        {a.notes && (
          <div className="card p-4">
            <h3 className="text-[13px] text-label-2 mb-1">Notes</h3>
            <p className="text-[15px] whitespace-pre-line">{a.notes}</p>
          </div>
        )}
      </Feuille>

      {edition && (
        <ModalActivite activite={a} onClose={() => setEdition(false)}
          onEnregistre={(maj) => maj?.id && setA(maj)}
          onSupprime={onClose} />
      )}
    </>
  );
}
