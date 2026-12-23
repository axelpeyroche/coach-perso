// Rythme de la séance guidée : tout ce qui dépend du temps, en fonctions pures (aucun son, aucun affichage).
// L'écran et le son lisent la MÊME échéance : le décompte entendu ne peut pas différer du minuteur affiché.

const MIN = 60000;
// Au-delà, une coupure (téléphone verrouillé, page fermée) ne compte plus dans la durée de la séance
export const ABSENCE_MS = 5 * MIN;
// Temps laissé pour changer de côté entre les deux moitiés d'une série chronométrée
export const CHANGEMENT_S = 8;

// Minutes de l'EMOM ; exercice (ou repos, null) de la minute `m`, comptée à partir de 0
export const minutesEmom = (etape, ex) => (etape.type === "emom" ? etape.minutes ?? ex?.series ?? 0 : 0);
export const tourDe = (etape, m) => etape.rotation[m % etape.rotation.length];
// Minutes allées jusqu'au bout : celle en cours ne compte pas
export const minutesFinies = (st, etape, ex, t) => (st.emomDebut
  ? Math.max(0, Math.min(minutesEmom(etape, ex), Math.floor((t - st.emomDebut) / MIN))) : 0);

// Passages de l'exercice `i` dans les `faites` premières minutes
export function passages(etape, i, faites) {
  if (!etape.rotation) return faites;
  let n = 0;
  for (let m = 0; m < faites; m += 1) if (tourDe(etape, m) === i) n += 1;
  return n;
}

// Prochaine échéance de l'étape : { type, fin (instant), mot (dit à la fin du décompte) } ou null.
//   go : un effort commence · repos : il se termine · bip : simple signal
export function echeance(st, etape, ex, t) {
  if (st.pause) return null;
  if (st.decompteFin) return { type: "decompte", fin: st.decompteFin, mot: "go" };
  if (st.minuteurFin) {
    if (etape.type === "repos") return { type: "repos", fin: st.minuteurFin, mot: etape.avantEmom ? "bip" : "go" };
    return { type: "serie", fin: st.minuteurFin, mot: ex?.cotes === 2 && !st.cote ? "bip" : "repos" };
  }
  if (etape.type === "emom" && st.emomDebut) {
    const total = minutesEmom(etape, ex);
    const m = Math.max(0, Math.min(total - 1, Math.floor((t - st.emomDebut) / MIN)));
    const derniere = m + 1 >= total;
    return {
      type: derniere ? "emom" : "minute", fin: st.emomDebut + (m + 1) * MIN,
      mot: derniere || (etape.rotation && tourDe(etape, m + 1) == null) ? "repos" : "go",
    };
  }
  if (etape.type === "amrap" && st.amrapDebut) return { type: "amrap", fin: st.amrapDebut + etape.minutes * MIN, mot: "repos" };
  return null;
}

// Instant où plus aucun minuteur ne tourne (null si rien ne tourne)
function finDesMinuteurs(st, etape, ex) {
  if (st.minuteurFin) return st.minuteurFin;
  if (st.emomDebut) return st.emomDebut + minutesEmom(etape, ex) * MIN;
  if (st.amrapDebut) return st.amrapDebut + (etape.minutes ?? 0) * MIN;
  return null;
}

function compterAbsence(st, etape, ms) {
  if (st.fin || ms <= 0) return st;
  const k = etape.k;
  return {
    ...st, absent: (st.absent ?? 0) + ms,
    ex: k != null && st.ex[k]?.debut && !st.ex[k].fin
      ? { ...st.ex, [k]: { ...st.ex[k], absent: (st.ex[k].absent ?? 0) + ms } } : st.ex,
  };
}

// Coupure subie (page tuée, téléphone verrouillé) : les minuteurs ont continué, le reste du temps ne compte pas
export function retirerAbsence(st, etape, ex, depuis, t) {
  if (st.pause || !depuis) return st;
  const ms = t - Math.max(depuis, finDesMinuteurs(st, etape, ex) ?? 0);
  return ms > ABSENCE_MS ? compterAbsence(st, etape, ms) : st;
}

// « Quitter et reprendre plus tard » : tout s'arrête…
export const suspendre = (st, t) => (st.pause || st.fin ? st : { ...st, pause: t });
// … et repart au même point. Un décompte interrompu se relance à la main.
export function reprendre(st, etape, t) {
  if (!st.pause) return st;
  const ms = Math.max(0, t - st.pause);
  const plus = (x) => (x ? x + ms : x ?? null);
  return {
    ...compterAbsence(st, etape, ms), pause: null, decompteFin: null,
    minuteurFin: plus(st.minuteurFin), emomDebut: plus(st.emomDebut), amrapDebut: plus(st.amrapDebut),
  };
}
export const minuteurEnCours = (st) => !!(st.minuteurFin || st.emomDebut || st.amrapDebut);

// Durée de la séance en ms : du départ à la fin du dernier exercice, absences retirées
export const dureeSeance = (st, t) => Math.max(0, (st.fin ?? st.pause ?? t) - st.debut - (st.absent ?? 0));

// Nom d'exercice tel qu'on le dit : sans parenthèses ni précisions
export const nomParle = (nom) => String(nom ?? "").replace(/\([^)]*\)/g, "").split(/[,:;—]/)[0].replace(/\s+/g, " ").trim();

// Annonces vocales à venir pour l'étape : [{ a (instant), texte }]. Jamais pendant un « 3, 2, 1 ».
export function annonces(st, etape, exercices, suivante) {
  if (st.pause || st.decompteFin) return [];
  const ex = etape.k != null ? exercices[etape.k] : null;
  const l = [];
  if (etape.type === "repos" && st.minuteurFin) {
    if (st.minuteurTotal < 18) return l;
    const e = suivante?.k != null ? exercices[suivante.k] : null;
    const suite = suivante?.type === "serie" && e.series > 1
      ? (suivante.i === e.series ? "Dernière série" : `Série ${suivante.i}`)
      : suivante?.type === "emom" ? `Ensuite, EMOM ${minutesEmom(suivante, e)} minutes` : "";
    l.push({ a: st.minuteurFin - 10000, texte: `Dix secondes. ${suite}`.trim() });
  } else if (etape.type === "serie" && st.minuteurFin) {
    const d = st.minuteurTotal;
    if (d >= 40) l.push({ a: st.minuteurFin - d * 500, texte: "Mi-temps" });
    if (d >= 20) l.push({ a: st.minuteurFin - 10000, texte: "Dix secondes" });
  } else if (etape.type === "emom" && st.emomDebut) {
    const total = minutesEmom(etape, ex);
    if (total >= 6 && total % 2 === 0) l.push({ a: st.emomDebut + (total / 2) * MIN + 2000, texte: `Mi-temps. Encore ${total / 2} minutes` });
    for (let m = 1; m < total; m += 1) {
      const i = etape.rotation ? tourDe(etape, m) : null;
      const quoi = etape.rotation ? `Ensuite, ${i == null ? "repos" : nomParle(exercices[i].nom)}` : "";
      const texte = [m === total - 1 ? "Dernière minute" : "", quoi].filter(Boolean).join(". ");
      if (texte) l.push({ a: st.emomDebut + m * MIN - 10000, texte });
    }
  } else if (etape.type === "amrap" && st.amrapDebut) {
    const fin = st.amrapDebut + etape.minutes * MIN;
    if (etape.minutes >= 4) l.push({ a: fin - etape.minutes * 30000, texte: "Mi-temps" });
    if (etape.minutes >= 3) l.push({ a: fin - MIN, texte: "Dernière minute" });
    l.push({ a: fin - 10000, texte: "Dix secondes" });
  }
  return l.sort((x, y) => x.a - y.a);
}
