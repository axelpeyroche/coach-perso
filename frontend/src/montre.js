// Montre choisie dans Profil › Sources : adapte les textes sur l'origine des mesures de santé
// (Apple Watch → Santé → Intervals Companion ; Garmin, Suunto, COROS, Polar → liaison directe dans Intervals.icu).
import { useQuery } from "@tanstack/react-query";
import { getIntervals } from "./api";

const NOMS = { apple: "Apple Watch", garmin: "Garmin", suunto: "Suunto", coros: "COROS", polar: "Polar" };

export function infosMontre(montre) {
  const apple = montre === "apple";
  const nom = NOMS[montre] ?? null;
  return {
    montre: montre ?? null,
    apple,
    // Qui calcule et envoie les mesures du sommeil
    source: apple ? "Intervals Companion" : nom ?? "ta montre",
    // Où activer l'envoi d'une donnée
    reglage: apple ? "dans l'app Intervals Companion"
      : nom ? `dans intervals.icu › Settings › Connections › ${nom} (import des données de bien-être)`
      : "dans le service qui relie ta montre à Intervals.icu",
  };
}

export function useMontre() {
  const { data } = useQuery({ queryKey: ["intervals"], queryFn: getIntervals, staleTime: 5 * 60_000 });
  return infosMontre(data?.montre);
}
