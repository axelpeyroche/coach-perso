import { useState } from "react";
import clsx from "clsx";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { useMesures } from "./Forme";
import StatTile from "./StatTile";
import Feuille from "./Feuille";
import { fmtDate, fmtDuree, nombre } from "../carnet";
import { useMontre } from "../montre";
import { getChronologieNuit } from "../api";

// Phases de la nuit (champs personnalisés d'Intervals.icu remplis par Companion ou la marque de la montre), en heures.
// Repères : part de la nuit chez l'adulte.
export const PHASES = [
  { cle: "sommeil_profond", label: "Profond", couleur: "rgb(var(--indigo))", repere: [13, 23] },
  { cle: "sommeil_leger", label: "Léger", couleur: "rgb(var(--blue))", repere: [45, 60] },
  { cle: "sommeil_paradoxal", label: "Paradoxal", couleur: "rgb(var(--cyan))", repere: [20, 25] },
];
// Temps éveillé pendant la nuit : hors des phases
export const EVEIL = { cle: "sommeil_eveil", label: "Éveillé", couleur: "#FF7A6B" };
export const hm = (h) => fmtDuree(Math.round(h * 60) * 60).replace(/^(\d+)h(\d+)$/, "$1 h $2");
// Heure de la journée (le coucher après minuit est stocké en 24 + h)
export const heure = (h) => {
  const m = Math.round(h * 60) % 1440;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")}`;
};

// Niveaux de l'app Santé
function niveau(score) {
  if (score >= 96) return "Très élevé";
  if (score >= 80) return "Élevé";
  if (score >= 70) return "OK";
  if (score >= 50) return "Bas";
  return "Très bas";
}

// Anneau : la part colorée = le score sur 100, répartie entre les phases selon leur durée
function Anneau({ score, parts }) {
  const r = 50, c = 2 * Math.PI * r, ecart = parts.length > 1 ? 6 : 0;
  const rempli = (c * Math.min(score ?? 100, 100)) / 100;
  let debut = 0;
  return (
    <div className="relative w-[52px] h-[52px] lg:w-[60px] lg:h-[60px] shrink-0">
      <svg viewBox="0 0 120 120" className="w-full h-full -rotate-90" aria-hidden>
        <circle cx="60" cy="60" r={r} fill="none" stroke="currentColor" strokeWidth="16" className="text-remplissage" />
        {parts.map((p) => {
          const long = Math.max(rempli * p.part - ecart, 1);
          const el = (
            <circle key={p.cle} cx="60" cy="60" r={r} fill="none" stroke={p.couleur} strokeWidth="16" strokeLinecap="round"
              strokeDasharray={`${long} ${c}`} strokeDashoffset={-debut - ecart / 2} />
          );
          debut += rempli * p.part;
          return el;
        })}
      </svg>
      <span className="absolute inset-0 flex items-center justify-center font-rounded text-[17px] lg:text-[20px] font-bold tracking-[-0.02em] chiffres">
        {score != null ? Math.round(score) : "—"}
      </span>
    </div>
  );
}

// Chronologie : une ligne par phase (éveil en haut, profond en bas), comme l'app Santé.
// Les heures sont locales sans fuseau : lues telles quelles par le navigateur.
const LIGNES = { eveil: 0, paradoxal: 1, leger: 2, profond: 3 };
export const COULEUR_SEG = { eveil: EVEIL.couleur, paradoxal: "rgb(var(--cyan))", leger: "rgb(var(--blue))", profond: "rgb(var(--indigo))" };
const minutes = (iso) => new Date(iso).getTime() / 60000;

export function Hypnogramme({ segments }) {
  const t0 = minutes(segments[0][0]);
  const t1 = Math.max(...segments.map((s) => minutes(s[1])));
  const duree = t1 - t0;
  if (!(duree > 0)) return null;
  const x = (t) => (100 * (t - t0)) / duree;
  // Heures pleines, une sur deux au-delà de 9 h de nuit
  const pas = duree > 540 ? 2 : 1;
  const reperes = [];
  for (let t = Math.ceil(t0 / 60) * 60; t < t1; t += 60) {
    const d = new Date(t * 60000);
    if (d.getMinutes() === 0 && d.getHours() % pas === 0 && x(t) > 4 && x(t) < 96) reperes.push({ x: x(t), h: d.getHours() });
  }
  return (
    <div className="mt-2" role="img" aria-label="Chronologie des phases de la nuit">
      <svg viewBox="0 0 100 40" preserveAspectRatio="none" className="w-full h-14 lg:h-16 block" aria-hidden>
        {[0, 1, 2, 3].map((l) => <rect key={l} x="0" y={l * 10 + 4.6} width="100" height="0.8" className="fill-remplissage" />)}
        {segments.map(([a, b, phase], i) => (
          <rect key={i} x={x(minutes(a))} y={LIGNES[phase] * 10 + 1} width={Math.max(x(minutes(b)) - x(minutes(a)), 0.3)} height="8"
            fill={COULEUR_SEG[phase]} />
        ))}
      </svg>
      <div className="relative h-4 text-[10px] lg:text-[11px] text-label-2 chiffres" aria-hidden>
        {reperes.map((r) => (
          <span key={r.x} className="absolute -translate-x-1/2 top-0.5" style={{ left: `${r.x}%` }}>{r.h} h</span>
        ))}
      </div>
    </div>
  );
}

// Résumé : une tuile pour la dernière nuit, avec le score, la chronologie des phases et leur durée
export default function SommeilNuit() {
  const { data } = useMesures();
  const [infos, setInfos] = useState(false);
  const m = useMontre();
  const derniers = data ? ["sommeil", "score_sommeil", ...PHASES.map((f) => f.cle), EVEIL.cle, "coucher", "lever"]
    .map((t) => data[t]?.derniere?.jour).filter(Boolean).sort() : [];
  const jour = derniers.at(-1);
  // Seulement la nuit récente (3 jours) : l'historique est dans Analyses
  const recent = !!jour && (Date.now() - new Date(jour)) / 86400000 <= 3;
  const { data: chrono } = useQuery({
    queryKey: ["sommeil-chronologie", jour], queryFn: () => getChronologieNuit(jour),
    enabled: recent, staleTime: 5 * 60_000,
  });
  if (!data || !recent) return null;
  const du = (t) => data[t]?.points?.find((p) => p.jour === jour)?.valeur ?? null;
  const segments = chrono?.jour === jour ? chrono.segments : [];

  const score = du("score_sommeil");
  const duree = du("sommeil");
  // Durées : champs de la montre, sinon la somme des segments de la chronologie
  const parSegments = {};
  for (const [a, b, phase] of segments) parSegments[phase] = (parSegments[phase] ?? 0) + (minutes(b) - minutes(a)) / 60;
  const dePhase = { sommeil_profond: "profond", sommeil_leger: "leger", sommeil_paradoxal: "paradoxal", sommeil_eveil: "eveil" };
  const h = (cle) => du(cle) ?? parSegments[dePhase[cle]] ?? null;
  const phases = PHASES.map((f) => ({ ...f, h: h(f.cle) })).filter((f) => f.h != null);
  const eveil = h(EVEIL.cle);
  // Parts de la nuit : les phases et le temps éveillé
  if (phases.length && eveil) phases.push({ ...EVEIL, h: eveil });
  const totalPhases = phases.reduce((t, f) => t + f.h, 0);
  const parts = phases.map((f) => ({ ...f, part: f.h / totalPhases }));
  const moy = data.sommeil?.moy_28j;
  const fc = du("fc_sommeil");
  const coucher = du("coucher"), lever = du("lever");

  const ecartMoy = moy != null && duree != null ? Math.round((duree - moy) * 60) : null;

  return (
    <div className="min-w-0 grid">
      <StatTile label={`Nuit · ${fmtDate(jour, { weekday: "short", day: "numeric", month: "short" })}`} color="indigo">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <p className="font-rounded text-[26px] lg:text-[30px] leading-8 lg:leading-9 font-bold tracking-[-0.02em] chiffres truncate">{duree != null ? hm(duree) : "—"}</p>
            <p className="text-[12px] lg:text-[13px] text-label-2 truncate">
              {[ecartMoy == null ? null : Math.abs(ecartMoy) < 5 ? "= moy. 28 j" : `${ecartMoy > 0 ? "+" : "−"}${hm(Math.abs(ecartMoy) / 60)} / 28 j`,
                fc != null ? `FC ${nombre(fc, 0)}` : null].filter(Boolean).join(" · ")}
            </p>
            {(coucher != null || lever != null) && (
              <p className="flex flex-wrap gap-x-2 text-[12px] lg:text-[13px] chiffres mt-0.5">
                {coucher != null && <span className="whitespace-nowrap"><span className="text-label-2">Coucher </span><span className="font-semibold">{heure(coucher)}</span></span>}
                {lever != null && <span className="whitespace-nowrap"><span className="text-label-2">Lever </span><span className="font-semibold">{heure(lever)}</span></span>}
              </p>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <div className="text-right">
              <p className="text-[11px] lg:text-[12px] text-label-2">Score de sommeil</p>
              <p className="font-rounded text-[15px] lg:text-[17px] font-bold tracking-[-0.01em]">{score != null ? niveau(score) : "—"}</p>
            </div>
            <Anneau score={score} parts={parts.length ? parts : [{ cle: "nuit", couleur: "rgb(var(--indigo))", part: 1 }]} />
          </div>
        </div>

        {segments.length > 1 ? (
          <Hypnogramme segments={segments} />
        ) : phases.length > 0 && (
          <div className="flex h-1.5 lg:h-2 gap-0.5 rounded-full overflow-hidden mt-3 mb-1" aria-hidden>
            {phases.map((f) => <span key={f.cle} style={{ width: `${(100 * f.h) / totalPhases}%`, background: f.couleur }} />)}
          </div>
        )}

        {phases.length > 0 && (
          <ul className="grid grid-cols-4 gap-1 mt-1">
            {phases.map((f) => {
              const pct = (100 * f.h) / totalPhases;
              const hors = f.repere && (pct < f.repere[0] || pct > f.repere[1]);
              return (
                <li key={f.cle} className="min-w-0"
                  title={f.repere ? `${Math.round(pct)} % · repère ${f.repere[0]} à ${f.repere[1]} %` : "Temps éveillé entre l'endormissement et le réveil"}>
                  <span className="flex items-center gap-1 text-[11px] lg:text-[12px] text-label-2 truncate">
                    <span className="w-1.5 h-1.5 lg:w-2 lg:h-2 rounded-full shrink-0" style={{ background: f.couleur }} aria-hidden />{f.label}
                  </span>
                  <span className="flex flex-wrap items-baseline gap-x-1.5 chiffres">
                    <span className={clsx("text-[14px] lg:text-[15px] font-semibold whitespace-nowrap", hors && "text-ios-orange")}>{hm(f.h)}</span>
                    <span className="text-[11px] lg:text-[12px] text-label-2 whitespace-nowrap">{Math.max(Math.round(pct), 1)} %</span>
                  </span>
                </li>
              );
            })}
          </ul>
        )}

        <button onClick={() => setInfos((v) => !v)} aria-expanded={infos} aria-label="À propos du score de sommeil"
          className="mt-auto pt-2 self-start text-[12px] text-label-2 truncate">
          {score != null ? m.source : "score non reçu"} · <span className="text-brand">ⓘ</span>
        </button>
      </StatTile>

      {infos && (
        <Feuille titre="Score de sommeil" onClose={() => setInfos(false)}>
          <div className="space-y-3 text-[15px] leading-[21px] text-label-2">
            <p>Le score mesure la nature réparatrice de ta nuit, sur 100 : Très élevé (96 à 100), Élevé (80 à 95), OK (70 à 79),
              Bas (50 à 69), Très bas (moins de 50). La partie colorée de l'anneau correspond au score, répartie selon le temps passé dans chaque phase.</p>
            <p>Repères chez l'adulte (part de la nuit) : profond 13 à 23 %, léger 45 à 60 %, paradoxal 20 à 25 %. Une durée en orange sort de son repère.
              Profond : récupération physique et immunité. Paradoxal : mémoire et équilibre émotionnel. Léger : transition entre les deux.</p>
            {m.apple ? (
              <p>Apple ne partage son propre score avec aucune autre app : celui-ci est calculé par Intervals Companion,
                il peut différer de quelques points de l'app Santé, et le détail « Interruptions » n'est pas disponible.</p>
            ) : (
              <p>Score et phases sont ceux calculés par {m.source}, transmis par Intervals.icu.</p>
            )}
            <p>La frise montre l'enchaînement des phases au fil de la nuit : éveil en haut, puis paradoxal, léger et profond.
              Le temps « Éveillé » (en rouge) n'est pas compté dans la durée de la nuit ; les pourcentages se calculent sur la nuit entière, éveil compris.</p>
            <Link to="/analyses#sommeil" onClick={() => setInfos(false)} className="inline-block text-brand">Voir l'évolution dans Analyses →</Link>
          </div>
        </Feuille>
      )}
    </div>
  );
}
