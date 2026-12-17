export const RPE_LABELS = [
  "", "Très facile", "Facile", "Modéré", "Confortable",
  "Un peu difficile", "Difficile", "Très difficile", "Très dur",
  "Extrême", "Maximum absolu",
];

export const RPE_COLORS = [
  "", "text-ios-teal", "text-ios-blue", "text-ios-mint", "text-ios-green",
  "text-ios-yellow", "text-ios-yellow", "text-ios-orange", "text-ios-orange",
  "text-ios-red", "text-ios-red",
];

// D'où vient une estimation du carnet (a.rpe_auto.base)
export const RPE_BASES = {
  fc: "d'après ta fréquence cardiaque et tes notes passées",
  deroule: "d'après tes ressentis de la séance guidée",
  deroule_fc: "d'après tes ressentis de la séance guidée et ta fréquence cardiaque",
  mediane: "d'après tes séances du même type",
};

export function getRpeLabel(rpe) {
  return RPE_LABELS[Math.round(rpe)] ?? "";
}

export function getRpeColorClass(rpe) {
  return RPE_COLORS[Math.round(rpe)] ?? "";
}
