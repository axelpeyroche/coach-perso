import { useState } from "react";
import { sportInfo, fmtDateHeure, SOURCES, fmtDistance, fmtAllureSec, fmtVitesse, nombre } from "../carnet";
import FeuilleRpe from "./FeuilleRpe";
import { ZONES_COULEURS } from "./graphiques";

// Répartition du temps dans les cinq zones cardiaques, en miniature (écrans larges seulement)
function MiniZones({ zones }) {
  const total = (zones ?? []).reduce((t, z) => t + (z.min_passees || 0), 0);
  if (!total) return null;
  const detail = zones.map((z, i) => (z.min_passees >= 0.5 ? `Z${i + 1} ${Math.round(z.min_passees)} min` : null)).filter(Boolean).join(" · ");
  return (
    <span role="img" aria-label={`Zones cardiaques : ${detail}`} title={detail}
      className="flex h-2 rounded-full overflow-hidden gap-px">
      {zones.map((z, i) => z.min_passees > 0 && (
        <span key={i} style={{ width: `${(z.min_passees / total) * 100}%`, background: ZONES_COULEURS[i] }} />
      ))}
    </span>
  );
}

// Ligne compacte d'une activité (liste du carnet, dernières activités de l'accueil).
// L'effort estimé par le carnet s'affiche en pastille discrète : la toucher ouvre le
// choix de la note (1 à 10) sans entrer dans l'activité. noteRpe={false} la rend inerte, null la masque.
export default function ActiviteLigne({ a, onClick, noteRpe = true }) {
  const s = sportInfo(a.sport);
  const [note, setNote] = useState(false);
  const aNoter = a.rpe == null || a.rpe_estime;
  const peuSur = a.rpe_auto?.confiance === "faible";
  const ouvrirNote = (ev) => { ev.stopPropagation(); ev.preventDefault(); setNote(true); };
  const metriques = [
    a.duree_str,
    a.distance_km != null && `${fmtDistance(a.distance_km, 2)}`,
    a.dplus_m ? `${nombre(a.dplus_m, 0)} m D+` : null,
    a.allure_sec_km && !a.vitesse_kmh ? fmtAllureSec(a.allure_sec_km) : null,
    a.vitesse_kmh ? fmtVitesse(a.vitesse_kmh) : null,
    a.fc_moyenne_bpm ? `♥ ${a.fc_moyenne_bpm}` : null,
    a.rpe && !a.rpe_estime ? `RPE ${a.rpe}` : null,
  ].filter(Boolean);
  const pastille = a.rpe == null ? "RPE à noter" : `RPE ${a.rpe} · estimé${peuSur ? ", peu sûr" : ""}`;

  return (
    <>
    <button onClick={onClick} className="ligne ligne-activite" style={{ "--inset": "4.25rem" }}>
      <span className="w-10 h-10 shrink-0 rounded-full flex items-center justify-center text-[19px]"
        style={{ backgroundColor: `${s.couleur}26` }}>
        {a.emoji ?? s.emoji}
      </span>
      <span className="flex-1 min-w-0">
        <span className="flex items-center gap-1.5 min-w-0">
          <span className="text-[15px] font-semibold text-label truncate">
            {a.titre || a.sport_label || s.label}
          </span>
          {a.est_competition && <span className="shrink-0 text-[13px]">🏅</span>}
          {a.type_seance && !["footing", "course"].includes(a.type_seance.cle) && (
            <span className="badge shrink-0 bg-remplissage text-label-2">{a.type_seance.label}</span>
          )}
        </span>
        <span className="block text-[13px] text-label-2 line-clamp-2 sm:line-clamp-1 chiffres">
          {metriques.join(" · ") || "—"}
        </span>
        {aNoter && noteRpe !== null && (noteRpe ? (
          <span role="button" tabIndex={0} onClick={ouvrirNote}
            onKeyDown={(ev) => { if (ev.key === "Enter" || ev.key === " ") ouvrirNote(ev); }}
            aria-label={`${pastille} : noter l'effort`}
            className="badge mt-1 bg-remplissage text-label-2 chiffres cursor-pointer active:opacity-60">
            {pastille}
          </span>
        ) : <span className="badge mt-1 bg-remplissage text-label-2 chiffres">{pastille}</span>)}
      </span>
      <span className="ligne-zones w-32 shrink-0 mx-3"><MiniZones zones={a.details?.zones_fc} /></span>
      <span className="text-right shrink-0 self-start pt-0.5 ligne-date">
        <span className="block text-[12px] text-label-2">{fmtDateHeure(a.debut)}</span>
        <span className="block text-[11px] text-label-3">{SOURCES[a.source] ?? a.source}</span>
      </span>
    </button>
    {note && <FeuilleRpe a={a} onClose={() => setNote(false)} />}
    </>
  );
}
