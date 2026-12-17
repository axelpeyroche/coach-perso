import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useMutation } from "@tanstack/react-query";
import clsx from "clsx";
import { modifierPrevue } from "../api";
import { useVerrouDefilement } from "../navigation";
import { construireSeance, prescription, fmtChrono, DIFFICULTES } from "../seanceGuidee";
import { Pictogramme, tracesExercice, usePictogrammes } from "../pictogrammes";
import { debloquerSon, bipCourt, bipLong, couperSon, lancerDecompteSon, prechargerSon } from "../son";
import BandeauSpotify, { useSpotify } from "./BandeauSpotify";
import LecteurMouvement from "./LecteurMouvement";
import { animationExercice, useAnimations } from "../animations";
import { RPE_LABELS } from "../utils/rpe";

// Séance de muscu guidée, en plein écran (toujours sombre, comme l'app Forme) :
// une étape à la fois, un seul gros bouton en bas. Les minuteurs reposent sur
// des horodatages : la séance reprend juste après une coupure (état gardé
// dans le navigateur jusqu'à l'enregistrement).

const VIOLET = "#BF5AF2";
const VERT = "#30D158";
const ORANGE = "#FF9F0A";

const cle = (id) => `seance-guidee-${id}`;

export function seanceSauvegardee(id) {
  try { return !!localStorage.getItem(cle(id)); } catch { return false; }
}

function lire(id, n) {
  try {
    const s = JSON.parse(localStorage.getItem(cle(id)));
    return s && s.v === 1 && s.n === n ? s : null;
  } catch { return null; }
}

function ecrire(id, etat) {
  try { localStorage.setItem(cle(id), JSON.stringify(etat)); } catch { /* stockage indisponible */ }
}

function effacer(id) {
  try { localStorage.removeItem(cle(id)); } catch { /* idem */ }
}

// Barre d'état noire pendant la séance : iOS teinte le haut de l'écran avec la
// couleur du thème (gris clair en mode clair), ce qui posait un voile blanc
// flouté sur l'écran noir de la séance.
export function useBarreEtatNoire() {
  useEffect(() => {
    const meta = document.querySelector('meta[name="theme-color"]');
    const avant = meta?.getAttribute("content");
    meta?.setAttribute("content", "#000000");
    document.documentElement.classList.add("barre-noire");
    return () => {
      document.documentElement.classList.remove("barre-noire");
      if (avant) meta?.setAttribute("content", avant);
    };
  }, []);
}

// Écran allumé pendant la séance (redemandé au retour sur la page)
export function useEcranAllume() {
  useEffect(() => {
    let verrou = null;
    let actif = true;
    const demander = async () => {
      try {
        if (actif && document.visibilityState === "visible" && navigator.wakeLock) {
          verrou = await navigator.wakeLock.request("screen");
        }
      } catch { /* refusé : tant pis */ }
    };
    demander();
    document.addEventListener("visibilitychange", demander);
    return () => {
      actif = false;
      document.removeEventListener("visibilitychange", demander);
      verrou?.release?.().catch(() => {});
    };
  }, []);
}

// ── Petits éléments ─────────────────────────────────────────────────────────
export function Anneau({ part, couleur, children, className = "w-[220px] lg:w-[300px]" }) {
  const c = 2 * Math.PI * 45;
  return (
    <div className={clsx("relative mx-auto aspect-square max-w-full", className)}>
      <svg viewBox="0 0 100 100" className="w-full h-full -rotate-90" aria-hidden>
        <circle cx="50" cy="50" r="45" fill="none" stroke="#2c2c2e" strokeWidth="7" />
        <circle cx="50" cy="50" r="45" fill="none" stroke={couleur} strokeWidth="7" strokeLinecap="round"
          strokeDasharray={c} strokeDashoffset={c * (1 - Math.min(1, Math.max(0, part)))}
          style={{ transition: "stroke-dashoffset 0.25s linear" }} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">{children}</div>
    </div>
  );
}

export function Surtitre({ couleur = VIOLET, children }) {
  return <p className="text-[13px] lg:text-[15px] font-semibold uppercase tracking-[0.06em]" style={{ color: couleur }}>{children}</p>;
}

export function Nom({ children }) {
  return <h2 className="mt-1.5 text-[28px] lg:text-[40px] font-bold leading-[1.1] tracking-[-0.02em] text-balance">{children}</h2>;
}

export function Puce({ children }) {
  return <span className="rounded-[10px] bg-[#1c1c1e] px-2.5 py-1.5 text-[13px] lg:text-[15px] text-white/60 [&_b]:font-semibold [&_b]:text-white">{children}</span>;
}

export function Bouton({ couleur = VIOLET, sombre = false, className, children, ...p }) {
  return (
    <button type="button" {...p}
      className={clsx("h-14 w-full rounded-[16px] text-[17px] font-semibold flex items-center justify-center gap-2 active:scale-[0.98] transition-transform focus-visible:outline focus-visible:outline-[3px] focus-visible:outline-offset-2 focus-visible:outline-[#0A84FF]", className)}
      style={sombre ? { background: "#2c2c2e", color: "#fff" } : { background: couleur, color: couleur === VIOLET ? "#fff" : "#000" }}>
      {children}
    </button>
  );
}

export function Ensuite({ titre, detail, onClick }) {
  if (!titre) return null;
  // Bloc de plusieurs exercices : l'encart s'ouvre sur leur liste
  if (onClick) {
    return (
      <button type="button" onClick={onClick} aria-haspopup="dialog"
        className="w-full text-left rounded-[14px] bg-[#1c1c1e] px-4 py-3 flex items-center gap-3 ring-[1.5px] ring-inset active:scale-[0.98] transition-transform"
        style={{ "--tw-ring-color": "rgba(48,209,88,.55)" }}>
        <span className="flex-1 min-w-0">
          <span className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-white/30">Ensuite</span>
          <span className="block text-[15px] font-semibold truncate">{titre}</span>
          {detail && <span className="block text-[13px] text-white/60 truncate">{detail}</span>}
        </span>
        <span className="shrink-0 flex items-center gap-0.5 text-[13px] font-semibold text-white/60">
          Voir<svg viewBox="0 0 8 14" className="w-2 h-3" aria-hidden><path d="M1.5 1.5L6.5 7l-5 5.5" stroke="currentColor" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </span>
      </button>
    );
  }
  return (
    <div className="rounded-[14px] bg-[#1c1c1e] px-4 py-3 flex items-center justify-between gap-3">
      <div className="min-w-0">
        <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-white/30">Ensuite</p>
        <p className="text-[15px] font-semibold truncate">{titre}</p>
      </div>
      {detail && <span className="font-rounded text-[15px] font-semibold text-white/60 shrink-0">{detail}</span>}
    </div>
  );
}

// Temps de repos en ligne (fenêtre des exercices, lecteur 3D) : chiffres et barre qui se vide
export function BarreRepos({ reste, total, titre, compact = false }) {
  const part = total ? Math.min(1, Math.max(0, reste / total)) : 0;
  return (
    <div role="timer" aria-label={`${titre} : ${fmtChrono(Math.ceil(reste))} sur ${fmtChrono(total)}`}
      className={compact ? "rounded-[14px] bg-black/55 px-3.5 py-2.5" : undefined}>
      <div className="flex items-baseline gap-2">
        {compact && <span className="flex-1 text-[12px] font-semibold uppercase tracking-[0.06em]" style={{ color: VERT }}>{titre}</span>}
        <span className={clsx("font-rounded font-bold leading-none tracking-[-0.03em] chiffres", compact ? "text-[22px]" : "text-[44px] lg:text-[52px]")}>{fmtChrono(Math.ceil(reste))}</span>
        <span className="text-[13px] text-white/60">sur {fmtChrono(total)}</span>
      </div>
      <div className={clsx("rounded-full bg-[#2c2c2e] overflow-hidden", compact ? "mt-2 h-1" : "mt-3 h-1.5")}>
        <div className="h-full rounded-full" style={{ width: `${part * 100}%`, background: VERT, transition: "width 0.25s linear" }} />
      </div>
    </div>
  );
}

// « 12 » → 12 reps ; « 45 s » → 45 s ; « max » → texte
function GrandNombre({ e }) {
  const m = /^(\d+(?:[,.]\d+)?)\s*(.*)$/.exec(e.reps ?? "");
  return (
    <div className="text-center">
      {m ? (
        <p className="font-rounded font-bold leading-none tracking-[-0.04em] chiffres">
          <span className="text-[96px] lg:text-[136px]">{m[1]}</span>
          <span className="ml-1 text-[22px] lg:text-[28px] font-semibold text-white/60">{e.duree ? "s" : m[2] || "reps"}</span>
        </p>
      ) : (
        <p className="font-rounded text-[44px] font-bold">{e.reps}</p>
      )}
      {e.unite && <p className="mt-1 text-[15px] text-white/60">{e.unite}</p>}
    </div>
  );
}

function Points({ total, faites }) {
  if (total < 2) return null;
  return (
    <div className="flex justify-center gap-2" aria-label={`${faites} séries sur ${total}`}>
      {Array.from({ length: total }, (_, i) => (
        <i key={i} className="w-[9px] h-[9px] rounded-full"
          style={{ background: i < faites ? VIOLET : i === faites ? "#fff" : "#2c2c2e" }} />
      ))}
    </div>
  );
}

export const Croix = () => (
  <svg viewBox="0 0 12 12" className="w-3 h-3" aria-hidden><path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
);
export const Lecture = ({ className = "w-3.5 h-3.5" }) => (
  <svg viewBox="0 0 12 14" className={className} aria-hidden><path d="M1 1.5v11a1 1 0 0 0 1.5.86l9-5.5a1 1 0 0 0 0-1.72l-9-5.5A1 1 0 0 0 1 1.5z" fill="currentColor" /></svg>
);
// Ouvre le lecteur 3D du mouvement : bien visible à la première série, discret ensuite
function VoirMouvement({ discret, onClick }) {
  return (
    <button type="button" onClick={onClick}
      className={clsx("mt-3 self-start inline-flex items-center gap-1.5 rounded-full font-semibold active:scale-95 transition-transform",
        discret ? "px-2.5 py-1 text-[13px] text-white/60 bg-[#1c1c1e]" : "px-3.5 py-2 text-[14px] lg:text-[15px]")}
      style={discret ? undefined : { background: "rgba(175,82,222,.18)", color: "#D9A6F0" }}>
      <Lecture className="w-2.5 h-3" />Voir le mouvement
    </button>
  );
}

export const Coche = ({ className = "w-[18px] h-[18px]" }) => (
  <svg viewBox="0 0 16 16" className={className} aria-hidden><path d="M3 8.5l3.2 3.2L13 5" stroke="currentColor" strokeWidth="2.4" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>
);

// ── Séance ───────────────────────────────────────────────────────────────────
export default function SeanceEnCours({ s, contenu, onClose, onEnregistree }) {
  useVerrouDefilement(true);
  useEcranAllume();
  useBarreEtatNoire();
  const { exercices, etapes } = useMemo(() => construireSeance(contenu), [contenu]);
  const catalogue = usePictogrammes();
  const catalogueAnim = useAnimations();
  const anims = useMemo(() => exercices.map((e) => animationExercice(e.nom, catalogueAnim)), [exercices, catalogueAnim]);
  const [mouvement, setMouvement] = useState(null);
  const mouvementRef = useRef(null);
  mouvementRef.current = mouvement;
  const pictos = useMemo(() => exercices.map((e) => tracesExercice(e.nom, catalogue)), [exercices, catalogue]);

  const [etat, setEtat] = useState(() => lire(s.id, etapes.length) ?? {
    v: 1, n: etapes.length, idx: 0, debut: Date.now(),
    minuteurFin: null, minuteurTotal: null, decompteFin: null, emomDebut: null, ex: {},
  });
  const [now, setNow] = useState(Date.now());
  const [menu, setMenu] = useState(false);
  // Fenêtre des exercices du bloc suivant, ouverte depuis l'encart « Ensuite » pendant un repos
  const [blocVu, setBlocVu] = useState(false);
  const blocVuRef = useRef(false);
  blocVuRef.current = blocVu;
  const glisse = useRef(null);
  const [decale, setDecale] = useState(0);
  const [goJusqua, setGoJusqua] = useState(0);
  const dernierBip = useRef(null);
  const sp = useSpotify();
  const musique = <BandeauSpotify sp={sp} />;

  useEffect(() => { ecrire(s.id, etat); }, [s.id, etat]);
  // Fin du repos (ou repos passé) : la fenêtre se ferme
  useEffect(() => { setBlocVu(false); setDecale(0); }, [etat.idx]);
  useEffect(() => {
    prechargerSon();
    const t = setInterval(() => setNow(Date.now()), 200);
    return () => { clearInterval(t); couperSon(); };
  }, []);

  const etape = etapes[etat.idx] ?? etapes[etapes.length - 1];
  const k = etape.k;
  const ex = k != null ? exercices[k] : null;
  const suivi = (k != null && etat.ex[k]) || {};

  // Passage à l'étape `idx` (le repos démarre tout seul)
  function aller(st, idx, exMaj = st.ex) {
    const et = etapes[Math.min(idx, etapes.length - 1)];
    const t = Date.now();
    const exS = { ...exMaj };
    if (et.k != null && !exS[et.k]?.debut) exS[et.k] = { ...exS[et.k], debut: t };
    return {
      ...st, idx: Math.min(idx, etapes.length - 1), ex: exS,
      minuteurFin: et.type === "repos" ? t + et.duree * 1000 : null,
      minuteurTotal: et.type === "repos" ? et.duree : null,
      decompteFin: null, emomDebut: null, amrapDebut: null,
    };
  }
  const suivant = () => setEtat((st) => aller(st, st.idx + 1));
  const majEx = (kk, champs) => setEtat((st) => ({ ...st, ex: { ...st.ex, [kk]: { ...st.ex[kk], ...champs } } }));

  function validerSerie(i) {
    setEtat((st) => aller(st, st.idx + 1, { ...st.ex, [k]: { ...st.ex[k], series_faites: i } }));
  }
  // EMOM en alternance : l'exercice (ou le repos, null) de la minute `m`, comptée à partir de 0
  const tourDe = (et, m) => et.rotation[m % et.rotation.length];
  const minutesEmom = etape.type === "emom" ? etape.minutes ?? ex.series : 0;
  function finEmom(faites) {
    setEtat((st) => {
      const exS = { ...st.ex };
      if (etape.rotation) {
        etape.ks.forEach((i) => {
          let n = 0;
          for (let m = 0; m < faites; m += 1) if (tourDe(etape, m) === i) n += 1;
          exS[i] = { ...exS[i], series_faites: n };
        });
      } else exS[k] = { ...exS[k], series_faites: faites };
      return aller(st, st.idx + 1, exS);
    });
  }
  // Un circuit AMRAP couvre plusieurs exercices : ils se terminent ensemble
  const blocDe = (et) => et.ks ?? [et.k];
  function finExercice() {
    setEtat((st) => {
      const t = Date.now();
      const exS = { ...st.ex };
      const tours = st.ex[k]?.tours ?? 0;
      blocDe(etape).forEach((i) => { exS[i] = { ...exS[i], fin: t, ...(etape.amrap ? { series_faites: tours } : {}) }; });
      return aller(st, st.idx + 1, exS);
    });
  }
  function finAmrap() {
    setEtat((st) => aller(st, st.idx + 1, { ...st.ex, [k]: { ...st.ex[k], amrap_fin: Date.now() } }));
  }
  const majTours = (d) => setEtat((st) => ({ ...st, ex: { ...st.ex, [k]: { ...st.ex[k], tours: Math.max(0, (st.ex[k]?.tours ?? 0) + d) } } }));
  function passerExercice() {
    setMenu(false);
    setEtat((st) => {
      const dernierDuBloc = Math.max(...blocDe(etape));
      const prochaine = etapes.findIndex((et, i) => i > st.idx && (et.k == null || et.k > dernierDuBloc));
      const exS = { ...st.ex };
      blocDe(etape).forEach((i) => { exS[i] = { ...exS[i], passe: true, fin: Date.now() }; });
      return aller(st, prochaine < 0 ? etapes.length - 1 : prochaine, exS);
    });
  }
  // Le décompte sonore part dans le geste lui-même, d'un bloc (sinon « trois » pouvait tomber en bip, puis les mots un à un)
  const lancerDecompte = () => { lancerDecompteSon("go"); setEtat((st) => ({ ...st, decompteFin: Date.now() + 3000 })); };
  const ajouter15 = () => couperSon() || setEtat((st) => ({ ...st, minuteurFin: st.minuteurFin + 15000, minuteurTotal: st.minuteurTotal + 15 }));

  // Bips et fins de minuteur
  const bipUneFois = (c) => { if (dernierBip.current !== c) { dernierBip.current = c; return true; } return false; };
  useEffect(() => {
    if (etat.decompteFin) {
      const r = Math.ceil((etat.decompteFin - now) / 1000);
      if (r <= 0) {
        bipLong("go");
        setGoJusqua(Date.now() + 700);
        setEtat((st) => (etape.type === "emom"
          ? { ...st, decompteFin: null, emomDebut: st.decompteFin }
          : etape.type === "amrap"
            ? { ...st, decompteFin: null, amrapDebut: st.decompteFin }
            : { ...st, decompteFin: null, minuteurFin: st.decompteFin + ex.duree * 1000, minuteurTotal: ex.duree }));
      } else if (r <= 3 && bipUneFois(`d${etat.decompteFin}-${r}`)) bipCourt(r, "go", etat.decompteFin - now);
    } else if (etat.minuteurFin) {
      const r = Math.ceil((etat.minuteurFin - now) / 1000);
      // fin du repos → on repart ; fin d'un exercice chronométré → repos ;
      // fin de la pause avant un EMOM : simple bip (l'EMOM a son propre décompte avec « go »)
      const motFin = etape.type !== "repos" ? "repos" : etape.avantEmom ? "bip" : "go";
      if (r <= 0) {
        if (bipUneFois(`f${etat.minuteurFin}`)) {
          bipLong(motFin);
          if (etape.type === "repos") suivant();
          else if (etape.type === "serie") validerSerie(etape.i);
        }
      } else if (r <= 3 && bipUneFois(`m${etat.minuteurFin}-${r}`)) bipCourt(r, motFin, etat.minuteurFin - now);
    } else if (etape.type === "emom" && etat.emomDebut) {
      const ecoule = now - etat.emomDebut;
      if (ecoule >= minutesEmom * 60000) {
        if (bipUneFois(`e-fin${etat.emomDebut}`)) { bipLong("repos"); finEmom(minutesEmom); }
      } else {
        const m = Math.floor(ecoule / 60000);
        const r = Math.ceil((60000 - (ecoule % 60000)) / 1000);
        // minute de repos d'un EMOM en alternance : « repos » au lieu de « go »
        const mot = (mm) => (mm >= minutesEmom || (etape.rotation && tourDe(etape, mm) == null) ? "repos" : "go");
        if (m > 0 && bipUneFois(`g${etat.emomDebut}-${m}`)) bipLong(mot(m));
        else if (r <= 3 && bipUneFois(`e${etat.emomDebut}-${m}-${r}`)) bipCourt(r, mot(m + 1), 60000 - (ecoule % 60000));
      }
    } else if (etape.type === "amrap" && etat.amrapDebut) {
      const total = etape.minutes * 60000;
      const ecoule = now - etat.amrapDebut;
      if (ecoule >= total) {
        if (bipUneFois(`a-fin${etat.amrapDebut}`)) { bipLong("repos"); finAmrap(); }
      } else {
        const r = Math.ceil((total - ecoule) / 1000);
        if (r <= 3 && bipUneFois(`a${etat.amrapDebut}-${r}`)) bipCourt(r, "repos", total - ecoule);
      }
    }
  }, [now]); // eslint-disable-line react-hooks/exhaustive-deps

  const enregistrer = useMutation({
    mutationFn: () => {
      const fin = Date.now();
      const deroule = {
        debut: new Date(etat.debut).toISOString(),
        fin: new Date(fin).toISOString(),
        duree_s: Math.round((fin - etat.debut) / 1000),
        exercices: exercices.map((e, i) => {
          const x = etat.ex[i] || {};
          return {
            numero: e.numero, nom: e.nom, emom: e.emom || !!e.tournant, prescription: prescription(e), reps: e.reps ?? null, charge: e.charge,
            series_prevues: e.series, series_faites: x.series_faites ?? 0, passe: !!x.passe,
            difficulte: x.difficulte ?? null, ressenti: (x.ressenti || "").trim() || null,
            duree_s: x.debut && x.fin ? Math.round((x.fin - x.debut) / 1000) : null,
            // Départ du bloc depuis le début de la séance : sert à lire la fréquence cardiaque de ce bloc-là
            debut_s: x.debut ? Math.max(0, Math.round((x.debut - etat.debut) / 1000)) : null,
            ...(e.amrap ? { amrap_min: e.amrap } : {}),
            ...(e.max && x.reps_faites != null && x.reps_faites !== "" ? { reps_faites: Number(x.reps_faites) } : {}),
          };
        }),
      };
      // Résultat de chaque circuit AMRAP : tours complets + reps du tour entamé
      const circuits = etapes.filter((et) => et.type === "amrap").map((et) => {
        const x = etat.ex[et.k] || {};
        return {
          minutes: et.minutes, tours: x.tours ?? 0, reps_plus: Number(x.reps_plus) || 0, passe: !!x.passe,
          difficulte: x.difficulte ?? null, ressenti: (x.ressenti || "").trim() || null,
          exercices: et.ks.map((i) => ({ nom: exercices[i].nom, reps: exercices[i].reps ?? null })),
        };
      });
      if (circuits.length) deroule.amrap = circuits;
      // Effort global (1 à 10) : il devient le RPE de l'activité reliée à cette séance
      if (etat.effort) deroule.effort_global = etat.effort;
      return modifierPrevue(s.id, { deroule });
    },
    onSuccess: () => { effacer(s.id); onEnregistree(); },
  });

  // Action principale (Espace / Entrée au clavier)
  let principale = null;
  if (etape.type === "echauffement") principale = suivant;
  else if (etape.type === "serie") principale = ex.duree && !etat.minuteurFin ? (etat.decompteFin ? null : lancerDecompte) : () => validerSerie(etape.i);
  else if (etape.type === "emom") principale = etat.emomDebut || etat.decompteFin ? null : lancerDecompte;
  else if (etape.type === "amrap") principale = etat.decompteFin || etat.amrapDebut ? null : lancerDecompte;
  else if (etape.type === "repos") principale = suivant;
  else if (etape.type === "ressenti") principale = finExercice;
  else if (etape.type === "fin") principale = enregistrer.isPending ? null : () => enregistrer.mutate();
  const spDeplie = useRef(false);
  spDeplie.current = sp.deplie;
  const principaleRef = useRef(principale);
  principaleRef.current = principale;
  useEffect(() => {
    const touche = (ev) => {
      // Échap est pris ici en premier (phase de capture) : sinon la feuille du Plan qui contient la séance se fermait avec
      if (ev.key === "Escape") {
        ev.stopPropagation();
        if (mouvementRef.current != null) setMouvement(null);
        else if (blocVuRef.current) setBlocVu(false);
        else if (!spDeplie.current) setMenu((m) => !m);
        return;
      }
      if (ev.target.closest?.("textarea, input, [aria-label='Lecteur Spotify']") || spDeplie.current || mouvementRef.current != null) return;
      if (ev.key === " " || ev.key === "Enter") { ev.preventDefault(); debloquerSon(); principaleRef.current?.(); }
      if (ev.key === "ArrowRight" && etapes[etat.idx]?.type === "repos") { ev.preventDefault(); suivant(); }
    };
    window.addEventListener("keydown", touche, true);
    return () => window.removeEventListener("keydown", touche, true);
  }, [etat.idx]); // eslint-disable-line react-hooks/exhaustive-deps

  // Avancement : un segment par exercice
  const avancement = exercices.map((_, i) => {
    if (etape.type === "fin") return 1;
    if (k == null) return 0;
    if (etape.ks?.includes(i)) {
      if (etape.type === "ressenti") return 1;
      const depart = etat.amrapDebut ?? etat.emomDebut;
      return depart ? Math.min(1, (now - depart) / (etape.minutes * 60000)) : 0;
    }
    if (i < k) return 1;
    if (i > k) return 0;
    // Seules les étapes d'effort comptent (séries, EMOM) : pas les repos ni le ressenti
    const siennes = etapes.map((et, j) => [et, j]).filter(([et]) => et.k === i && (et.type === "serie" || et.type === "emom"));
    if (!siennes.length) return etat.idx > etapes.findIndex((et) => et.k === i) ? 1 : 0;
    // Étape en cours remplie en temps réel : minutes écoulées de l'EMOM, chrono d'un exercice en durée
    let enCours = 0;
    if (etape.type === "emom" && etat.emomDebut) {
      enCours = Math.min(1, (now - etat.emomDebut) / (ex.series * 60000));
    } else if (etape.type === "serie" && etat.minuteurFin && etat.minuteurTotal) {
      enCours = Math.min(1, Math.max(0, 1 - (etat.minuteurFin - now) / (etat.minuteurTotal * 1000)));
    }
    return (siennes.filter(([, j]) => j < etat.idx).length + enCours) / siennes.length;
  });
  // Segments de la barre : les exercices d'un même AMRAP n'en font qu'un
  const segments = [];
  avancement.forEach((p, i) => {
    const am = etapes.find((et) => (et.type === "amrap" || et.type === "emom") && et.ks?.includes(i));
    const dernier = segments[segments.length - 1];
    if (am && dernier?.amrap === am) { dernier.n += 1; return; }
    segments.push({ i, p, n: 1, amrap: am ?? null, minutes: am?.minutes });
  });

  const decompte = etat.decompteFin ? Math.max(1, Math.ceil((etat.decompteFin - now) / 1000)) : null;
  const reste = etat.minuteurFin ? Math.max(0, (etat.minuteurFin - now) / 1000) : null;

  // Description courte de l'étape suivante
  function ensuite() {
    const et = etapes[etat.idx + 1];
    if (!et || et.type === "fin") return [null];
    const e = exercices[et.k];
    if (et.type === "serie") {
      const titre = et.k === k && e.series > 1 ? `Série ${et.i} · ${e.reps}` : `${e.nom} · ${prescription(e)}`;
      return [titre, e.charge];
    }
    if (et.type === "emom" && et.rotation) return [`EMOM ${et.minutes} min`, `${et.ks.length} exercices en alternance`];
    if (et.type === "emom") return [`${e.nom} · EMOM ${e.series} min`, e.reps ? `${e.reps} reps` : null];
    if (et.type === "amrap") return [`AMRAP ${et.minutes} min`, `${et.ks.length} exercices`];
    if (et.type === "repos") return ["Repos", fmtChrono(et.duree)];
    return [null];
  }
  const [ensTitre, ensDetail] = ensuite();

  // Exercices d'un bloc (EMOM en alternance, circuit AMRAP) : pictogramme, reps, ▶︎ vers le mouvement en 3D.
  // `min` : minute de l'EMOM ; `actif` : rang de la minute en cours ; `fond` : sur une fenêtre déjà grise
  function listeBloc(lignes, { compact = false, actif = -1, fond = "#1c1c1e", className } = {}) {
    return (
      <ol className={clsx("rounded-[16px] divide-y divide-white/[0.08]", className)} style={{ background: fond }}>
        {lignes.map(({ i, min }, r) => {
          const e = i != null ? exercices[i] : null;
          const voir = i != null && anims[i] ? () => setMouvement(i) : undefined;
          const ici = r === actif;
          return (
            <li key={r} style={ici ? { background: "rgba(255,159,10,.14)" } : undefined} className="first:rounded-t-[16px] last:rounded-b-[16px]">
              <button type="button" onClick={voir} disabled={!voir} aria-label={voir ? `Voir le mouvement : ${e.nom}` : undefined}
                aria-current={ici ? "step" : undefined}
                className={clsx("w-full text-left flex items-center gap-3 px-3.5 disabled:cursor-default", voir && "active:bg-white/[0.06] transition-colors", compact ? "py-2" : "py-3")}>
                {min != null && <span className="w-11 shrink-0 text-[12px] font-semibold uppercase tracking-[0.04em] chiffres" style={{ color: ici ? ORANGE : "rgba(255,255,255,.3)" }}>min {min}</span>}
                {e ? <Pictogramme traces={pictos[i]} className="w-6 h-6 shrink-0 text-white/60" /> : <span className="w-6 h-6 shrink-0" />}
                <span className="flex-1 min-w-0">
                  <span className={clsx("block text-[15px] lg:text-[17px] font-semibold truncate", !e && "text-white/60")}>{e ? e.nom : "Repos"}</span>
                  {e && !compact && (e.charge || e.consigne) && <span className="block text-[13px] text-white/60 truncate">{[e.charge, e.consigne].filter(Boolean).join(" · ")}</span>}
                </span>
                {e && <span className="font-rounded text-[17px] lg:text-[19px] font-bold chiffres shrink-0">{e.reps ?? "?"}{e.unite ? <span className="ml-1 text-[13px] font-semibold text-white/60">{e.unite}</span> : null}</span>}
                {voir && (
                  <span aria-hidden className={clsx("shrink-0 rounded-full flex items-center justify-center", compact ? "w-7 h-7" : "w-8 h-8")}
                    style={{ background: "rgba(175,82,222,.18)", color: "#D9A6F0" }}><Lecture className="w-2.5 h-3" /></span>
                )}
              </button>
            </li>
          );
        })}
      </ol>
    );
  }

  // Pendant un repos : bloc suivant de plusieurs exercices (EMOM en alternance ou AMRAP), consultable d'avance
  const etSuiv = etapes[etat.idx + 1];
  const blocSuivant = etape.type === "repos" && etSuiv && etSuiv.ks?.length >= 2
    && ((etSuiv.type === "emom" && etSuiv.rotation) || etSuiv.type === "amrap") ? etSuiv : null;
  const titreRepos = etape.avantEmom ? "Pause avant l'EMOM" : "Repos";
  const barreRepos = (compact) => etape.type === "repos" && etat.minuteurTotal
    ? <BarreRepos reste={reste} total={etat.minuteurTotal} titre={titreRepos} compact={compact} /> : null;
  const premier = exercices[0];

  let corps;
  if (etape.type === "echauffement") {
    corps = (
      <>
        <Surtitre>Échauffement</Surtitre>
        <Nom>{etape.texte}</Nom>
        <div className="flex-1" />
        <p className="text-center" aria-label="Durée de l'échauffement">
          <span className="block font-rounded text-[56px] lg:text-[72px] font-bold leading-none tracking-[-0.03em] chiffres">{fmtChrono((now - etat.debut) / 1000)}</span>
          <span className="text-[13px] text-white/60">Touche « Échauffement terminé » quand tu es prêt</span>
        </p>
        <div className="flex-1" />
        {premier && (premier.amrap
          ? <Ensuite titre={`AMRAP ${premier.amrap} min`} detail={`${etapes.find((et) => et.type === "amrap")?.ks.length ?? 1} exercices`} />
          : premier.tournant
          ? <Ensuite titre={`EMOM ${premier.tournant} min`} detail={`${etapes.find((et) => et.type === "emom")?.ks?.length ?? 1} exercices en alternance`} />
          : <Ensuite titre={`${premier.nom} · ${prescription(premier)}`} detail={premier.emom ? `${premier.reps} reps` : premier.charge} />)}
        <div className="h-3" />
        {musique}
        <Bouton onClick={suivant}>Échauffement terminé</Bouton>
      </>
    );
  } else if (etape.type === "repos") {
    corps = (
      <>
        <Surtitre couleur={VERT}>{titreRepos}</Surtitre>
        <div className="flex-1" />
        <Anneau part={reste / etat.minuteurTotal} couleur={VERT}>
          <span className="font-rounded text-[56px] lg:text-[76px] font-bold leading-none tracking-[-0.03em] chiffres">{fmtChrono(Math.ceil(reste))}</span>
          <span className="mt-1.5 text-[13px] lg:text-[15px] text-white/60">sur {fmtChrono(etat.minuteurTotal)}</span>
        </Anneau>
        <div className="flex-1" />
        <Ensuite titre={ensTitre} detail={ensDetail} onClick={blocSuivant ? () => setBlocVu(true) : undefined} />
        <div className="h-3" />
        {musique}
        <div className="flex gap-2.5">
          <Bouton sombre className="!h-12 !text-[15px]" onClick={ajouter15}>+15 s</Bouton>
          <Bouton sombre className="!h-12 !text-[15px]" onClick={suivant}>Passer</Bouton>
        </div>
      </>
    );
  } else if (etape.type === "emom" && etape.rotation) {
    // EMOM en alternance : un exercice par minute, à tour de rôle, jusqu'au bout du temps
    const enCours = !!etat.emomDebut;
    const ecoule = enCours ? now - etat.emomDebut : 0;
    const minute = Math.min(etape.minutes, Math.floor(ecoule / 60000) + 1);
    const resteMinute = 60 - (ecoule % 60000) / 1000;
    const n = etape.rotation.length;
    const actif = enCours ? (minute - 1) % n : -1;
    const iActif = enCours ? etape.rotation[actif] : null;
    const eActif = iActif != null ? exercices[iActif] : null;
    const tours = Math.round((etape.minutes / n) * 10) / 10;
    const rotation = listeBloc(etape.rotation.map((i, r) => ({ i, min: r + 1 })),
      { compact: enCours, actif, className: enCours ? "mt-4" : "mt-5" });
    corps = enCours ? (
      <>
        <Surtitre couleur={eActif ? ORANGE : VERT}>Minute {minute} / {etape.minutes}</Surtitre>
        <Nom>{eActif ? `${eActif.nom}${eActif.reps ? ` · ${eActif.reps}${eActif.unite ? ` ${eActif.unite}` : " reps"}` : ""}` : "Repos"}</Nom>
        <div className="h-4" />
        <Anneau part={resteMinute / 60} couleur={eActif ? ORANGE : VERT} className="w-[190px] lg:w-[260px]">
          <span className="font-rounded text-[52px] lg:text-[72px] font-bold leading-none tracking-[-0.03em] chiffres">{fmtChrono(Math.ceil(resteMinute))}</span>
          <span className="mt-1.5 text-[13px] lg:text-[15px] text-white/60">{minute < etape.minutes ? `avant la minute ${minute + 1}` : "dernière minute"}</span>
        </Anneau>
        {rotation}
        <div className="flex-1 min-h-4" />
        <p className="text-center text-[13px] text-white/60 mb-3">Bips automatiques à 3, 2, 1, GO</p>
        {musique}
        <Bouton sombre onClick={() => finEmom(minute)}>Arrêter l'EMOM</Bouton>
      </>
    ) : (
      <>
        <Surtitre couleur={ORANGE}>EMOM · {etape.minutes} min</Surtitre>
        <Nom>Un exercice par minute, à tour de rôle</Nom>
        <p className="mt-2 text-[14px] leading-5 text-white/60">Au début de chaque minute, fais les répétitions de l'exercice de la minute, puis récupère jusqu'au bip suivant. {Number.isInteger(tours) ? `La rotation se fait ${tours} fois.` : `La rotation tourne pendant ${etape.minutes} min.`}</p>
        {rotation}
        <div className="flex-1 min-h-4" />
        {musique}
        <Bouton couleur={ORANGE} onClick={lancerDecompte}><Lecture />Lancer l'EMOM</Bouton>
      </>
    );
  } else if (etape.type === "emom") {
    const enCours = !!etat.emomDebut;
    const ecoule = enCours ? now - etat.emomDebut : 0;
    const minute = Math.min(ex.series, Math.floor(ecoule / 60000) + 1);
    const resteMinute = 60 - (ecoule % 60000) / 1000;
    corps = enCours ? (
      <>
        <Surtitre couleur={ORANGE}>Minute {minute} / {ex.series}</Surtitre>
        <Nom>{ex.nom}{ex.reps ? ` · ${ex.reps} reps` : ""}</Nom>
        <div className="flex-1" />
        <Anneau part={resteMinute / 60} couleur={ORANGE}>
          <span className="font-rounded text-[56px] lg:text-[76px] font-bold leading-none tracking-[-0.03em] chiffres">{fmtChrono(Math.ceil(resteMinute))}</span>
          <span className="mt-1.5 text-[13px] lg:text-[15px] text-white/60">{minute < ex.series ? `avant la minute ${minute + 1}` : "dernière minute"}</span>
        </Anneau>
        <div className="flex-1" />
        <p className="text-center text-[13px] text-white/60 mb-3">Bips automatiques à 3, 2, 1, GO</p>
        {musique}
        <Bouton sombre onClick={() => finEmom(minute)}>Arrêter l'EMOM</Bouton>
      </>
    ) : (
      <>
        <Surtitre couleur={ORANGE}>EMOM · {ex.series} min</Surtitre>
        <Nom>{ex.nom}</Nom>
        {ex.consigne && <p className="mt-2 text-[14px] leading-5 text-white/60 line-clamp-3">{ex.consigne}</p>}
        {anims[k] && <VoirMouvement onClick={() => setMouvement(k)} />}
        <div className="flex-1" />
        <GrandNombre e={ex} />
        <p className="text-center text-[14px] text-white/60 mt-1">au début de chaque minute</p>
        <div className="flex-1" />
        {(ex.charge || ex.historique) && (
          <div className="flex flex-wrap justify-center gap-1.5 mb-3.5">
            {ex.charge && <Puce><b>{ex.charge}</b></Puce>}
            {ex.historique && <Puce>Dernière fois <b>{ex.historique}</b></Puce>}
          </div>
        )}
        {musique}
        <Bouton couleur={ORANGE} onClick={lancerDecompte}><Lecture />Lancer l'EMOM</Bouton>
      </>
    );
  } else if (etape.type === "amrap") {
    const enCours = !!etat.amrapDebut;
    const total = etape.minutes * 60;
    const resteA = enCours ? Math.max(0, total - (now - etat.amrapDebut) / 1000) : total;
    // Le circuit, rappelé tout du long (pictogramme, reps, 3D avant de lancer)
    const circuit = listeBloc(etape.ks.map((i) => ({ i })), { compact: enCours, className: enCours ? "mt-4" : "mt-5" });
    // Pendant le circuit : rien à toucher, juste le chrono et les exercices ; les tours se notent à la fin
    corps = enCours ? (
      <>
        <Surtitre couleur={ORANGE}>AMRAP · {etape.minutes} min</Surtitre>
        <div className="h-4" />
        <Anneau part={resteA / total} couleur={ORANGE} className="w-[210px] lg:w-[280px]">
          <span className="font-rounded text-[56px] lg:text-[76px] font-bold leading-none tracking-[-0.03em] chiffres">{fmtChrono(Math.ceil(resteA))}</span>
          <span className="mt-1.5 text-[13px] lg:text-[15px] text-white/60">restantes</span>
        </Anneau>
        {circuit}
        <div className="flex-1 min-h-4" />
        <p className="text-center text-[13px] text-white/60 mb-3">Le plus de tours possible · bips à 3, 2, 1 avant la fin</p>
        {musique}
      </>
    ) : (
      <>
        <Surtitre couleur={ORANGE}>AMRAP · {etape.minutes} min</Surtitre>
        <Nom>Le plus de tours possible</Nom>
        <p className="mt-2 text-[14px] leading-5 text-white/60">Enchaîne les exercices dans l'ordre, puis recommence, sans t'arrêter. Au « GO », le chrono de {etape.minutes} min démarre ; tu noteras tes tours à la fin.</p>
        {circuit}
        <div className="flex-1 min-h-4" />
        {ex.historique && <div className="flex justify-center mb-3.5"><Puce>Dernière fois <b>{ex.historique}</b></Puce></div>}
        {musique}
        <Bouton couleur={ORANGE} onClick={lancerDecompte}><Lecture />Lancer l'AMRAP</Bouton>
      </>
    );
  } else if (etape.type === "serie") {
    const chrono = ex.duree && etat.minuteurFin;
    corps = (
      <>
        <Surtitre>{ex.series > 1 ? `Série ${etape.i} sur ${ex.series}` : ex.section ?? "Exercice"}</Surtitre>
        <Nom>{ex.nom}</Nom>
        {ex.consigne && <p className="mt-2 text-[14px] leading-5 text-white/60 line-clamp-3">{ex.consigne}</p>}
        {anims[k] && !chrono && <VoirMouvement discret={etape.i > 1} onClick={() => setMouvement(k)} />}
        <div className="flex-1" />
        {chrono ? (
          <Anneau part={reste / etat.minuteurTotal} couleur={VIOLET}>
            <span className="font-rounded text-[56px] lg:text-[76px] font-bold leading-none tracking-[-0.03em] chiffres">{fmtChrono(Math.ceil(reste))}</span>
            {ex.unite && <span className="mt-1.5 text-[13px] text-white/60">{ex.unite}</span>}
          </Anneau>
        ) : <GrandNombre e={ex} />}
        <div className="h-4" />
        <Points total={ex.series} faites={etape.i - 1} />
        <div className="flex-1" />
        {(ex.charge || ex.historique) && (
          <div className="flex flex-wrap justify-center gap-1.5 mb-3.5">
            {ex.charge && <Puce><b>{ex.charge}</b></Puce>}
            {ex.historique && <Puce>Dernière fois <b>{ex.historique}</b></Puce>}
          </div>
        )}
        {musique}
        {ex.duree && !chrono ? (
          <Bouton onClick={lancerDecompte}><Lecture />Lancer {ex.reps}</Bouton>
        ) : (
          <Bouton onClick={() => validerSerie(etape.i)}><Coche />{chrono ? "Terminer la série" : "Série terminée"}</Bouton>
        )}
      </>
    );
  } else if (etape.type === "ressenti") {
    const dernier = exercices.length - 1 === Math.max(...blocDe(etape));
    const champ = "w-full rounded-[14px] bg-[#1c1c1e] px-3.5 py-3 text-[16px] text-white placeholder:text-white/30 outline-none focus:ring-2 focus:ring-[#BF5AF2]";
    const libelle = "block mt-6 mb-2 ml-0.5 text-[12px] font-semibold uppercase tracking-[0.06em] text-white/30";
    const tours = suivi.tours ?? 0;
    corps = etape.amrap ? (
      // Fin de l'AMRAP : on note seulement les tours (et, si on veut, les reps du tour entamé)
      <>
        <Surtitre couleur={VERT}>Temps écoulé</Surtitre>
        <Nom>Combien de tours as-tu faits ?</Nom>
        <div className="flex-1" />
        <div className="flex items-center justify-center gap-6">
          <button type="button" onClick={() => majTours(-1)} disabled={!tours} aria-label="Retirer un tour"
            className="w-14 h-14 rounded-full bg-[#2c2c2e] text-[28px] font-semibold disabled:opacity-30 active:scale-95 transition-transform">−</button>
          <p className="text-center min-w-[130px]" aria-live="polite">
            <span className="block font-rounded text-[80px] lg:text-[96px] font-bold leading-none chiffres">{tours}</span>
            <span className="text-[14px] text-white/60">{tours > 1 ? "tours complets" : "tour complet"}</span>
          </p>
          <button type="button" onClick={() => majTours(1)} aria-label="Ajouter un tour"
            className="w-14 h-14 rounded-full text-[28px] font-semibold active:scale-95 transition-transform" style={{ background: ORANGE }}>+</button>
        </div>
        <label htmlFor="reps-plus" className={clsx(libelle, "text-center !ml-0 !mt-8")}>Reps du tour entamé (facultatif)</label>
        <input id="reps-plus" type="number" inputMode="numeric" min="0" value={suivi.reps_plus ?? ""} placeholder="0"
          onChange={(ev) => majEx(k, { reps_plus: ev.target.value })} className={clsx(champ, "mx-auto !w-32 font-rounded text-[22px] font-bold text-center")} />
        <div className="flex-1 min-h-4" />
        <Bouton onClick={finExercice}><Coche />{dernier ? "Terminer la séance" : "Exercice suivant"}</Bouton>
      </>
    ) : (
      <>
        <Surtitre couleur={VERT}>{etape.tournant ? "EMOM terminé" : "Exercice terminé"}</Surtitre>
        <Nom>{etape.tournant ? etape.ks.map((i) => exercices[i].nom).join(" · ") : ex.nom}</Nom>
        {ex.max && (
          <>
            <label htmlFor="reps-faites" className={libelle}>Répétitions faites</label>
            <input id="reps-faites" type="number" inputMode="numeric" min="0" value={suivi.reps_faites ?? ""} placeholder={ex.historique ? `Dernière fois : ${ex.historique}` : "Ton résultat"}
              onChange={(ev) => majEx(k, { reps_faites: ev.target.value })} className={clsx(champ, "font-rounded text-[22px] font-bold")} />
          </>
        )}
        <p className="mt-6 mb-2 ml-0.5 text-[12px] font-semibold uppercase tracking-[0.06em] text-white/30">Difficulté</p>
        <div className="grid grid-cols-4 gap-1.5">
          {DIFFICULTES.map(([v, l]) => (
            <button key={v} type="button" onClick={() => majEx(k, { difficulte: suivi.difficulte === v ? null : v })}
              aria-pressed={suivi.difficulte === v}
              className="rounded-[12px] py-2.5 text-[14px] font-semibold border-[1.5px] transition-colors"
              style={suivi.difficulte === v
                ? { borderColor: VIOLET, background: "rgba(191,90,242,0.18)", color: "#fff" }
                : { borderColor: "transparent", background: "#1c1c1e", color: "rgba(235,235,245,0.6)" }}>
              {l}
            </button>
          ))}
        </div>
        <label htmlFor="ressenti-exercice" className="block mt-5 mb-2 ml-0.5 text-[12px] font-semibold uppercase tracking-[0.06em] text-white/30">Ressenti</label>
        <textarea id="ressenti-exercice" rows={4} value={suivi.ressenti ?? ""}
          onChange={(ev) => majEx(k, { ressenti: ev.target.value })}
          placeholder="Dernière série à la limite, douleur, charge trop légère…"
          className="w-full resize-none rounded-[14px] bg-[#1c1c1e] px-3.5 py-3 text-[16px] leading-[22px] text-white placeholder:text-white/30 outline-none focus:ring-2 focus:ring-[#BF5AF2]" />
        <div className="flex-1 min-h-4" />
        <Bouton onClick={finExercice}>{dernier ? "Terminer la séance" : "Exercice suivant"}</Bouton>
      </>
    );
  } else {
    const faits = exercices.filter((_, i) => !etat.ex[i]?.passe && (etat.ex[i]?.series_faites ?? 0) > 0).length;
    const series = exercices.reduce((n, e, i) => n + (e.emom || e.amrap || e.tournant ? 0 : etat.ex[i]?.series_faites ?? 0), 0);
    const notes = exercices.filter((_, i) => (etat.ex[i]?.ressenti || "").trim() || etat.ex[i]?.difficulte).length;
    const stats = [["Durée", fmtChrono((now - etat.debut) / 1000)], ["Exercices", `${faits}/${exercices.length}`], ["Séries", series], ["Ressentis", notes]];
    corps = (
      <>
        <div className="flex-1" />
        <span className="mx-auto w-16 h-16 rounded-full flex items-center justify-center text-white" style={{ background: VIOLET }}><Coche className="w-8 h-8" /></span>
        <h2 className="mt-4 text-center text-[28px] lg:text-[36px] font-bold tracking-[-0.02em]">Séance terminée</h2>
        <p className="mt-1 text-center text-[14px] text-white/60">{s.titre}</p>
        <div className="mt-6 grid grid-cols-2 gap-2">
          {stats.map(([l, v]) => (
            <div key={l} className="rounded-[14px] bg-[#1c1c1e] px-3.5 py-3">
              <p className="text-[12px] text-white/60">{l}</p>
              <p className="font-rounded text-[26px] font-bold chiffres">{v}</p>
            </div>
          ))}
        </div>
        <p className="mt-6 mb-2 ml-0.5 text-[12px] font-semibold uppercase tracking-[0.06em] text-white/30">Effort global</p>
        <div className="grid grid-cols-10 gap-1">
          {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
            <button key={n} type="button" aria-pressed={etat.effort === n}
              onClick={() => setEtat((st) => ({ ...st, effort: st.effort === n ? null : n }))}
              className="rounded-[10px] py-2.5 font-rounded text-[16px] font-bold chiffres border-[1.5px] transition-colors"
              style={etat.effort === n
                ? { borderColor: VIOLET, background: "rgba(191,90,242,0.18)", color: "#fff" }
                : { borderColor: "transparent", background: "#1c1c1e", color: "rgba(235,235,245,0.6)" }}>
              {n}
            </button>
          ))}
        </div>
        <p className="mt-2 ml-0.5 text-[13px] text-white/60">
          {etat.effort ? `${RPE_LABELS[etat.effort]} · ce sera le RPE de la séance` : "Facultatif : une touche, et le RPE de la séance est noté."}
        </p>
        <div className="flex-1" />
        {enregistrer.isError && <p className="mb-3 text-center text-[14px] text-[#FF453A]">Enregistrement impossible. Vérifie la connexion puis réessaie.</p>}
        <Bouton onClick={() => enregistrer.mutate()} disabled={enregistrer.isPending}>{enregistrer.isPending ? "Enregistrement…" : "Enregistrer"}</Bouton>
      </>
    );
  }

  // Les touchers du lecteur Spotify ne débloquent pas le son (inutile, et ça coupait la musique)
  const debloquer = (ev) => { if (!ev.target.closest?.("[data-spotify]")) debloquerSon(); };

  const ecran = (
    <div className="seance-muscu fixed inset-0 z-[60] flex bg-black text-white font-sans antialiased select-none [&_textarea]:select-text [&_input]:select-text"
      role="dialog" aria-modal="true" aria-label={`Séance en cours : ${s.titre}`}
      onClickCapture={debloquer} onTouchEndCapture={debloquer}>
      <div className="relative flex-1 min-w-0 flex flex-col"
        style={{ paddingTop: "calc(max(12px, env(safe-area-inset-top)) + var(--marge-flou))", paddingBottom: "max(20px, env(safe-area-inset-bottom))" }}>
        {/* Barre du haut : quitter, avancement, chrono de la séance */}
        <div className="flex items-center gap-3 px-4 lg:px-10 pt-1">
          <button type="button" onClick={() => setMenu(true)} aria-label="Options de la séance"
            className="w-[30px] h-[30px] shrink-0 rounded-full bg-[#2c2c2e] text-white/60 flex items-center justify-center"><Croix /></button>
          {/* Un segment par exercice, son pictogramme dessous (hors de l'alignement de la barre) :
              fait estompé, en cours violet, à venir gris */}
          {/* Un circuit AMRAP = un seul segment (le temps du circuit), sans pictogrammes : ils sont dans la liste */}
          <div className={clsx("flex-1 flex gap-[3px]", segments.some((g) => !g.amrap) && "-mb-[18px] lg:-mb-[21px]")}>
            {segments.map((g) => (
              <div key={g.i} className={clsx("min-w-0 flex flex-col items-center gap-[5px]", !g.amrap && "flex-1")}
                style={g.amrap ? { flex: `${g.n} 1 0%` } : undefined} title={g.amrap ? `${g.amrap.type === "emom" ? "EMOM" : "AMRAP"} ${g.minutes ?? ""} min` : exercices[g.i].nom}>
                <i className="block w-full h-1 rounded-full bg-[#2c2c2e] overflow-hidden">
                  <i className="block h-full rounded-full transition-[width] duration-300" style={{ width: `${g.p * 100}%`, background: VIOLET }} />
                </i>
                {!g.amrap && (
                  <Pictogramme traces={pictos[g.i]} className="w-[13px] h-[13px] lg:w-4 lg:h-4 shrink-0 transition-colors duration-300"
                    style={{ color: g.i === k && etape.type !== "fin" ? VIOLET : g.p >= 1 ? "rgba(255,255,255,0.28)" : "rgba(255,255,255,0.55)" }} />
                )}
              </div>
            ))}
          </div>
          <span className="font-rounded text-[13px] lg:text-[15px] font-semibold text-white/60 chiffres shrink-0">{fmtChrono((now - etat.debut) / 1000)}</span>
        </div>

        <main key={etat.idx} className="flex-1 min-h-0 overflow-y-auto scrollbar-hide w-full max-w-[560px] mx-auto px-5 pt-6 flex flex-col animate-[fondu_0.25s_ease-out]">
          {corps}
        </main>

        {/* 3, 2, 1… GO */}
        {(decompte || now < goJusqua) && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center bg-black/75 backdrop-blur-md" aria-live="assertive">
            <span key={decompte ?? "go"} className="font-rounded font-extrabold leading-none text-[150px] lg:text-[200px] animate-[decompte_0.35s_ease-out]"
              style={{ color: decompte ? ORANGE : VERT }}>{decompte ?? "GO"}</span>
          </div>
        )}

        {/* Exercices du bloc suivant, pendant le repos : le temps reste affiché en barre */}
        {blocVu && blocSuivant && (() => {
          const n = blocSuivant.rotation?.length;
          const tours = n ? Math.round((blocSuivant.minutes / n) * 10) / 10 : null;
          const sousTitre = blocSuivant.type === "amrap"
            ? `${blocSuivant.ks.length} exercices · le plus de tours possible`
            : `${blocSuivant.ks.length} exercices en alternance${Number.isInteger(tours) ? ` · ${tours} tours` : ""}`;
          const fermer = () => setBlocVu(false);
          // Glisser vers le bas depuis le haut de la fenêtre la ferme
          const poignee = {
            onTouchStart: (ev) => { glisse.current = ev.touches[0].clientY; },
            onTouchMove: (ev) => { if (glisse.current != null) setDecale(Math.max(0, ev.touches[0].clientY - glisse.current)); },
            onTouchEnd: () => { if (decale > 90) fermer(); glisse.current = null; setDecale(0); },
          };
          return (
            <div className="absolute inset-0 z-[15] flex flex-col justify-end bg-black/60 animate-[fondu_0.2s_ease-out]" onClick={fermer}>
              <div role="dialog" aria-modal="true" aria-label={`Ensuite : ${blocSuivant.type === "amrap" ? "AMRAP" : "EMOM"} ${blocSuivant.minutes} min`}
                onClick={(ev) => ev.stopPropagation()}
                className="w-full max-w-[560px] mx-auto max-h-[88%] flex flex-col rounded-t-[24px] bg-[#1c1c1e] px-4 pt-2"
                style={{ paddingBottom: "max(20px, env(safe-area-inset-bottom))", transform: `translateY(${decale}px)`, transition: glisse.current == null ? "transform 0.2s ease-out" : "none" }}>
                <div {...poignee} style={{ touchAction: "none" }}>
                  <div className="w-9 h-[5px] rounded-full bg-[#48484a] mx-auto mb-3" aria-hidden />
                  <div className="flex items-center justify-between gap-3">
                    <Surtitre couleur={VERT}>{titreRepos}</Surtitre>
                    <button type="button" onClick={fermer} aria-label="Fermer"
                      className="w-[30px] h-[30px] shrink-0 rounded-full bg-[#2c2c2e] text-white/60 flex items-center justify-center"><Croix /></button>
                  </div>
                  <div className="mt-2">{barreRepos(false)}</div>
                  <div className="h-px bg-white/[0.08] mt-4 mb-3.5" />
                </div>
                <div className="flex-1 min-h-0 overflow-y-auto scrollbar-hide">
                  <p className="text-[19px] font-bold tracking-[-0.01em]">{blocSuivant.type === "amrap" ? "AMRAP" : "EMOM"} {blocSuivant.minutes} min</p>
                  <p className="text-[13px] text-white/60 mb-3">{sousTitre}</p>
                  {listeBloc(blocSuivant.rotation
                    ? blocSuivant.rotation.map((i, r) => ({ i, min: r + 1 }))
                    : blocSuivant.ks.map((i) => ({ i })), { fond: "#2c2c2e" })}
                </div>
                <div className="flex gap-2.5 mt-4">
                  <Bouton sombre className="!h-12 !text-[15px]" onClick={ajouter15}>+15 s</Bouton>
                  <Bouton sombre className="!h-12 !text-[15px]" onClick={suivant}>Passer</Bouton>
                </div>
              </div>
            </div>
          );
        })()}

        {/* Options : continuer, passer l'exercice, quitter */}
        {menu && (
          <div className="absolute inset-0 z-20 flex items-end lg:items-center justify-center bg-black/60 p-4" onClick={() => setMenu(false)}>
            <div className="w-full max-w-[400px] space-y-2" onClick={(ev) => ev.stopPropagation()}>
              <div className="rounded-[16px] bg-[#1c1c1e] overflow-hidden divide-y divide-white/10">
                {ex && etape.type !== "ressenti" && (
                  <button type="button" className="w-full h-14 text-[17px]" onClick={passerExercice}>Passer cet exercice</button>
                )}
                <button type="button" className="w-full h-14 text-[17px]" onClick={onClose}>Quitter et reprendre plus tard</button>
                <button type="button" className="w-full h-14 text-[17px] text-[#FF453A]" onClick={() => { effacer(s.id); onClose(); }}>Abandonner la séance</button>
              </div>
              <button type="button" className="w-full h-14 rounded-[16px] bg-[#2c2c2e] text-[17px] font-semibold" onClick={() => setMenu(false)}>Continuer</button>
            </div>
          </div>
        )}
      </div>

      {/* Ordinateur : déroulé de la séance */}
      <aside className="hidden lg:flex w-[300px] shrink-0 flex-col bg-[#1c1c1e] px-4 py-7 overflow-y-auto scrollbar-hide">
        <h3 className="mx-2 mb-3 text-[13px] font-semibold uppercase tracking-[0.06em] text-white/30 truncate">{s.titre}</h3>
        {exercices.map((e, i) => {
          const x = etat.ex[i] || {};
          const fait = etape.type === "fin" || (k != null && i < k);
          const enCours = (i === k || !!etape.ks?.includes(i)) && etape.type !== "fin";
          const sectionNouvelle = i > 0 && e.section !== exercices[i - 1].section && e.section;
          return (
            <div key={i}>
              {sectionNouvelle && <p className="mx-2.5 mt-3 mb-0.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-white/30">{e.section}</p>}
              <button type="button" disabled={!anims[i]} onClick={() => setMouvement(i)}
                title={anims[i] ? "Voir le mouvement en 3D" : undefined}
                className={clsx("w-full text-left flex items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-[14px] disabled:cursor-default",
                enCours ? "bg-[#2c2c2e] font-semibold text-white" : fait ? "text-white/30" : "text-white/60",
                anims[i] && !enCours && "hover:bg-white/[0.05]")}>
                <b className="w-[22px] h-[22px] shrink-0 rounded-full flex items-center justify-center text-[11px] chiffres"
                  style={enCours ? { background: "#fff", color: "#000" } : fait && !x.passe ? { background: VIOLET, color: "#fff" } : { background: "#2c2c2e" }}>
                  {e.numero}
                </b>
                <span className="flex-1 min-w-0 truncate">{e.nom}</span>
                <em className="not-italic text-[12px] text-white/30 chiffres shrink-0">
                  {x.passe ? "passé" : e.amrap || e.tournant ? prescription(e) : enCours && !e.emom ? `${x.series_faites ?? 0}/${e.series}` : e.emom ? `${e.series}′` : prescription(e)}
                </em>
              </button>
            </div>
          );
        })}
        <p className="mt-auto pt-6 mx-2 text-[12px] leading-5 text-white/30">Espace : valider · → : passer le repos · Échap : options</p>
      </aside>
      {mouvement != null && anims[mouvement] && (
        <LecteurMouvement nom={exercices[mouvement].nom} animation={anims[mouvement]} onClose={() => setMouvement(null)}
          bandeau={barreRepos(true)} />
      )}
    </div>
  );
  return createPortal(ecran, document.body);
}
