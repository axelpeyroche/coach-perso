import { useState } from "react";
import clsx from "clsx";
import { useQuery } from "@tanstack/react-query";
import Card from "./Card";
import Aide from "./Aide";
import { Segmente } from "./ui";
import { Hypnogramme, COULEUR_SEG, hm } from "./SommeilNuit";
import { getAnalyseSommeil } from "../api";
import { fmtDate, nombre } from "../carnet";
import { useMontre } from "../montre";

// Analyses tirées de la chronologie des phases (champ « SleepStages » d'Intervals Companion) :
// architecture de la nuit, réveils, nuits côte à côte, nuit type, lien avec l'entraînement, phase au réveil
const INDIGO = "rgb(var(--indigo))";
const NOMS = { profond: "Profond", leger: "Léger", paradoxal: "Paradoxal", eveil: "Éveillé" };
const ORDRE = ["profond", "leger", "paradoxal", "eveil"];

const court = (iso) => fmtDate(iso, { weekday: "short", day: "numeric", month: "short" });
const hhmm = (iso) => { const d = new Date(iso); return `${d.getHours()} h ${String(d.getMinutes()).padStart(2, "0")}`; };
const duree = (min) => (min == null ? "—" : min < 60 ? `${Math.round(min)} min` : hm(min / 60));
const pluriel = (n, mot) => `${n} ${mot}${n > 1 ? "s" : ""}`;

function Entete({ titre, sujet, sousTitre }) {
  return (
    <div className="mb-3 min-w-0">
      <p className="text-[13px] font-semibold flex items-center gap-1" style={{ color: INDIGO }}>{titre}<Aide sujet={sujet} /></p>
      {sousTitre && <p className="text-[13px] text-label-2">{sousTitre}</p>}
    </div>
  );
}
const Vide = ({ children }) => <p className="text-[15px] text-label-2">{children}</p>;
const Note = ({ children }) => <p className="text-[12px] text-label-2 mt-3">{children}</p>;

function Legende() {
  return (
    <ul className="flex flex-wrap gap-x-3 gap-y-1 text-[12px] text-label-2 mt-2">
      {ORDRE.map((p) => (
        <li key={p} className="flex items-center gap-1"><span className="w-2 h-2 rounded-full" style={{ background: COULEUR_SEG[p] }} aria-hidden />{NOMS[p]}</li>
      ))}
    </ul>
  );
}

// Un chiffre de la dernière nuit, sa moyenne sur la période, en orange s'il sort de son repère
function Chiffre({ label, valeur, moy, hors, repere }) {
  return (
    <div className="min-w-0" title={repere}>
      <p className="text-[12px] text-label-2 truncate">{label}</p>
      <p className={clsx("font-rounded text-[20px] leading-7 font-bold tracking-[-0.02em] chiffres truncate", hors && "text-ios-orange")}>{valeur}</p>
      {moy && <p className="text-[11px] text-label-2 chiffres truncate">moy. {moy}</p>}
    </div>
  );
}

// ── Architecture de la dernière nuit ───────────────────────────────────────
function Architecture({ n, moy, nb }) {
  const m = (v, f) => (nb > 1 && v != null ? f(v) : null);
  return (
    <Card>
      <Entete titre="Architecture de la nuit" sujet="architecture_nuit" sousTitre={`${court(n.jour)} · endormi à ${hhmm(n.endormissement)}, dernier sommeil à ${hhmm(n.reveil)}`} />
      <Hypnogramme segments={n.segments} />
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-3 gap-y-3 mt-2">
        <Chiffre label="Temps endormi" valeur={duree(n.sommeil_min)} moy={m(moy.sommeil_min, duree)} />
        <Chiffre label="Cycles" valeur={n.cycles ? `${n.cycles}${n.cycle_min ? ` · ${n.cycle_min} min` : ""}` : "—"}
          moy={m(moy.cycles, (v) => `${nombre(v, 1)}${moy.cycle_min ? ` · ${nombre(moy.cycle_min, 0)} min` : ""}`)}
          hors={n.cycles > 0 && n.cycles < 4} repere="Repère : 4 à 6 cycles de 70 à 110 min" />
        <Chiffre label="Profond en début de nuit" valeur={n.profond_debut_pct != null ? `${n.profond_debut_pct} %` : "—"}
          moy={m(moy.profond_debut_pct, (v) => `${nombre(v, 0)} %`)}
          hors={n.profond_debut_pct != null && n.profond_debut_pct < 40} repere="Part du profond dans le premier tiers de la nuit. Repère : plus de la moitié" />
        <Chiffre label="Premier profond" valeur={n.delai_profond_min != null ? `après ${duree(n.delai_profond_min)}` : "—"}
          moy={m(moy.delai_profond_min, (v) => duree(v))} repere="Délai entre l'endormissement et le premier sommeil profond" />
        <Chiffre label="Premier paradoxal" valeur={n.delai_paradoxal_min != null ? `après ${duree(n.delai_paradoxal_min)}` : "—"}
          moy={m(moy.delai_paradoxal_min, (v) => duree(v))}
          hors={n.delai_paradoxal_min != null && (n.delai_paradoxal_min < 45 || n.delai_paradoxal_min > 150)} repere="Repère : 60 à 120 min après l'endormissement" />
        <Chiffre label="Paradoxal en fin de nuit" valeur={n.paradoxal_fin_pct != null ? `${n.paradoxal_fin_pct} %` : "—"}
          moy={m(moy.paradoxal_fin_pct, (v) => `${nombre(v, 0)} %`)} repere="Part du paradoxal dans le dernier tiers de la nuit. Il s'allonge normalement vers le matin" />
        <Chiffre label="Efficacité" valeur={n.efficacite != null ? `${nombre(n.efficacite, 0)} %` : "—"}
          moy={m(moy.efficacite, (v) => `${nombre(v, 0)} %`)}
          hors={n.efficacite != null && n.efficacite < 85} repere="Temps endormi sur le temps total de la nuit. Repère : 85 % et plus" />
        <Chiffre label="Dernier sommeil" valeur={NOMS[n.phase_reveil] ?? "—"} repere="Phase juste avant le réveil" />
      </div>
      <Note>{nb > 1 ? `Moyennes sur ${pluriel(nb, "nuit")}. ` : ""}Un chiffre en orange sort de son repère habituel chez l'adulte. La montre estime les phases : la tendance sur plusieurs nuits compte plus qu'une nuit isolée.</Note>
    </Card>
  );
}

// ── Réveils nocturnes ──────────────────────────────────────────────────────
function Reveils({ nuits, moy }) {
  const n = nuits.at(-1);
  const max = Math.max(...nuits.map((x) => x.eveil_min), 10);
  return (
    <Card>
      <Entete titre="Réveils nocturnes" sujet="reveils_nocturnes" sousTitre={`${court(n.jour)} · entre l'endormissement et le dernier sommeil`} />
      <div className="grid grid-cols-3 gap-3">
        <Chiffre label="Réveils" valeur={n.reveils} moy={nuits.length > 1 && moy.reveils != null ? nombre(moy.reveils, 1) : null} />
        <Chiffre label="De 5 min et plus" valeur={n.reveils_longs} hors={n.reveils_longs >= 2}
          moy={nuits.length > 1 && moy.reveils_longs != null ? nombre(moy.reveils_longs, 1) : null} />
        <Chiffre label="Temps éveillé" valeur={duree(n.eveil_min)} hors={n.eveil_min >= 30}
          moy={nuits.length > 1 && moy.eveil_min != null ? duree(moy.eveil_min) : null} />
      </div>
      {n.heures_reveils.length > 0 && (
        <p className="text-[13px] mt-3"><span className="text-label-2">Réveils longs à </span>
          <span className="font-semibold chiffres">{n.heures_reveils.map(hhmm).join(", ")}</span>
          {n.reveil_max_min > 0 && <span className="text-label-2"> · le plus long : {duree(n.reveil_max_min)}</span>}
        </p>
      )}
      {nuits.length > 1 && (
        <div className="mt-4" role="img" aria-label="Temps éveillé de chaque nuit">
          <div className="flex items-end gap-1 h-16">
            {nuits.map((x) => (
              <span key={x.jour} className="flex-1 rounded-t-sm min-h-[2px]" title={`${court(x.jour)} : ${duree(x.eveil_min)}, ${pluriel(x.reveils, "réveil")}`}
                style={{ height: `${(100 * x.eveil_min) / max}%`, background: COULEUR_SEG.eveil, opacity: x.jour === n.jour ? 1 : 0.55 }} />
            ))}
          </div>
          <div className="flex justify-between text-[11px] text-label-2 mt-1"><span>{court(nuits[0].jour)}</span><span>{court(n.jour)}</span></div>
        </div>
      )}
      <Note>Quelques réveils très courts font partie d'une nuit normale et ne laissent aucun souvenir. Ce sont les réveils de 5 min et plus qui fragmentent le sommeil.</Note>
    </Card>
  );
}

// ── Nuits côte à côte : une frise par nuit, alignées sur l'horloge ─────────
const minuit = (jour) => new Date(`${jour}T00:00:00`).getTime();
const pos = (iso, jour) => (new Date(iso).getTime() - minuit(jour)) / 60000;   // minutes depuis minuit du jour du réveil

function CoteACote({ nuits }) {
  const liste = nuits.slice(-14);
  const d0 = Math.floor(Math.min(...liste.map((n) => pos(n.segments[0][0], n.jour))) / 60) * 60;
  const d1 = Math.ceil(Math.max(...liste.map((n) => Math.max(...n.segments.map((s) => pos(s[1], n.jour))))) / 60) * 60;
  const x = (m) => (100 * (m - d0)) / (d1 - d0);
  const heures = [];
  for (let h = d0; h <= d1; h += 120) heures.push(h);
  return (
    <Card>
      <Entete titre="Nuits côte à côte" sujet="nuits_cote_a_cote" sousTitre={`${pluriel(liste.length, "dernière")} ${liste.length > 1 ? "nuits" : "nuit"}, alignées sur l'heure`} />
      <div className="space-y-1.5">
        {liste.map((n) => (
          <div key={n.jour} className="flex items-center gap-2">
            <span className="w-[68px] shrink-0 text-[11px] text-label-2 truncate">{court(n.jour)}</span>
            <div className="relative flex-1 h-3.5 rounded-sm bg-remplissage overflow-hidden" role="img"
              aria-label={`${court(n.jour)} : ${duree(n.sommeil_min)} de sommeil, ${pluriel(n.reveils, "réveil")}`}>
              {n.segments.map(([a, b, p], i) => (
                <span key={i} className="absolute top-0 bottom-0"
                  style={{ left: `${x(pos(a, n.jour))}%`, width: `${Math.max(x(pos(b, n.jour)) - x(pos(a, n.jour)), 0.2)}%`, background: COULEUR_SEG[p] }} />
              ))}
            </div>
            <span className="w-[52px] shrink-0 text-right text-[11px] chiffres">{duree(n.sommeil_min)}</span>
          </div>
        ))}
        <div className="flex items-center gap-2" aria-hidden>
          <span className="w-[68px] shrink-0" />
          <div className="relative flex-1 h-4 text-[10px] text-label-2 chiffres">
            {heures.map((h) => (
              <span key={h} className="absolute -translate-x-1/2 whitespace-nowrap" style={{ left: `${x(h)}%` }}>{((h / 60) % 24 + 24) % 24} h</span>
            ))}
          </div>
          <span className="w-[52px] shrink-0" />
        </div>
      </div>
      <Legende />
      <Note>Des frises qui commencent et finissent au même endroit : des horaires réguliers. Du rouge au milieu : une nuit hachée.</Note>
    </Card>
  );
}

// ── Nuit type : part des nuits passées dans chaque phase, heure par heure ──
function NuitType({ profil, nb }) {
  return (
    <Card>
      <Entete titre="Nuit type" sujet="nuit_type" sousTitre={`à chaque heure, la phase où tu te trouves le plus souvent · ${pluriel(nb, "nuit")}`} />
      <div className="flex items-end gap-px h-24" role="img" aria-label="Répartition des phases selon l'heure de la nuit">
        {profil.map((t) => {
          const total = ORDRE.reduce((s, p) => s + t[p], 0);
          return (
            <span key={t.h} className="flex-1 flex flex-col-reverse rounded-t-[1px] overflow-hidden" style={{ height: `${Math.min(total, 100)}%` }}
              title={`${t.h.replace(":", " h ")} : ${ORDRE.filter((p) => t[p] >= 1).map((p) => `${NOMS[p].toLowerCase()} ${Math.round((100 * t[p]) / total)} %`).join(", ")}`}>
              {ORDRE.map((p) => t[p] > 0 && <span key={p} style={{ height: `${(100 * t[p]) / total}%`, background: COULEUR_SEG[p] }} />)}
            </span>
          );
        })}
      </div>
      <div className="relative h-4 text-[10px] text-label-2 chiffres mt-0.5" aria-hidden>
        {profil.map((t, i) => t.h.endsWith(":00") && Number(t.h.slice(0, 2)) % 2 === 0 && i > 0 && i < profil.length - 2 && (
          <span key={t.h} className="absolute -translate-x-1/2 whitespace-nowrap" style={{ left: `${(100 * i) / profil.length}%` }}>{Number(t.h.slice(0, 2))} h</span>
        ))}
      </div>
      <Legende />
      <Note>La hauteur d'une barre : la part des nuits où tu dors déjà (ou encore) à cette heure. Le profond se concentre normalement au début, le paradoxal vers le matin.</Note>
    </Card>
  );
}

// ── Sommeil après l'entraînement ───────────────────────────────────────────
const LIGNES = [
  ["sommeil_min", "Durée de sommeil", duree],
  ["profond_min", "Sommeil profond", duree],
  ["reveils", "Réveils", (v) => nombre(v, 1)],
  ["eveil_min", "Temps éveillé", duree],
  ["efficacite", "Efficacité", (v) => `${nombre(v, 0)} %`],
];

function Comparaison({ titre, c, avec, sans }) {
  return (
    <div className="min-w-0">
      <p className="text-[13px] font-semibold mb-1">{titre}</p>
      {!c?.pret ? (
        <p className="text-[13px] text-label-2">Il faut au moins {c?.minimum ?? 3} nuits de chaque côté : {c?.avec ?? 0} {avec}, {c?.sans ?? 0} {sans} pour l'instant.</p>
      ) : (
        <table className="w-full text-[13px] chiffres">
          <thead>
            <tr className="text-[11px] text-label-2">
              <th className="text-left font-normal" />
              <th className="text-right font-normal pb-1">{avec} ({c.avec})</th>
              <th className="text-right font-normal pb-1">{sans} ({c.sans})</th>
            </tr>
          </thead>
          <tbody>
            {LIGNES.map(([cle, nom, f]) => (
              <tr key={cle} className="border-t-[0.5px] border-separateur">
                <td className="py-1 text-label-2">{nom}</td>
                <td className="py-1 text-right font-semibold">{c.moy_avec[cle] != null ? f(c.moy_avec[cle]) : "—"}</td>
                <td className="py-1 text-right">{c.moy_sans[cle] != null ? f(c.moy_sans[cle]) : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

// Les deux comparaisons demandent 3 nuits de chaque côté : la période se choisit ici (28, 60 ou 90 jours),
// sans toucher aux autres cartes, qui restent sur 28 jours
const PERIODES = [[28, "28 j"], [60, "60 j"], [90, "90 j"]];

function Entrainement({ depart }) {
  const [jours, setJours] = useState(depart.jours);
  const { data = depart } = useQuery({
    queryKey: ["sommeil-analyse", jours], queryFn: () => getAnalyseSommeil(jours), staleTime: 5 * 60_000,
    placeholderData: (prec) => prec,
  });
  const e = data.entrainement;
  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-x-3">
        <Entete titre="Sommeil après l'entraînement" sujet="sommeil_entrainement"
          sousTitre={`moyennes de ${pluriel(data.nuits.length, "nuit")} sur ${data.jours} jours, selon la veille`} />
        <Segmente label="Période" options={PERIODES} valeur={jours} onChange={setJours} className="mb-3 shrink-0" />
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <Comparaison titre="Après une grosse journée" c={e.chargee} avec="après" sans="autres" />
        <Comparaison titre="Après une séance du soir" c={e.soir} avec="après" sans="autres" />
      </div>
      <Note>Grosse journée : charge de la veille dans ton quart le plus élevé{e.seuil_charge ? ` (${e.seuil_charge} et plus)` : " (il faut 8 jours d'entraînement sur 90 jours pour la situer)"}.
        Séance du soir : terminée après 19 h. Un écart sur quelques nuits reste une piste, pas une preuve.</Note>
    </Card>
  );
}

// ── Phase au réveil et énergie du matin ────────────────────────────────────
function PhaseReveil({ lignes }) {
  const total = lignes.reduce((s, l) => s + l.nuits, 0);
  const aNotes = lignes.some((l) => l.notes > 0);
  return (
    <Card>
      <Entete titre="Phase au réveil" sujet="phase_reveil" sousTitre="ta dernière phase de sommeil et ton énergie du matin" />
      <ul className="space-y-2">
        {lignes.map((l) => (
          <li key={l.phase} className="flex items-center gap-2 text-[13px]">
            <span className="w-[76px] shrink-0 flex items-center gap-1"><span className="w-2 h-2 rounded-full" style={{ background: COULEUR_SEG[l.phase] }} aria-hidden />{NOMS[l.phase]}</span>
            <span className="flex-1 h-2 rounded-full bg-remplissage overflow-hidden" aria-hidden>
              <span className="block h-full rounded-full" style={{ width: `${total ? (100 * l.nuits) / total : 0}%`, background: COULEUR_SEG[l.phase] }} />
            </span>
            <span className="w-[60px] shrink-0 text-right chiffres text-label-2">{pluriel(l.nuits, "nuit")}</span>
            <span className="w-[64px] shrink-0 text-right chiffres font-semibold" title="Énergie moyenne du matin, sur 5">{l.energie != null ? `${nombre(l.energie, 1)} / 5` : "—"}</span>
          </li>
        ))}
      </ul>
      <Note>{aNotes ? "Énergie : moyenne de ton « Ressenti du matin » (sur 5), affichée à partir de 3 matins notés par phase."
        : "Note ton énergie dans « Ressenti du matin » pour voir si elle suit la phase de ton réveil (3 matins par phase au minimum)."} Sortir d'un sommeil léger ou paradoxal est en général plus facile que d'un sommeil profond.</Note>
    </Card>
  );
}

export default function ChronologieSommeil() {
  const { data } = useQuery({ queryKey: ["sommeil-analyse", 28], queryFn: () => getAnalyseSommeil(28), staleTime: 5 * 60_000 });
  const mt = useMontre();
  if (!data) return null;
  const { nuits, moyennes: moy } = data;
  if (!nuits.length) {
    return (
      <Card>
        <Entete titre="Architecture de la nuit" sujet="architecture_nuit" />
        <Vide>{mt.apple ? "La chronologie des phases arrive par Intervals Companion (champ personnalisé « SleepStages » d'Intervals.icu) : elle s'affiche dès la première nuit synchronisée."
          : "Ces analyses demandent la chronologie des phases, heure par heure (champ personnalisé « SleepStages » d'Intervals.icu). Pour l'instant, seul Intervals Companion (Apple Watch) l'envoie."}</Vide>
      </Card>
    );
  }
  return (
    <>
      <div id="architecture" className="scroll-mt-24 min-w-0"><Architecture n={nuits.at(-1)} moy={moy} nb={nuits.length} /></div>
      <div id="reveils" className="scroll-mt-24 min-w-0"><Reveils nuits={nuits} moy={moy} /></div>
      <CoteACote nuits={nuits} />
      {data.profil.length > 0 && <NuitType profil={data.profil} nb={nuits.length} />}
      <Entrainement depart={data} />
      <PhaseReveil lignes={data.phase_reveil} />
    </>
  );
}
