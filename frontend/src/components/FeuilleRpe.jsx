import { useMutation, useQueryClient } from "@tanstack/react-query";
import { noterRpe } from "../api";
import { sportInfo, fmtDateHeure, APPUIE } from "../carnet";
import { RPE_LABELS, RPE_BASES } from "../utils/rpe";
import Feuille from "./Feuille";

// Noter l'effort d'une activité en un geste, depuis une liste : on touche la note, c'est enregistré.
// La note estimée par le carnet est entourée ; la toucher la confirme.
export default function FeuilleRpe({ a, onClose }) {
  const qc = useQueryClient();
  const s = sportInfo(a.sport);
  const estime = a.rpe_estime ? Math.round(a.rpe) : null;
  const noter = useMutation({
    mutationFn: (n) => noterRpe(a.id, n),
    onSuccess: () => {
      ["activites", "stats-carnet", "objectifs", "plan", "analyses"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
      onClose();
    },
  });
  const origine = a.rpe_auto ? RPE_BASES[a.rpe_auto.base] : a.rpe_estime ? "par la montre" : null;

  return (
    <Feuille titre="Effort ressenti" onClose={onClose}>
      <div className="px-4 pb-6">
        <p className="text-[15px] font-semibold text-label truncate">{a.titre || a.sport_label || s.label}</p>
        <p className="text-[13px] text-label-2 chiffres">{[fmtDateHeure(a.debut), a.duree_str].filter(Boolean).join(" · ")}</p>
        <div className="mt-4 grid grid-cols-5 gap-2">
          {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
            <button key={n} type="button" disabled={noter.isPending} onClick={() => noter.mutate(n)}
              className={`rounded-[14px] py-2.5 transition active:scale-95 ${
                noter.variables === n ? "bg-brand text-white"
                  : estime === n ? "bg-brand/15 text-brand ring-1 ring-inset ring-brand/40" : "bg-remplissage text-label"
              }`}>
              <span className="block text-[20px] font-semibold chiffres leading-tight">{n}</span>
              <span className="flex items-center justify-center min-h-[24px] px-1 text-[10px] leading-[1.15] opacity-70">{RPE_LABELS[n]}</span>
            </button>
          ))}
        </div>
        <p className="mt-3 text-[12px] text-label-2">
          {estime != null
            ? `Estimé à ${estime} ${origine ?? ""}${a.rpe_auto?.confiance === "faible" ? " (peu sûr)" : ""}. ${APPUIE} la note qui correspond : le carnet s’en sert pour estimer les suivantes.`
            : `${APPUIE} la note qui correspond : le carnet s’en sert pour estimer les suivantes.`}
        </p>
        {noter.isError && <p className="mt-2 text-[13px] text-ios-red">Enregistrement impossible. Réessaie.</p>}
      </div>
    </Feuille>
  );
}
