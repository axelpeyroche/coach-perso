import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, keepPreviousData } from "@tanstack/react-query";
import clsx from "clsx";
import Feuille from "./Feuille";
import FicheActivite from "./FicheActivite";
import { FicheAide } from "./Aide";
import { Chevron } from "./ui";
import { rechercher, getActivite } from "../api";
import { GLOSSAIRE } from "../glossaire";
import { TACTILE, sportInfo, fmtDate, fmtDistance, nombre, pluriel } from "../carnet";

// Recherche dans tout le carnet : séances, plan, objectifs, parcours, glossaire et pages.
// S'ouvre au clavier (Ctrl+K), depuis la barre latérale ou la loupe des onglets sur téléphone.

const PAGES = [
  ["Résumé", "/", "accueil aujourd'hui"], ["Plan", "/plan", "seances prevues semaine"], ["Carnet", "/carnet", "activites historique calendrier"],
  ["Itinéraires", "/itineraires", "parcours boucle gpx"], ["Mes parcours", "/itineraires/parcours", "itineraires enregistres"],
  ["Créer un parcours", "/itineraires/creer", "tracer itineraire"], ["Objectifs", "/objectifs", "course"],
  ["Statistiques", "/stats", "volume"], ["Analyses", "/analyses", "forme charge zones sommeil"], ["Records", "/records", "meilleurs temps"],
  ["Trajets", "/trajets", "velotaf marche domicile travail quotidien"],
  ["Bilan de l'année", "/bilan", "annuel"], ["Saison", "/saison", "calendrier preparation"], ["Alertes", "/alertes", "signaux"],
  ["Santé du carnet", "/sante-carnet", "synchro anomalies sauvegardes"], ["Sources", "/sources", "montre intervals connexion"],
  ["Mon IA", "/mon-ia", "claude export"], ["Profil", "/profil", "reglages compte vma preferences"],
];

// Proposées avant toute saisie
const RACCOURCIS = ["/objectifs", "/analyses", "/records", "/bilan", "/saison", "/sante-carnet"];

// Même règle que le serveur : minuscules, sans accents, apostrophes droites
const normaliser = (t) => (t ?? "").toLowerCase().replace(/’/g, "'").replace(/œ/g, "oe").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const contient = (mots, texte) => { const t = normaliser(texte); return mots.every((m) => t.includes(m)); };

const detail = (...x) => x.filter(Boolean).join(" · ");

function Panneau({ onClose, onSeance }) {
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const [differe, setDiffere] = useState("");
  const [actif, setActif] = useState(0);
  const [sujet, setSujet] = useState(null);
  const champ = useRef(null);
  const liste = useRef(null);

  useEffect(() => { if (!sujet) champ.current?.focus({ preventScroll: true }); }, [sujet]);
  useEffect(() => { const t = setTimeout(() => setDiffere(q.trim()), 220); return () => clearTimeout(t); }, [q]);
  const assez = differe.replace(/\s/g, "").length >= 2;
  const { data, isFetching, isError } = useQuery({
    queryKey: ["recherche", differe], queryFn: () => rechercher(differe), enabled: assez, staleTime: 60_000, placeholderData: keepPreviousData,
  });

  const groupes = useMemo(() => {
    const mots = normaliser(q).split(/\s+/).filter(Boolean);
    const aller = (to) => () => { onClose(); navigate(to); };
    const pages = PAGES.filter(([n, to, cles]) => (mots.length ? contient(mots, `${n} ${cles}`) : RACCOURCIS.includes(to)))
      .map(([n, to]) => ({ cle: `p${to}`, icone: "↗", titre: n, action: aller(to) }));
    if (!mots.length) return [["Aller à", pages]];
    const d = assez && data ? data : { seances: [], plan: [], objectifs: [], parcours: [] };
    const notions = Object.entries(GLOSSAIRE)
      .map(([k, g]) => [contient(mots, g.titre) ? 0 : contient(mots, `${g.titre} ${g.quoi}`) ? 1 : 2, k, g])
      .filter(([n]) => n < 2).sort((a, b) => a[0] - b[0]).slice(0, 5);
    return [
      ["Pages", pages.slice(0, 4)],
      ["Séances", d.seances.map((s) => ({
        cle: `s${s.id}`, icone: sportInfo(s.sport).emoji, titre: s.titre || sportInfo(s.sport).label,
        sous: detail(fmtDate(s.jour), s.distance_km ? fmtDistance(s.distance_km) : null, s.duree_sec ? `${nombre(Math.round(s.duree_sec / 60), 0)} min` : null),
        action: () => onSeance(s.id),
      })), d.total_seances > d.seances.length ? `${pluriel(d.total_seances, "séance")} en tout : précise un lieu, un mois ou un sport pour réduire la liste.` : null],
      ["Plan", d.plan.map((s) => ({
        cle: `l${s.id}`, icone: sportInfo(s.sport).emoji, titre: s.titre,
        sous: detail(fmtDate(s.jour), s.duree_min ? `${s.duree_min} min` : null, s.faite ? "réalisée" : null),
        action: aller(`/plan?semaine=${s.jour}&seance=${s.id}`),
      }))],
      ["Objectifs", d.objectifs.map((o) => ({
        cle: `o${o.id}`, icone: o.type === "course" ? "🏁" : "🎯", titre: o.titre, sous: detail(o.jour ? fmtDate(o.jour) : null, o.statut === "actif" ? null : "terminé"),
        action: aller("/objectifs"),
      }))],
      ["Parcours", d.parcours.map((p) => ({
        cle: `r${p.id}`, icone: "🗺️", titre: p.nom, sous: detail(fmtDistance(p.distance_km), p.dplus_m ? `${nombre(p.dplus_m, 0)} m D+` : null),
        action: aller(`/itineraires/parcours?id=${p.id}`),
      }))],
      ["Glossaire", notions.map(([, k, g]) => ({ cle: `g${k}`, icone: "📖", titre: g.titre, sous: g.quoi, action: () => setSujet(k) }))],
    ];
  }, [q, data, assez]);   // eslint-disable-line react-hooks/exhaustive-deps

  const plats = groupes.flatMap(([, l]) => l);
  const courant = Math.min(actif, plats.length - 1);
  useEffect(() => { setActif(0); }, [q]);
  useEffect(() => { liste.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" }); }, [courant]);

  const clavier = (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setActif(Math.min(courant + 1, plats.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActif(Math.max(courant - 1, 0)); }
    else if (e.key === "Enter") { e.preventDefault(); plats[courant]?.action(); }
  };

  if (sujet) {
    return (
      <Feuille titre={GLOSSAIRE[sujet].titre} onClose={onClose}>
        <FicheAide sujet={sujet} />
        <button type="button" className="btn-gris w-full" onClick={() => setSujet(null)}>Retour à la recherche</button>
      </Feuille>
    );
  }

  const cherche = q.trim() !== differe || (assez && isFetching && !data);
  let rang = -1;
  return (
    <Feuille titre="Rechercher" onClose={onClose}>
      <input ref={champ} type="search" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={clavier}
        className="champ w-full" placeholder="Une séance, un mois, un lieu, une notion…" aria-label="Rechercher dans le carnet"
        role="combobox" aria-expanded="true" aria-controls="resultats-recherche" autoComplete="off"
        aria-activedescendant={plats[courant] ? `rech-${plats[courant].cle}` : undefined} />
      <div ref={liste} id="resultats-recherche" role="listbox" aria-label="Résultats" className="space-y-4 min-h-[60vh]">
        {groupes.filter(([, l]) => l.length).map(([nom, lignes, note]) => (
          <div key={nom} role="group" aria-label={nom}>
            <p className="entete-liste">{nom}</p>
            <div className="card overflow-hidden divide-y-[0.5px] divide-separateur">
              {lignes.map((l) => {
                rang += 1;
                const i = rang;
                return (
                  <button key={l.cle} id={`rech-${l.cle}`} type="button" role="option" aria-selected={i === courant} tabIndex={-1}
                    onClick={l.action} onMouseMove={() => { if (i !== courant) setActif(i); }}
                    className={clsx("w-full flex items-center gap-3 px-4 py-2.5 text-left min-h-[44px] active:bg-remplissage", i === courant && !TACTILE && "bg-remplissage")}>
                    <span className="w-6 text-center text-[17px] shrink-0" aria-hidden="true">{l.icone}</span>
                    <span className="flex-1 min-w-0">
                      <span className="block text-[15px] font-medium truncate">{l.titre}</span>
                      {l.sous && <span className="block text-[13px] text-label-2 truncate">{l.sous}</span>}
                    </span>
                    <Chevron />
                  </button>
                );
              })}
            </div>
            {note && <p className="px-1 pt-1.5 text-[12px] text-label-2">{note}</p>}
          </div>
        ))}
        {!plats.length && (
          <p className="text-center text-[15px] text-label-2 py-8" role="status">
            {cherche ? "Recherche…" : isError ? "Recherche impossible pour l'instant." : q.trim().length < 2 ? "Encore une lettre…" : `Rien trouvé pour « ${q.trim()} ».`}
          </p>
        )}
      </div>
    </Feuille>
  );
}

export default function RechercheGlobale() {
  const [ouvert, setOuvert] = useState(false);
  const [fiche, setFiche] = useState(null);

  useEffect(() => {
    const ouvrir = () => setOuvert(true);
    const clavier = (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") { e.preventDefault(); setOuvert(true); }
    };
    window.addEventListener("ouvrir-recherche", ouvrir);
    window.addEventListener("keydown", clavier);
    return () => { window.removeEventListener("ouvrir-recherche", ouvrir); window.removeEventListener("keydown", clavier); };
  }, []);

  const seance = async (id) => {
    try { const a = await getActivite(id); setOuvert(false); setFiche(a); } catch { /* séance supprimée entre-temps */ }
  };

  return (
    <>
      {ouvert && <Panneau onClose={() => setOuvert(false)} onSeance={seance} />}
      {fiche && <FicheActivite key={fiche.id} activite={fiche} onClose={() => setFiche(null)} />}
    </>
  );
}
