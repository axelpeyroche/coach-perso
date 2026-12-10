import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { getCarteTraces, getRecap } from "../api";
import { useAuth } from "../AuthContext";
import { fmtDate, fmtDistance, fmtVitesse, nombre, sportInfo } from "../carnet";
import { useVerrouDefilement } from "../navigation";
import { STORY_CARTE, dessinerStory, partagerImage } from "../partageImage";
import { cheminSvg, couleurTrace, dureeTournee, preparerTournee, vueEnsemble } from "../tracesRecap";
import RecapCarte from "./RecapCarte";

// Le corps 3D (three) ne se charge que si la page « Muscles » existe
const CorpsNiveaux = lazy(() => import("./CorpsNiveaux"));

// « Mon Carnet 2026 » : l'année en pages plein écran, qui se tournent toutes seules.
// Toucher à droite avance, à gauche recule, rester appuyé met en pause ; la croix referme.

const DUREE = 6500;          // ms par page
const CADRE_FIN = [316, 230];   // cadre des tracés en dernière page (px)

const BLEU = "rgb(var(--blue))", ORANGE = "rgb(var(--orange))", VERT = "rgb(var(--green))", ROUGE = "rgb(var(--red))",
  ROSE = "rgb(var(--pink))", INDIGO = "rgb(var(--indigo))", VIOLET = "rgb(var(--purple))";
const ZONES_FC = ["rgb(var(--teal))", VERT, "rgb(var(--yellow))", ORANGE, ROUGE];

const MOIS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
const INITIALES = "JFMAMJJASOND".split("");
const DEHORS = new Set(["course", "trail", "velo", "marche", "randonnee"]);
const MUSCLES = {
  pectoraux: ["pectoraux", "les"], dos: ["dos", "le"], epaules: ["épaules", "les"], biceps: ["biceps", "les"],
  triceps: ["triceps", "les"], "avant-bras": ["avant-bras", "les"], abdos: ["abdos", "les"], fessiers: ["fessiers", "les"],
  quadriceps: ["quadriceps", "les"], ischios: ["ischios", "les"], mollets: ["mollets", "les"],
};
const muscle = (m) => MUSCLES[m] ?? [m, "les"];

// ── Formats ────────────────────────────────────────────────────────────────
const p2 = (n) => String(n).padStart(2, "0");
const entier = (v) => nombre(Math.round(v || 0), 0);
const maj = (t) => t.charAt(0).toUpperCase() + t.slice(1);
const pl = (n, mot, pluriel = `${mot}s`) => `${entier(n)} ${n >= 2 ? pluriel : mot}`;
const jour = (iso) => fmtDate(iso, { day: "numeric", month: "long" }).replace(/^1 /, "1er ");
const jourCourt = (iso) => fmtDate(iso, { day: "numeric", month: "short" }).replace(/^1 /, "1er ");
const dateDe = (iso) => new Date(`${String(iso).slice(0, 10)}T12:00`);
const heures = (s) => `${entier((s || 0) / 3600)} h`;
const hm = (s) => {
  const m = Math.round((s || 0) / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${p2(m % 60)}`;
};
const temps = (s) => (Math.round((s || 0) / 60) >= 600 ? heures(s) : hm(s));
const hDec = (h) => hm(h * 3600);
const horloge = (h) => {
  const m = ((Math.round(h * 60) % 1440) + 1440) % 1440;
  return `${Math.floor(m / 60)} h ${p2(m % 60)}`;
};
const chrono = (s) => {
  const t = Math.round(s || 0), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60);
  return h ? `${h} h ${p2(m)} min ${p2(t % 60)}` : `${m} min ${p2(t % 60)}`;
};
const enumerer = (l) => (l.length < 2 ? l.join("") : `${l.slice(0, -1).join(", ")} et ${l[l.length - 1]}`);
const plage = (a, b, f = jour) => {
  const da = dateDe(a), db = dateDe(b);
  return da.getMonth() === db.getMonth() ? `${da.getDate() === 1 ? "1er" : da.getDate()} – ${f(b)}` : `${f(a)} – ${f(b)}`;
};
// Un nombre et son unité restent sur la même ligne (« 108 km », « 15 h 32 »)
const NBSP = String.fromCharCode(160);
const insecable = (v) => (typeof v === "string"
  ? v.replace(/(\d) (km|mi|m|h|min|bpm)(?![a-zà-ÿ])/g, `$1${NBSP}$2`).replace(/h (\d\d)(?!\d)/g, `h${NBSP}$1`)
  : v);
const pas = (n) => (n >= 1e6 ? `${nombre(n / 1e6, 2)} millions` : entier(n));

// ── Briques ────────────────────────────────────────────────────────────────
const ICONES = {
  volume: <><circle cx="12" cy="13" r="8" /><path d="M12 9v4l2.5 2.5M9.5 2.5h5" /></>,
  calendrier: <><rect x="3" y="5" width="18" height="16" rx="3" /><path d="M3 10h18M8 3v4M16 3v4" /></>,
  fort: <path d="M12 3c.6 3.4 5 5.2 5 10a5 5 0 01-10 0c0-1.8.8-3 1.8-4 .2 1.8 1 2.8 2 3 .4-3-.6-6 1.2-9z" />,
  sports: <><circle cx="12" cy="12" r="9" /><path d="M12 3v9l6.4 6.4" /></>,
  denivele: <path d="M2.5 20l6.5-11 4 6 2.2-3.2L21.5 20z" />,
  etoile: <path d="M12 3l2.7 5.6 6.1.8-4.5 4.3 1.1 6.1L12 16.9l-5.4 2.9 1.1-6.1L3.2 9.4l6.1-.8z" />,
  records: <path d="M7 4h10v5a5 5 0 01-10 0zM7 6H4v1a3 3 0 003 3M17 6h3v1a3 3 0 01-3 3M12 14v4M8 20h8" />,
  renfo: <path d="M4 9v6M7 6v12M17 6v12M20 9v6M7 12h10" />,
  muscles: <><circle cx="12" cy="5" r="2.5" /><path d="M6 10.5h12M12 10.5V16M9 21l3-5 3 5" /></>,
  nuits: <path d="M20 14.5A8 8 0 019.5 4a8 8 0 1010.5 10.5z" />,
  coeur: <path d="M12 20s-7-4.4-7-10a4 4 0 017-2.6A4 4 0 0119 10c0 5.6-7 10-7 10z" />,
  fin: <path d="M6 3h12v18l-6-4-6 4z" />,
};
const Svg = ({ children, taille = 16, couleur = "currentColor" }) => (
  <svg viewBox="0 0 24 24" width={taille} height={taille} fill="none" stroke={couleur} strokeWidth={1.8}
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="flex-none">{children}</svg>
);

const Tete = ({ ico, couleur, children }) => (
  <p className="flex items-center gap-1.5 text-[13px] text-label-2"><Svg couleur={couleur}>{ICONES[ico]}</Svg>{children}</p>
);
const Titre = ({ children }) => <h2 className="text-[24px] font-medium leading-[1.2] mt-3 mb-0.5">{children}</h2>;
const Sous = ({ children, className }) => <p className={clsx("text-[13px] text-label-2", className)}>{children}</p>;
const Gros = ({ couleur, taille = 56, children }) => (
  <p className="font-medium leading-none mt-5 mb-1.5 tabular-nums" style={{ color: couleur, fontSize: taille }}>{children}</p>
);
const Carte = ({ className = "px-3.5 py-2.5", children }) => <div className={clsx("bg-surface rounded-2xl mt-3", className)}>{children}</div>;

function Lignes({ items }) {
  const l = items.filter(Boolean);
  if (!l.length) return null;
  return (
    <Carte className="px-3.5 py-1">
      {l.map(([nom, valeur], i) => (
        <div key={nom} className={clsx("flex justify-between gap-3 py-2 text-[13px]", i > 0 && "border-t-[0.5px] border-separateur")}>
          <span className="text-label-2">{nom}</span>
          <span className="font-medium text-right">{insecable(valeur)}</span>
        </div>
      ))}
    </Carte>
  );
}

function Barres({ valeurs, couleur, fort = -1, etiquettes, hauteur = 90 }) {
  const max = Math.max(...valeurs, 1e-9);
  return (
    <div aria-hidden="true">
      <div className="flex items-end gap-1" style={{ height: hauteur }}>
        {valeurs.map((v, k) => (
          <i key={k} className="flex-1 rounded-[3px]"
            style={{ height: Math.max(2, Math.round((v / max) * hauteur)), background: couleur, opacity: fort < 0 || k === fort ? 1 : 0.34 }} />
        ))}
      </div>
      {etiquettes && (
        <div className="flex gap-1 mt-1">
          {etiquettes.map((e, k) => <span key={k} className="flex-1 text-center text-[11px] text-label-2">{e}</span>)}
        </div>
      )}
    </div>
  );
}

const Chiffre = ({ v, k }) => (
  <div>
    <p className="text-[22px] font-medium leading-tight tabular-nums">{v}</p>
    <p className="text-[12px] text-label-2">{k}</p>
  </div>
);

// L'encart occupe le coin en bas à droite : la mention de la photo passe à gauche
const attributionAGauche = (vue) => !!vue.encart && vue.encart.x > vue.l / 2 && vue.encart.y > vue.h / 2;

// Une vue fixe (tracesRecap.vueEnsemble) en SVG : photo satellite, tracés qui se dessinent, points des lieux
function Plan({ vue, rayon = 4.5 }) {
  const { l, h, tuiles, traits, points } = vue;
  return (
    <svg viewBox={`0 0 ${l} ${h}`} className="absolute inset-0 w-full h-full" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      {tuiles.map((t) => (
        <image key={t.url} href={t.url} x={t.x} y={t.y} width={t.cote} height={t.cote} preserveAspectRatio="none" />
      ))}
      <rect width={l} height={h} fill="#000" opacity="0.18" />
      {traits.map((t, i) => (
        <path key={t.sport} d={cheminSvg(t.lignes)} pathLength="1" className="recap-trace"
          style={{ stroke: t.couleur, strokeWidth: 1.7, strokeOpacity: 0.95, animationDelay: `${0.2 + i * 0.25}s` }} />
      ))}
      {points.map((p, i) => (
        <circle key={i} cx={p.x} cy={p.y} r={p.principal ? rayon * 1.3 : rayon} fill={p.couleur} stroke="#fff"
          strokeWidth={rayon * 0.36} className="recap-point" />
      ))}
    </svg>
  );
}

// Toute l'année sur la photo satellite, aux couleurs de l'ouverture ; quand des sorties ont eu lieu loin,
// le lieu principal en grand et, en encart, la carte de tous les lieux
function Traces({ vue, className }) {
  if (!vue) return null;
  const { encart } = vue;
  return (
    <div className={clsx("recap-satellite relative overflow-hidden rounded-[18px]", className)} style={{ aspectRatio: `${vue.l} / ${vue.h}` }}>
      <Plan vue={vue} />
      {encart && (
        <div className="recap-satellite absolute overflow-hidden rounded-[8px] ring-[1.5px] ring-white/85 shadow-lg"
          style={{ left: `${(encart.x / vue.l) * 100}%`, top: `${(encart.y / vue.h) * 100}%`,
            width: `${(encart.l / vue.l) * 100}%`, aspectRatio: `${encart.l} / ${encart.h}` }}>
          <Plan vue={encart} rayon={3} />
        </div>
      )}
      <span className={clsx("absolute bottom-1 text-[8px] text-white/60", attributionAGauche(vue) ? "left-2" : "right-2")}>
        Esri, Maxar, Earthstar Geographics
      </span>
    </div>
  );
}

// Légende des couleurs de tracés
const Legende = ({ sports, className }) => (
  <ul className={clsx("flex flex-wrap gap-x-3 gap-y-1", className)}>
    {sports.map((s) => (
      <li key={s.sport} className="flex items-center gap-1.5 text-[12px] font-medium">
        <span className="w-3.5 h-[5px] rounded-full" style={{ background: couleurTrace(s.sport), boxShadow: "0 0 0 1px rgba(0,0,0,0.25)" }} />
        {NOMS_SPORTS[s.sport] ?? "Autre"} <span className="text-label-2 tabular-nums">{s.nb}</span>
      </li>
    ))}
  </ul>
);

// ── Pages ──────────────────────────────────────────────────────────────────
const NOMS_SPORTS = { course: "Course", trail: "Trail", velo: "Vélo", marche: "Marche", randonnee: "Randonnée", natation: "Natation" };

// Ouverture sur la carte : le texte se pose en bas, en blanc, sur le voile sombre de la carte plein écran
function Ouverture({ r, nom, tournee }) {
  const t = r.totaux;
  if (tournee) {
    return (
      <div className="flex flex-col justify-end min-h-full text-white" style={{ textShadow: "0 1px 6px rgba(0,0,0,0.6)" }}>
        <p className="text-[13px] font-semibold uppercase tracking-[0.08em] text-[#FFD60A]">Du {jour(r.du)} au {jour(r.au)}</p>
        <h2 className="text-[40px] font-semibold leading-[1.05] mt-1.5">{nom}</h2>
        <p className="text-[15px] text-white/85 mt-2">
          {pl(t.nb, "séance")}, {pl(t.jours_actifs, "jour actif", "jours actifs")}, {pl(t.nb_sports, "sport")}.
        </p>
        <ul className="flex flex-wrap gap-x-3.5 gap-y-1.5 mt-3.5">
          {tournee.sports.map((s) => (
            <li key={s.sport} className="flex items-center gap-1.5 text-[13px] font-medium">
              <span className="w-3.5 h-[5px] rounded-full" style={{ background: couleurTrace(s.sport), boxShadow: "0 0 0 1px rgba(0,0,0,0.35)" }} />
              {NOMS_SPORTS[s.sport] ?? "Autre"} <span className="text-white/65 tabular-nums">{s.nb}</span>
            </li>
          ))}
        </ul>
      </div>
    );
  }
  return (
    <div className="flex flex-col min-h-full">
      <Sous>Du {jour(r.du)} au {jour(r.au)}</Sous>
      <div className="flex-1 flex flex-col justify-center py-4">
        <h2 className="text-[36px] font-medium leading-[1.1] mt-5">{nom}</h2>
        <p className="text-[15px] text-label-2 mt-2">
          {pl(t.nb, "séance")}, {pl(t.jours_actifs, "jour actif", "jours actifs")}, {pl(t.nb_sports, "sport")}.
        </p>
      </div>
    </div>
  );
}

function Volume({ r }) {
  const t = r.totaux;
  return (
    <>
      <Tete ico="volume" couleur={BLEU}>Volume</Tete>
      <Gros couleur={BLEU} taille={64}>{heures(t.duree_sec)}</Gros>
      <Sous>en mouvement{t.jours_entiers >= 1 ? `, soit ${pl(t.jours_entiers, "jour entier", "jours entiers")}` : ""}</Sous>
      <Carte className="p-3.5 grid grid-cols-2 gap-x-3 gap-y-4">
        <Chiffre v={fmtDistance(t.km, 0)} k={t.km_pied > 0 && t.km_pied < t.km ? `dont ${fmtDistance(t.km_pied, 0)} à pied` : "parcourus"} />
        <Chiffre v={entier(t.nb)} k={t.nb >= 2 ? "séances" : "séance"} />
        <Chiffre v={entier(t.jours_actifs)} k={t.jours_actifs >= 2 ? "jours actifs" : "jour actif"} />
        <Chiffre v={`${entier(t.dplus_m)} m`} k="de dénivelé positif" />
      </Carte>
      {t.semaines_ecoulees > 0 && (
        <Sous className="mt-3">
          {entier(t.semaines_actives)} {t.semaines_ecoulees >= 2 ? "semaines" : "semaine"} sur {entier(t.semaines_ecoulees)} avec au moins une séance.
        </Sous>
      )}
    </>
  );
}

function Calendrier({ r }) {
  const c = r.calendrier, t = r.totaux;
  const parJour = useMemo(() => new Map(c.jours), [c.jours]);
  const teinte = (iso) => {
    if (iso > r.au) return "var(--mc-futur)";
    const m = parJour.get(iso) || 0;
    return !m ? "var(--mc-repos)" : m < 40 ? "var(--mc-b1)" : m <= 70 ? "var(--mc-b2)" : "var(--mc-b3)";
  };
  const Pastille = ({ c: couleur, children }) => (
    <span className="flex items-center gap-1"><i className="w-[10px] h-[10px] rounded-[2px]" style={{ background: couleur }} />{children}</span>
  );
  return (
    <>
      <Tete ico="calendrier" couleur={BLEU}>Calendrier</Tete>
      <Titre>{pl(t.jours_actifs, "jour actif", "jours actifs")} sur {entier(t.jours_ecoules)}</Titre>
      <Carte className="p-3">
        <div className="space-y-[2px]" role="img" aria-label={`Jours actifs de ${r.annee}, mois par mois`}>
          {MOIS.map((_, m) => {
            const nb = new Date(r.annee, m + 1, 0).getDate();
            return (
              <div key={m} className="flex items-center gap-[2px]">
                <span className="w-3.5 text-[11px] leading-none text-label-2">{INITIALES[m]}</span>
                {Array.from({ length: 31 }, (__, d) => (
                  <i key={d} className="flex-1 h-[10px] rounded-[1px]"
                    style={d < nb ? { background: teinte(`${r.annee}-${p2(m + 1)}-${p2(d + 1)}`) } : undefined} />
                ))}
              </div>
            );
          })}
        </div>
        <div className="flex flex-wrap gap-x-3 gap-y-1 mt-2.5 text-[11px] text-label-2">
          <Pastille c="var(--mc-repos)">repos</Pastille>
          <Pastille c="var(--mc-b1)">moins de 40 min</Pastille>
          <Pastille c="var(--mc-b3)">plus de 1 h 10</Pastille>
        </div>
      </Carte>
      <Lignes items={[
        c.serie && ["Plus longue série", `${pl(c.serie.jours, "jour")}, ${plage(c.serie.debut, c.serie.fin)}`],
        c.jour_prefere && ["Jour le plus souvent actif", c.jour_prefere],
        c.jour_charge && ["Jour le plus chargé", `${c.jour_charge.nom}, ${temps(c.jour_charge.duree_sec)}`],
        c.creneau && ["Créneau le plus fréquent", `${c.creneau.heure} h – ${(c.creneau.heure + 1) % 24} h`],
      ]} />
    </>
  );
}

function TempsFort({ r }) {
  const f = r.temps_fort, m = r.mois[f.mois], s = f.semaine;
  return (
    <>
      <Tete ico="fort" couleur={ORANGE}>Temps fort</Tete>
      <Titre>{maj(MOIS[f.mois])}, le mois le plus chargé</Titre>
      <Sous>
        {enumerer([temps(m.duree_sec), m.km >= 1 && fmtDistance(m.km, 0), m.dplus_m >= 1 && `${entier(m.dplus_m)} m de dénivelé`].filter(Boolean))}
      </Sous>
      <Carte className="p-3.5">
        <Sous className="mb-2.5">Heures par mois</Sous>
        <Barres valeurs={r.mois.map((x) => x.duree_sec)} couleur={ORANGE} fort={f.mois} etiquettes={INITIALES} hauteur={96} />
      </Carte>
      <Lignes items={[
        s && ["Plus grosse semaine", `${plage(s.debut, s.fin, jourCourt)}, ${enumerer([hm(s.duree_sec), s.km >= 1 && fmtDistance(s.km, 0)].filter(Boolean))}`],
        f.deuxieme != null && ["Deuxième mois", `${MOIS[f.deuxieme]}, ${temps(r.mois[f.deuxieme].duree_sec)}`],
        f.leger != null && ["Mois le plus léger", `${MOIS[f.leger]}, ${temps(r.mois[f.leger].duree_sec)}`],
      ]} />
    </>
  );
}

function Sports({ r }) {
  const total = r.sports.reduce((s, x) => s + x.duree_sec, 0) || 1;
  let cumul = 0;
  return (
    <>
      <Tete ico="sports" couleur={ORANGE}>Sports</Tete>
      <Titre>{pl(r.sports.length, "sport")} dans le carnet</Titre>
      <Carte className="p-3.5">
        <div className="relative mx-auto w-[120px] h-[120px]">
          <svg viewBox="0 0 120 120" width="120" height="120" className="-rotate-90" aria-hidden="true">
            {r.sports.map((s) => {
              const part = (s.duree_sec / total) * 100, depart = cumul;
              cumul += part;
              return part < 1 ? null : (
                <circle key={s.sport} cx="60" cy="60" r="46" fill="none" pathLength="100" strokeWidth="14"
                  stroke={sportInfo(s.sport).couleur} strokeDasharray={`${Math.max(0.2, part - 0.8)} ${100.8 - part}`} strokeDashoffset={-depart} />
              );
            })}
          </svg>
          <div className="absolute inset-0 flex flex-col items-center justify-center">
            <span className="text-[20px] font-medium leading-tight">{heures(total)}</span>
            <span className="text-[11px] text-label-2">au total</span>
          </div>
        </div>
        <div className="mt-3">
          {r.sports.map((s) => (
            <div key={s.sport} className="flex items-center gap-2 py-[5px] text-[13px]">
              <i className="w-[10px] h-[10px] rounded-[3px] flex-none" style={{ background: sportInfo(s.sport).couleur }} />
              <span className="flex-1 min-w-0 truncate">{s.label}</span>
              <span className="text-label-2">{pl(s.nb, DEHORS.has(s.sport) ? "sortie" : "séance")}</span>
              <span className="font-medium w-[58px] text-right tabular-nums">{temps(s.duree_sec)}</span>
            </div>
          ))}
        </div>
      </Carte>
    </>
  );
}

function Denivele({ r }) {
  const d = r.denivele, parMois = r.mois.map((m) => m.dplus_m);
  const tete = parMois.indexOf(Math.max(...parMois));
  return (
    <>
      <Tete ico="denivele" couleur={VERT}>Dénivelé</Tete>
      <Gros couleur="var(--mc-vert)" taille={50}>{entier(d.total)} m</Gros>
      <Sous>
        de dénivelé positif{d.everest >= 1 ? `, soit ${nombre(d.everest, d.everest < 10 ? 1 : 0)} fois l’Everest depuis le niveau de la mer` : ""}
      </Sous>
      <Carte className="p-3.5">
        <Sous className="mb-2.5">Dénivelé par mois, {MOIS[tete]} en tête avec {entier(parMois[tete])} m</Sous>
        <Barres valeurs={parMois} couleur={VERT} fort={tete} etiquettes={INITIALES} />
      </Carte>
      <Lignes items={d.sports.map((s) => [s.label, `${entier(s.dplus_m)} m en ${pl(s.nb, "sortie")}`])} />
    </>
  );
}

const COMPTE = ["", "Une sortie", "Deux sorties", "Trois sorties", "Quatre sorties"];
function Marquantes({ r }) {
  return (
    <>
      <Tete ico="etoile" couleur={ROUGE}>Sorties marquantes</Tete>
      <Titre>{COMPTE[r.marquantes.length] ?? `${r.marquantes.length} sorties`} à retenir</Titre>
      <Carte className="px-3.5 py-1">
        {r.marquantes.map((s, i) => (
          <div key={s.cle} className={clsx("py-2.5", i > 0 && "border-t-[0.5px] border-separateur")}>
            <p className="text-[12px] font-medium" style={{ color: "var(--mc-rouge)" }}>
              {s.libelle}{s.record_carnet ? " · record du carnet" : ""}
            </p>
            <p className="text-[15px] font-medium leading-snug">{s.titre || sportInfo(s.sport).label}</p>
            <p className="text-[12px] text-label-2">
              {[jour(s.date), s.distance_km >= 0.1 && fmtDistance(s.distance_km), s.dplus_m >= 1 && `${entier(s.dplus_m)} m D+`, hm(s.duree_sec)].filter(Boolean).join(" · ")}
            </p>
          </div>
        ))}
      </Carte>
    </>
  );
}

function Records({ r }) {
  const rec = r.records;
  const principal = ["5 km", "10 km", "Semi", "1 km"].map((l) => rec.liste.find((x) => x.label === l)).find(Boolean) ?? rec.liste[0];
  const nomRecord = (l) => (l === "Semi" ? "semi" : l);
  const valeur = (s) => (s.cle === "duree" ? hm(s.duree_sec) : s.cle === "dplus" ? `${entier(s.dplus_m)} m` : fmtDistance(s.distance_km));
  const nbDossards = rec.competitions.length, objectifs = rec.objectifs;
  const atteints = objectifs.length === 1 ? `objectif « ${objectifs[0].titre} » atteint` : objectifs.length ? `${objectifs.length} objectifs atteints` : "";
  return (
    <>
      <Tete ico="records" couleur={ROSE}>Records et dossards</Tete>
      {principal ? (
        <>
          <Gros couleur="var(--mc-rose)" taille={50}>{chrono(principal.temps_sec)}</Gros>
          <Sous>meilleur {nomRecord(principal.label)} du carnet, le {jour(principal.date)}</Sous>
        </>
      ) : rec.vma ? (
        <>
          <Gros couleur="var(--mc-rose)" taille={50}>{fmtVitesse(rec.vma.kmh)}</Gros>
          <Sous>au test VMA du {jour(rec.vma.date)}</Sous>
        </>
      ) : (
        <Titre>{pl(nbDossards, "dossard")} en {r.annee}</Titre>
      )}
      <Lignes items={[
        ...rec.liste.filter((x) => x !== principal).map((x) => [`Meilleur ${nomRecord(x.label)}`, `${chrono(x.temps_sec)}, le ${jour(x.date)}`]),
        principal && rec.vma && ["Test VMA", `${fmtVitesse(rec.vma.kmh)}, le ${jour(rec.vma.date)}`],
        ...r.marquantes.filter((s) => s.record_carnet).map((s) => [s.libelle, `${valeur(s)}, record du carnet`]),
      ]} />
      {(nbDossards > 0 || objectifs.length > 0) && (
        <>
          {(principal || rec.vma) && (
            <Sous className="mt-4">{maj([nbDossards > 0 && pl(nbDossards, "dossard"), atteints].filter(Boolean).join(", "))}</Sous>
          )}
          <Lignes items={rec.competitions.slice(0, 5).map((c) => [
            c.titre || sportInfo(c.sport).label,
            [jourCourt(c.date), c.distance_km >= 0.1 && fmtDistance(c.distance_km)].filter(Boolean).join(", "),
          ])} />
        </>
      )}
    </>
  );
}

function Renfo({ r }) {
  const f = r.renfo, premier = dateDe(f.premiere).getMonth(), dernier = dateDe(r.au).getMonth();
  const types = f.types.slice(0, 3);
  return (
    <>
      <Tete ico="renfo" couleur={INDIGO}>Renfo</Tete>
      <Gros couleur="var(--mc-i3)" taille={50}>{pl(f.nb, "séance")}</Gros>
      <Sous>
        {temps(f.duree_sec)} de renfo depuis le {jour(f.premiere)}
        {f.par_semaine >= 0.5 ? `, soit ${nombre(f.par_semaine, 1)} ${f.par_semaine >= 2 ? "séances" : "séance"} par semaine en moyenne` : ""}
      </Sous>
      {dernier > premier && (
        <Carte className="p-3.5">
          <Sous className="mb-2.5">Séances par mois, de {MOIS[premier]} à {MOIS[dernier]}</Sous>
          <Barres valeurs={f.par_mois.slice(premier, dernier + 1)} couleur="var(--mc-i3)" fort={f.mois_top.index - premier}
            etiquettes={INITIALES.slice(premier, dernier + 1)} />
        </Carte>
      )}
      <Lignes items={[
        ["Mois le plus fourni", `${MOIS[f.mois_top.index]}, ${pl(f.mois_top.nb, "séance")}`],
        f.duree_moy_sec && ["Durée moyenne", hm(f.duree_moy_sec)],
        types.length > 1 && [maj(enumerer(types.map((t) => t.libelle.toLowerCase()))), `${enumerer(types.map((t) => entier(t.nb)))} séances`],
      ]} />
    </>
  );
}

function Muscles({ r, silhouette, tenir }) {
  const m = r.muscles;
  const groupes = useMemo(() => {
    const g = [];
    for (const x of m.muscles) {
      const d = g[g.length - 1];
      if (d && d.seances === x.seances) d.noms.push(muscle(x.muscle)[0]);
      else g.push({ seances: x.seances, palier: x.palier, noms: [muscle(x.muscle)[0]] });
    }
    return g;
  }, [m]);
  const niveaux = useMemo(() => Object.fromEntries(m.muscles.map((x) => [x.muscle, x.palier / 3])), [m]);
  const tete = m.muscles.filter((x) => x.seances === m.muscles[0].seances).slice(0, 2).map((x) => `${muscle(x.muscle)[1]} ${muscle(x.muscle)[0]}`);
  const series = m.muscles.filter((x) => x.series > 0).sort((a, b) => b.series - a.series).slice(0, 6);
  const maxSeries = Math.max(...series.map((x) => x.series), 1);
  return (
    <>
      <Tete ico="muscles" couleur={INDIGO}>Muscles</Tete>
      <Titre>{maj(enumerer(tete))} en tête</Titre>
      <Sous>Séances où chaque groupe a travaillé, sur {entier(m.total)}</Sous>
      <Carte className="p-3 flex gap-2.5">
        <Suspense fallback={<div className="flex-none rounded-[14px]" style={{ width: 140, height: 246, background: "#17171c" }} />}>
          <CorpsNiveaux niveaux={niveaux} silhouette={silhouette} onPrise={tenir}
            description={`Corps en 3D : ${enumerer(tete)} les plus sollicités`} />
        </Suspense>
        <div className="flex-1 min-w-0 self-center space-y-2.5">
          {groupes.map((g) => (
            <div key={g.noms.join()} className="flex gap-2">
              <i className="w-[10px] h-[10px] rounded-[3px] flex-none mt-[4px]" style={{ background: `var(--mc-i${g.palier})` }} />
              <div className="min-w-0">
                <p className="text-[13px] font-medium leading-snug">{maj(g.noms.join(", "))}</p>
                <p className="text-[12px] text-label-2">{pl(g.seances, "séance")}</p>
              </div>
            </div>
          ))}
        </div>
      </Carte>
      {series.length > 0 && (
        <Carte className="p-3.5">
          <Sous className="mb-2">Séries comptées{m.series_depuis ? ` depuis le ${jour(m.series_depuis)}` : ""}</Sous>
          {series.map((x) => (
            <div key={x.muscle} className="flex items-center gap-2 py-[3px] text-[12px]">
              <span className="w-[74px] flex-none">{maj(muscle(x.muscle)[0])}</span>
              <span className="flex-1 h-2 rounded-full bg-remplissage overflow-hidden">
                <i className="block h-full rounded-full" style={{ width: `${(x.series / maxSeries) * 100}%`, background: "var(--mc-i3)" }} />
              </span>
              <span className="w-8 text-right font-medium tabular-nums">{entier(x.series)}</span>
            </div>
          ))}
        </Carte>
      )}
      {m.deduites > 0 && (
        <Sous className="mt-3">
          {series.length > 0 && m.series_depuis ? `Avant le ${jour(m.series_depuis)} : déduit du type de séance.` : "Déduit du type de chaque séance."}
        </Sous>
      )}
    </>
  );
}

function Nuits({ r }) {
  const n = r.nuits, ph = n.phases;
  const phases = ph && ph.profond != null && ph.leger != null && ph.paradoxal != null
    ? [["Profond", ph.profond, "var(--mc-profond)"], ["Léger", ph.leger, "var(--mc-leger)"], ["Paradoxal", ph.paradoxal, VIOLET]] : null;
  const somme = phases ? phases.reduce((s, x) => s + x[1], 0) || 1 : 1;
  const sem = n.semaines.map((s) => s.h), mini = Math.min(...sem), maxi = Math.max(...sem);
  return (
    <>
      <Tete ico="nuits" couleur={INDIGO}>Nuits</Tete>
      <Gros couleur="var(--mc-i3)">{hDec(n.moyenne_h)}</Gros>
      <Sous>en moyenne sur {pl(n.nb, "nuit mesurée", "nuits mesurées")}</Sous>
      {phases && (
        <Carte className="p-3.5">
          <div className="flex h-[14px] rounded-[5px] overflow-hidden" aria-hidden="true">
            {phases.map(([nom, v, c]) => <i key={nom} style={{ width: `${(v / somme) * 100}%`, background: c }} />)}
          </div>
          <div className="flex flex-wrap gap-x-3 gap-y-1 mt-2.5 text-[12px] text-label-2">
            {phases.map(([nom, v, c]) => (
              <span key={nom} className="flex items-center gap-1">
                <i className="w-[10px] h-[10px] rounded-[3px]" style={{ background: c }} />{nom} <b className="font-medium text-label">{hDec(v)}</b>
              </span>
            ))}
          </div>
        </Carte>
      )}
      {sem.length >= 3 && (
        <Carte className="p-3.5">
          <Sous className="mb-2.5">Durée moyenne par semaine, de {hDec(mini)} à {hDec(maxi)}</Sous>
          <Barres valeurs={sem.map((h) => h - Math.max(0, mini - 0.8))} couleur="var(--mc-i3)" hauteur={50} />
        </Carte>
      )}
      <Lignes items={[
        n.coucher_h != null && n.lever_h != null && ["Coucher et lever moyens", `${horloge(n.coucher_h)} – ${horloge(n.lever_h)}`],
        n.plus_longue && ["Nuit la plus longue", `${hDec(n.plus_longue.h)}, le ${jour(n.plus_longue.jour)}`],
      ]} />
      {n.partiel && <Sous className="mt-3">Mesures depuis le {jour(n.depuis)} : une tendance, pas encore une année.</Sous>}
    </>
  );
}

function Coeur({ r }) {
  const c = r.coeur, z = c.zones_min, total = z ? z.reduce((s, x) => s + x, 0) : 0;
  const tete = z && total > 0 ? z.indexOf(Math.max(...z)) : -1;
  return (
    <>
      <Tete ico="coeur" couleur={ROUGE}>Cœur</Tete>
      <Titre>
        {tete >= 0 ? `${Math.round((z[tete] / total) * 100)} % du temps d’effort en zone ${tete + 1}`
          : c.fc_repos ? `${entier(c.fc_repos.moyenne)} bpm au repos, en moyenne`
            : `${pas(c.pas.total)} pas sur l’année`}
      </Titre>
      {tete >= 0 && (
        <Carte className="p-3.5 space-y-2">
          {z.map((min, k) => (
            <div key={k} className="flex items-center gap-2 text-[12px]">
              <span className="w-5 font-medium">Z{k + 1}</span>
              <span className="flex-1 h-[10px] rounded-[5px] bg-remplissage overflow-hidden">
                <i className="block h-full rounded-[5px]" style={{ width: `${(min / total) * 100}%`, background: ZONES_FC[k] }} />
              </span>
              <span className="w-[52px] text-right tabular-nums">{temps(min * 60)}</span>
              <span className="w-9 text-right text-label-2 tabular-nums">{Math.round((min / total) * 100)} %</span>
            </div>
          ))}
        </Carte>
      )}
      <Lignes items={[
        c.fc_repos && ["FC de repos moyenne", `${entier(c.fc_repos.moyenne)} bpm`],
        c.fc_repos?.min != null && ["FC de repos la plus basse", `${entier(c.fc_repos.min)} bpm${c.fc_repos.jour_min ? `, le ${jour(c.fc_repos.jour_min)}` : ""}`],
        c.pas && ["Pas sur l’année", `${pas(c.pas.total)}, ${entier(c.pas.par_jour)} par jour`],
        c.pas?.record && ["Journée record", `${entier(c.pas.record)} pas${c.pas.jour_record ? `, le ${jour(c.pas.jour_record)}` : ""}`],
      ]} />
    </>
  );
}

function Fin({ r, nom, traces, tournee, enregistrer, envoi, voirBilan }) {
  const t = r.totaux;
  const Trio = ({ v, k }) => (
    <div className="flex-1 min-w-0">
      <p className="text-[17px] font-medium text-ios-blue tabular-nums whitespace-nowrap">{v}</p>
      <p className="text-[11px] text-label-2">{k}</p>
    </div>
  );
  return (
    <>
      <Tete ico="fin" couleur={BLEU}>Dernière page</Tete>
      <Carte className="p-3.5">
        <Traces vue={traces} className="rounded-[12px]" />
        {tournee && tournee.sports.length > 1 && <Legende sports={tournee.sports} className="mt-2" />}
        <p className="text-[20px] font-medium mt-2">{nom}</p>
        <p className="text-[12px] text-label-2">
          {[pl(t.nb, "séance"), pl(t.jours_actifs, "jour actif", "jours actifs"), t.nb_traces > 0 && pl(t.nb_traces, "tracé")].filter(Boolean).join(" · ")}
        </p>
        <div className="flex gap-2 mt-3">
          <Trio v={heures(t.duree_sec)} k="en mouvement" />
          <Trio v={fmtDistance(t.km, 0)} k="parcourus" />
          <Trio v={`${entier(t.dplus_m)} m`} k="de D+" />
        </div>
      </Carte>
      <button type="button" onClick={enregistrer} disabled={envoi}
        className="mt-4 w-full h-[46px] rounded-[14px] bg-ios-blue text-white text-[15px] font-semibold active:opacity-80 disabled:opacity-50">
        {envoi ? "Image en préparation…" : "Enregistrer l’image"}
      </button>
      <button type="button" onClick={voirBilan} className="mt-2 w-full h-10 text-[14px] text-ios-blue font-medium">
        Voir le bilan complet de l’année
      </button>
      <Sous className="mt-2 text-center">La croix en haut à droite referme le carnet.</Sous>
    </>
  );
}

const PAGES = [
  { cle: "ouverture", Page: Ouverture, duree: ({ tournee }) => (tournee ? dureeTournee(tournee) : DUREE) },
  { cle: "volume", Page: Volume },
  { cle: "calendrier", Page: Calendrier },
  { cle: "temps-fort", Page: TempsFort, si: (r) => !!r.temps_fort },
  { cle: "sports", Page: Sports, si: (r) => r.sports.length >= 2 },
  { cle: "denivele", Page: Denivele, si: (r) => !!r.denivele },
  { cle: "marquantes", Page: Marquantes, si: (r) => r.marquantes.length > 0 },
  { cle: "records", Page: Records, si: (r) => r.records.liste.length > 0 || !!r.records.vma || r.records.competitions.length > 0 },
  { cle: "renfo", Page: Renfo, si: (r) => !!r.renfo },
  { cle: "muscles", Page: Muscles, si: (r) => !!r.muscles },
  { cle: "nuits", Page: Nuits, si: (r) => !!r.nuits },
  { cle: "coeur", Page: Coeur, si: (r) => !!r.coeur && (!!r.coeur.zones_min || !!r.coeur.fc_repos || !!r.coeur.pas) },
  { cle: "fin", Page: Fin },
];

const Rond = ({ children, ...p }) => (
  <button type="button" {...p} className="w-8 h-8 rounded-full bg-remplissage flex items-center justify-center active:opacity-60">{children}</button>
);

// musique : instance de creerMusique() déjà lancée dans le geste d'ouverture (iOS l'exige), ou null
export default function RecapStories({ annee, musique, onFermer }) {
  useVerrouDefilement(true);
  const { user } = useAuth();
  const naviguer = useNavigate();
  const recap = useQuery({ queryKey: ["recap", annee], queryFn: () => getRecap(annee), staleTime: 5 * 60 * 1000, retry: 1 });
  const carte = useQuery({ queryKey: ["carte-traces"], queryFn: getCarteTraces, staleTime: 10 * 60 * 1000, retry: 1 });
  const r = recap.data;
  const pret = !!r && !carte.isLoading;
  const nom = `Mon Carnet ${r?.annee ?? annee ?? ""}`.trim();

  // Ouverture : tous les tracés de l'année, sur une carte plein écran qui va de lieu en lieu
  const tournee = useMemo(() => (r && carte.data ? preparerTournee(carte.data, r.annee) : null), [r, carte.data]);
  // Dernière page : la même année en une image fixe, tuiles fines sur un écran Retina
  const traces = useMemo(() => (tournee
    ? vueEnsemble(tournee, CADRE_FIN[0], CADRE_FIN[1], { finesse: Math.min(2, window.devicePixelRatio || 1) }) : null), [tournee]);
  const pages = useMemo(() => (r ? PAGES.filter((p) => !p.si || p.si(r)) : []), [r]);
  const n = pages.length;

  const [i, setI] = useState(0);
  const [son, setSon] = useState(() => !!musique?.active);
  const [envoi, setEnvoi] = useState(false);
  const cadre = useRef(null), barre = useRef(null), appui = useRef(null);
  const pause = useRef(false), tenu = useRef(false), avanceRef = useRef(0);
  const aller = useCallback((k) => setI((v) => Math.max(0, Math.min(n - 1, v + k))), [n]);
  const tenir = useCallback((v) => { tenu.current = !!v; }, []);

  // Le minuteur de la page : il remplit le segment du haut, puis tourne la page (sauf la dernière)
  useEffect(() => {
    if (!pret || !n) return undefined;
    const fixe = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;   // pas de défilement automatique
    const duree = pages[i]?.duree?.({ tournee }) || DUREE;
    let avance = 0, dernier = 0, image = 0;
    avanceRef.current = fixe ? 1 : 0;
    const boucle = (ts) => {
      const d = dernier ? Math.min(100, ts - dernier) : 0;
      dernier = ts;
      if (!fixe && !pause.current && !tenu.current && !document.hidden) avance = Math.min(1, avance + d / duree);
      if (!fixe) avanceRef.current = avance;
      if (barre.current) barre.current.style.width = `${(fixe ? 1 : avance) * 100}%`;
      if (avance >= 1 && i < n - 1) { setI(i + 1); return; }
      image = requestAnimationFrame(boucle);
    };
    image = requestAnimationFrame(boucle);
    return () => cancelAnimationFrame(image);
  }, [i, n, pret, pages, tournee]);

  useEffect(() => {
    const touche = (ev) => {
      if (ev.key === "Escape") onFermer();
      else if (ev.key === "ArrowRight" || ev.key === " ") { ev.preventDefault(); aller(1); }
      else if (ev.key === "ArrowLeft") aller(-1);
    };
    window.addEventListener("keydown", touche);
    return () => window.removeEventListener("keydown", touche);
  }, [aller, onFermer]);

  // Application en arrière-plan : la musique se tait, puis reprend au retour
  useEffect(() => {
    if (!musique) return undefined;
    const visible = () => {
      if (document.hidden) musique.couper();
      else if (son) musique.jouer();
    };
    document.addEventListener("visibilitychange", visible);
    return () => document.removeEventListener("visibilitychange", visible);
  }, [musique, son]);

  useEffect(() => { cadre.current?.focus(); }, []);

  const basculerSon = () => {
    if (!musique) return;
    if (son) {
      musique.couper();
      setSon(false);
    } else setSon(!!musique.jouer());
    try {
      if (son) localStorage.setItem("recap-son", "0");
      else localStorage.removeItem("recap-son");
    } catch { /* stockage indisponible */ }
  };

  // Toucher : tiers gauche = page précédente, le reste = suivante ; appui long = pause tant qu'on tient
  const bas = (ev) => {
    if (ev.target.closest("button, a, canvas")) return;
    const a = { x: ev.clientX, y: ev.clientY, long: false };
    a.t = setTimeout(() => { a.long = true; pause.current = true; }, 220);
    appui.current = a;
  };
  const lacher = () => {
    const a = appui.current;
    appui.current = null;
    if (a) clearTimeout(a.t);
    pause.current = false;
    return a;
  };
  const haut = (ev) => {
    const a = lacher();
    if (!a || a.long || Math.hypot(ev.clientX - a.x, ev.clientY - a.y) > 12) return;   // pause ou défilement : pas de page tournée
    const c = ev.currentTarget.getBoundingClientRect();
    aller(ev.clientX - c.left < c.width / 3 ? -1 : 1);
  };

  // L'image story se prépare dès la dernière page (les tuiles satellite mettent un moment à venir) :
  // au toucher, la feuille de partage s'ouvre tout de suite, ce que Safari exige
  const story = useRef(null);
  const preparerStory = useCallback(() => {
    const t = r.totaux, heuresMois = r.mois.map((m) => m.duree_sec), fort = heuresMois.indexOf(Math.max(...heuresMois));
    return dessinerStory({
      titre: nom,
      sousTitre: [pl(t.nb, "séance"), pl(t.jours_actifs, "jour actif", "jours actifs"), pl(t.nb_sports, "sport")].join(" · "),
      pastille: t.nb_traces > 0 ? pl(t.nb_traces, "tracé") : null,
      carte: tournee ? vueEnsemble(tournee, STORY_CARTE.largeur, STORY_CARTE.hauteur, { marge: 0.06 }) : null,
      legende: tournee && tournee.sports.length > 1
        ? tournee.sports.map((s) => ({ couleur: couleurTrace(s.sport), texte: NOMS_SPORTS[s.sport] ?? "Autre", nb: s.nb })) : [],
      chiffres: [[heures(t.duree_sec), "en mouvement"], [fmtDistance(t.km, 0), "parcourus"], [`${entier(t.dplus_m)} m`, "de D+"]],
      titreBarres: "Heures par mois",
      barres: heuresMois.map((v, k) => ({ v, label: INITIALES[k], fort: k === fort })),
    });
  }, [r, nom, tournee]);
  useEffect(() => { story.current = null; }, [preparerStory]);
  useEffect(() => {
    if (pages[i]?.cle === "fin" && !story.current) story.current = preparerStory().catch(() => null);
  }, [i, pages, preparerStory]);

  const enregistrer = async () => {
    if (envoi || !r) return;
    setEnvoi(true);
    try {
      const blob = (await story.current) || (await preparerStory());
      await partagerImage(blob, `mon-carnet-${r.annee}.png`, nom);
    } catch { /* partage annulé */ } finally {
      setEnvoi(false);
    }
  };
  // Le bilan de l'année racontée, pas forcément celle en cours : un ancien récap mène à son année
  const voirBilan = () => { onFermer(); naviguer(`/bilan?annee=${r?.annee ?? annee}`); };

  const Page = pages[i]?.Page;
  const surCarte = pret && pages[i]?.cle === "ouverture" && !!tournee;
  return createPortal(
    <div ref={cadre} tabIndex={-1} role="dialog" aria-modal="true" aria-label={nom}
      className={clsx("recap no-print fixed inset-0 z-[60] bg-fond text-label select-none outline-none", surCarte && "dark")}
      style={{ WebkitTouchCallout: "none" }}>
      {surCarte && <RecapCarte prep={tournee} avance={avanceRef} duree={pages[i].duree({ tournee })} tenir={tenir} />}
      <div className="relative mx-auto h-full w-full max-w-[430px] flex flex-col" style={{ paddingTop: "calc(var(--haut-lisible) + 10px)" }}>
        <div className="px-[18px]">
          <div className="flex gap-[3px]" aria-hidden="true">
            {(n ? pages : [{ cle: "attente" }]).map((p, k) => (
              <div key={p.cle} className="flex-1 h-[3px] rounded-sm overflow-hidden" style={{ background: "rgb(var(--fill) / 0.3)" }}>
                <div key={k === i ? "active" : k < i ? "lue" : "a-venir"} ref={k === i ? barre : null}
                  className="h-full rounded-sm bg-ios-blue" style={{ width: k < i ? "100%" : "0%" }} />
              </div>
            ))}
          </div>
          <div className="flex items-center gap-2 mt-2.5">
            <p className="flex-1 min-w-0 truncate text-[14px] font-semibold">{nom}</p>
            {n > 0 && <span className="text-[12px] text-label-2 tabular-nums" aria-label={`Page ${i + 1} sur ${n}`}>{i + 1} / {n}</span>}
            {musique && (
              <Rond onClick={basculerSon} aria-label={son ? "Couper la musique" : "Remettre la musique"} aria-pressed={son}>
                <Svg taille={17}>
                  <path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z" />
                  {son ? <path d="M15.5 9a4.5 4.5 0 010 6M18 6.5a8 8 0 010 11" /> : <path d="M16 9.5l5 5M21 9.5l-5 5" />}
                </Svg>
              </Rond>
            )}
            <Rond onClick={onFermer} aria-label={`Fermer ${nom}`}>
              <Svg taille={17}><path d="M6 6l12 12M18 6L6 18" /></Svg>
            </Rond>
          </div>
        </div>

        <div className="relative flex-1 min-h-0 overflow-hidden"
          onPointerDown={pret ? bas : undefined} onPointerUp={pret ? haut : undefined} onPointerCancel={lacher} onPointerLeave={lacher}>
          {!pret || !Page ? (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-8 text-center">
              {recap.isError ? (
                <>
                  <p className="text-[15px]">Le carnet de l’année n’a pas pu se charger.</p>
                  <button type="button" className="btn-gris" onClick={() => recap.refetch()}>Réessayer</button>
                </>
              ) : (
                <>
                  <span className="w-6 h-6 rounded-full border-2 border-remplissage border-t-ios-blue animate-spin" aria-hidden="true" />
                  <p className="text-[15px] text-label-2" role="status">Ton carnet se prépare…</p>
                </>
              )}
            </div>
          ) : (
            <div key={pages[i].cle} className="recap-page absolute inset-0 overflow-y-auto px-[18px] pt-4"
              style={{ paddingBottom: "calc(env(safe-area-inset-bottom) + 26px)" }}>
              <Page r={r} nom={nom} traces={traces} tournee={tournee} silhouette={user?.sexe === "F" ? "femme" : "homme"} tenir={tenir}
                enregistrer={enregistrer} envoi={envoi} voirBilan={voirBilan} />
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
