import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useAuth } from "../AuthContext";

// Lecteur plein écran du mouvement : le mannequin 3D (mannequin.js, chargé à la
// demande) répète l'exercice en boucle. Un doigt / clic glissé tourne autour,
// pincer / molette zoome, deux doigts / clic droit déplacent, double tap recentre.

const VIOLET = "#b79cff", FOND = "#0f0e13";
const PRINCIPAL = "#ff3b24", APPUI = "#ff9a1f";   // mêmes teintes que sur le corps
const VUES = [["depart", "3/4"], ["face", "Face"], ["profil", "Profil"], ["dos", "Dos"]];
const nomMuscle = (m) => (m === "epaules" ? "Épaules" : m[0].toUpperCase() + m.slice(1));
// Exercices de la voûte plantaire : pieds nus, sinon la chaussure cache le geste
const piedsNus = (nom, anim) => !anim.muscles?.length || /pied court|short foot/i.test(nom);

const Rond = ({ className = "", ...p }) => (
  <button type="button" {...p}
    className={`h-10 min-w-10 rounded-full bg-white/[0.14] text-white flex items-center justify-center text-[13px] font-semibold active:scale-95 transition-transform ${className}`} />
);

const Icone = ({ d, plein }) => (
  <svg viewBox="0 0 24 24" className="w-5 h-5" aria-hidden fill={plein ? "currentColor" : "none"}
    stroke={plein ? "none" : "currentColor"} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg>
);

const CROIX = "M6 6l12 12M18 6L6 18";
const PAUSE = "M7 5h3v14H7zM14 5h3v14h-3z";
const LECTURE = "M8 5.5v13a1 1 0 0 0 1.5.86l10-6.5a1 1 0 0 0 0-1.72l-10-6.5A1 1 0 0 0 8 5.5z";
const CENTRE = "M4 9V5a1 1 0 0 1 1-1h4M15 4h4a1 1 0 0 1 1 1v4M20 15v4a1 1 0 0 1-1 1h-4M9 20H5a1 1 0 0 1-1-1v-4M12 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4z";

// `bandeau` : rappel posé sous le titre (temps de repos de la séance en cours)
export default function LecteurMouvement({ nom, animation, onClose, bandeau = null }) {
  const { user } = useAuth();
  const silhouette = user?.sexe === "F" ? "femme" : "homme";
  const boite = useRef(null);
  const scene = useRef(null);
  const frise = useRef(null);
  const reste = useRef(null);
  const avecBandeau = useRef(!!bandeau); // ouvert pendant un repos : le personnage est cadré plus bas
  const [phases, setPhases] = useState([]);
  const [phase, setPhase] = useState("");
  const [pause, setPause] = useState(false);
  const [lent, setLent] = useState(false);
  const [vue, setVue] = useState("depart");
  const [reperes, setReperes] = useState(true);
  const [manip, setManip] = useState(false);
  const [erreur, setErreur] = useState(false);

  useEffect(() => {
    let fini = false, minuteur;
    setErreur(false);
    import("../mannequin.js").then(({ creerScene }) => {
      if (fini || !boite.current) return;
      scene.current = creerScene(boite.current, animation, {
        silhouette, piedsNus: piedsNus(nom, animation), marge: avecBandeau.current ? 0.54 : 0.64,
        // « Descente · 2 s » : la durée est déjà donnée par le décompte
        surPhase: (l) => setPhase(l.split(" · ").filter((x) => !/^\d+(,\d+)? s$/.test(x)).join(" · ")),
        // Personnage introuvable après trois essais : on le dit au lieu de laisser le décor vide
        surErreur: () => setErreur(true),
        // Avancement : écrit directement dans le DOM, sans rendu React à chaque image
        surProgres: (i, x, s) => {
          [...(frise.current?.children ?? [])].forEach((d, k) => { d.firstChild.style.transform = `scaleX(${k < i ? 1 : k === i ? x : 0})`; });
          if (reste.current) reste.current.textContent = `${Math.max(0, s).toFixed(1).replace(".", ",")} s`;
        },
        // Les consignes s'effacent pendant la manipulation, puis reviennent
        surManip: () => { setVue(""); setManip(true); clearTimeout(minuteur); minuteur = setTimeout(() => setManip(false), 1200); },
      });
      setPhases(scene.current.phases.map((p) => p.duree));
    }).catch(() => setErreur(true));
    return () => { fini = true; clearTimeout(minuteur); scene.current?.detruire(); scene.current = null; };
  }, [nom, animation, silhouette]);

  // Échap ferme le lecteur (sans ouvrir le menu de la séance dessous)
  useEffect(() => {
    const touche = (ev) => {
      if (ev.key === "Escape") { ev.preventDefault(); ev.stopImmediatePropagation(); onClose(); }
      if (ev.key === " ") { ev.preventDefault(); ev.stopImmediatePropagation(); setPause(scene.current?.pause() ?? false); }
    };
    window.addEventListener("keydown", touche, true);
    return () => window.removeEventListener("keydown", touche, true);
  }, [onClose]);

  const ralentir = () => { const v = !lent; setLent(v); scene.current?.vitesse(v ? 0.5 : 1); };
  const regarder = (v) => { setVue(v); scene.current?.vue(v); };
  const reperer = () => { const v = !reperes; setReperes(v); scene.current?.reperes(v); };
  const actif = { background: "rgba(138,92,246,.5)" };

  return createPortal(
    <div className="fixed inset-0 z-[80] bg-[#0f0e13] text-white font-sans antialiased select-none"
      role="dialog" aria-modal="true" aria-label={`Mouvement : ${nom}`}>
      <div ref={boite} className="absolute inset-0 cursor-grab active:cursor-grabbing" style={{ touchAction: "none" }} />

      <div className="absolute inset-x-0 top-0 px-4 pointer-events-none"
        style={{ paddingTop: "calc(max(12px, env(safe-area-inset-top)) + var(--marge-flou))" }}>
        <div className="max-w-[560px] mx-auto flex items-center gap-2.5">
          <Rond className="pointer-events-auto" onClick={onClose} aria-label="Fermer"><Icone d={CROIX} /></Rond>
          <h2 className="flex-1 min-w-0 text-center text-[16px] font-semibold truncate">{nom}</h2>
          <Rond className="pointer-events-auto" onClick={() => regarder("depart")} aria-label="Recentrer la vue"><Icone d={CENTRE} /></Rond>
        </div>
        {bandeau && <div className="max-w-[560px] mx-auto mt-3">{bandeau}</div>}
        {animation.muscles?.length > 0 && (
          <ul className="max-w-[560px] mx-auto mt-3 flex flex-wrap justify-center gap-x-3.5 gap-y-1 text-[13px] font-semibold text-white/85" aria-label="Muscles sollicités">
            {animation.muscles.map((m, i) => (
              <li key={m} className="flex items-center gap-1.5">
                <span className="w-[9px] h-[9px] rounded-full" style={{ background: i ? APPUI : PRINCIPAL }} aria-hidden />
                {nomMuscle(m)}<span className="sr-only">{i ? " (en appui)" : " (muscle principal)"}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="absolute inset-x-0 bottom-0 px-4 pt-9 pointer-events-none"
        style={{ paddingBottom: "max(18px, env(safe-area-inset-bottom))", background: `linear-gradient(transparent, ${FOND}e6 38%)` }}>
        <div className="max-w-[560px] mx-auto">
          <div className="flex items-baseline justify-between gap-3">
            <p className="min-w-0 text-[20px] leading-tight font-bold tracking-tight" aria-live="polite">{erreur ? "Impossible d'afficher le mouvement" : phase}</p>
            <span ref={reste} className="flex-none text-[20px] font-bold tabular-nums" style={{ color: "#c9b8ff" }} aria-hidden />
          </div>
          {/* Une barre par temps du mouvement, aussi longue que sa durée */}
          <div ref={frise} className="flex gap-1 mt-2" aria-hidden>
            {phases.map((d, i) => (
              <div key={i} className="h-[5px] min-w-1.5 rounded-full bg-white/15 overflow-hidden" style={{ flex: d }}>
                <div className="h-full origin-left" style={{ background: VIOLET, transform: "scaleX(0)" }} />
              </div>
            ))}
          </div>
          {animation.consignes?.length > 0 && (
            <ul className="mt-3 space-y-1 text-[14px] leading-[1.4] text-white/85 transition-opacity duration-300"
              style={{ opacity: manip ? 0.15 : 1 }}>
              {animation.consignes.map((c, i) => (
                <li key={i} className="relative pl-4">
                  <span className="absolute left-0.5 top-[7px] w-[5px] h-[5px] rounded-full" style={{ background: VIOLET }} aria-hidden />{c}
                </li>
              ))}
            </ul>
          )}
          <div className="flex items-center gap-2 mt-3.5 pointer-events-auto">
            <Rond className="flex-none" onClick={() => setPause(scene.current?.pause() ?? false)} aria-label={pause ? "Reprendre" : "Pause"}>
              <Icone d={pause ? LECTURE : PAUSE} plein />
            </Rond>
            <Rond onClick={ralentir} aria-pressed={lent} aria-label="Ralenti" className="flex-none px-2.5" style={lent ? actif : undefined}>0,5×</Rond>
            <div className="flex-1 min-w-0 h-10 flex rounded-full bg-white/[0.14] p-[3px]" role="group" aria-label="Angle de vue">
              {VUES.map(([v, l]) => (
                <button key={v} type="button" onClick={() => regarder(v)} aria-pressed={vue === v}
                  className={`flex-1 min-w-0 rounded-full text-[13px] font-semibold transition-colors ${vue === v ? "bg-white/25 text-white" : "text-white/70"}`}>{l}</button>
              ))}
            </div>
            <Rond onClick={reperer} aria-pressed={reperes} className="flex-none px-3" style={reperes ? actif : undefined}
              title="Flèche du geste et position à atteindre">Repères</Rond>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
