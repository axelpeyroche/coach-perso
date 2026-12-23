"""
Logique métier du carnet d'activités : normalisation des sports, import
dédoublonné, statistiques,
progression des objectifs et export (Markdown / JSON / CSV) pour analyse.
"""

from __future__ import annotations

import blocs_service as bl
import csv
import io
import json
import re
import unicodedata
from collections import defaultdict
from datetime import date, datetime, timedelta
from typing import Iterable, Optional

from sqlalchemy import or_, text
from sqlalchemy.orm import Session

from models import Activite, MesureSante, Objectif, SeancePrevue, TraceGPS, Utilisateur

# ---------------------------------------------------------------------------
# Sports
# ---------------------------------------------------------------------------

SPORTS = {
    "course":    {"label": "Course",      "emoji": "🏃", "endurance": True},
    "trail":     {"label": "Trail",       "emoji": "⛰️", "endurance": True},
    "velo":      {"label": "Vélo",        "emoji": "🚴", "endurance": True},
    "marche":    {"label": "Marche",      "emoji": "🚶", "endurance": True},
    "randonnee": {"label": "Randonnée",   "emoji": "🥾", "endurance": True},
    "natation":  {"label": "Natation",    "emoji": "🏊", "endurance": True},
    "muscu":     {"label": "Renfo / Muscu", "emoji": "💪", "endurance": False},
    "hiit":      {"label": "HIIT / Cross", "emoji": "🔥", "endurance": False},
    "yoga":      {"label": "Yoga / Mobilité", "emoji": "🧘", "endurance": False},
    "autre":     {"label": "Autre",       "emoji": "⚡", "endurance": False},
}

# Sports dont la distance est une distance "à pied" (allure en min/km, records)
SPORTS_PIED = {"course", "trail"}

_STRAVA_MAP = {
    "Run": "course", "VirtualRun": "course", "TrailRun": "trail",
    "Ride": "velo", "VirtualRide": "velo", "GravelRide": "velo", "MountainBikeRide": "velo",
    "EBikeRide": "velo", "EMountainBikeRide": "velo", "Velomobile": "velo", "Handcycle": "velo",
    "Walk": "marche", "Hike": "randonnee", "Snowshoe": "randonnee",
    "Swim": "natation",
    "WeightTraining": "muscu", "Crossfit": "hiit", "HighIntensityIntervalTraining": "hiit",
    "Yoga": "yoga", "Pilates": "yoga",
}

# Mots-clés (sans accents, minuscules) → sport, testés dans l'ordre
_MOTS_CLES = [
    ("trail", "trail"),
    ("randonn", "randonnee"), ("hik", "randonnee"),
    ("marche", "marche"), ("walk", "marche"),
    ("velo", "velo"), ("cycl", "velo"), ("ride", "velo"), ("bike", "velo"), ("vtt", "velo"),
    ("nata", "natation"), ("swim", "natation"), ("nage", "natation"),
    ("hiit", "hiit"), ("interval", "hiit"), ("fraction", "hiit"), ("cross", "hiit"), ("emom", "hiit"), ("amrap", "hiit"),
    ("yoga", "yoga"), ("pilates", "yoga"), ("mobilit", "yoga"), ("etirement", "yoga"), ("stretch", "yoga"),
    ("renfo", "muscu"), ("muscu", "muscu"), ("strength", "muscu"), ("force", "muscu"),
    ("fonctionnel", "muscu"), ("functional", "muscu"), ("traditional", "muscu"), ("weight", "muscu"),
    ("course", "course"), ("run", "course"), ("footing", "course"), ("jogging", "course"),
]


def _sans_accents(s: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFD", s) if unicodedata.category(c) != "Mn").lower()


def normaliser_sport(valeur: Optional[str]) -> str:
    """Convertit un type d'activité (Strava, Apple Santé, texte libre) en sport du carnet."""
    if not valeur:
        return "autre"
    if valeur in SPORTS:
        return valeur
    if valeur in _STRAVA_MAP:
        return _STRAVA_MAP[valeur]
    brut = _sans_accents(valeur)
    for mot, sport in _MOTS_CLES:
        if mot in brut:
            return sport
    return "autre"


def famille_sport(sport: str) -> str:
    if sport in SPORTS_PIED:
        return "pied"
    return "marche" if sport == "randonnee" else sport


# ---------------------------------------------------------------------------
# Formatage
# ---------------------------------------------------------------------------

def fmt_duree(sec: Optional[int]) -> Optional[str]:
    if sec is None:
        return None
    h, rest = divmod(int(sec), 3600)
    m, s = divmod(rest, 60)
    return f"{h}\u00a0h\u00a0{m:02d}" if h else f"{m}\u00a0min\u00a0{s:02d}" if s else f"{m}\u00a0min"


def fmt_allure(sec_par_km: Optional[float]) -> Optional[str]:
    if not sec_par_km:
        return None
    m, s = divmod(int(round(sec_par_km)), 60)
    return f"{m}:{s:02d}/km"


def mouvement_montre(a: Activite) -> Optional[int]:
    """Temps en mouvement (pauses enlevées) envoyé par la montre, s'il est plausible.
    Montre en panne (séance refaite depuis un GPX) : son temps en mouvement est faux, on l'ignore."""
    det = _details_dict(a)
    mouv = det.get("duree_mouvement_sec")
    if isinstance(mouv, (int, float)) and a.duree_sec and 0 < mouv < a.duree_sec and not det.get("montre_hs"):
        return int(mouv)
    return None


def duree_mouvement(a: Activite) -> Optional[int]:
    """Durée qui sert aux allures, vitesses et cadences : temps en mouvement, sinon durée totale."""
    return mouvement_montre(a) or a.duree_sec


def allure_sec_km(a: Activite) -> Optional[float]:
    if a.sport in SPORTS_PIED or a.sport in ("marche", "randonnee"):
        d = duree_mouvement(a)
        if d and a.distance_km and a.distance_km > 0.2:
            return d / a.distance_km
    return None


def vitesse_kmh(a: Activite) -> Optional[float]:
    d = duree_mouvement(a)
    if d and a.distance_km:
        return a.distance_km / (d / 3600)
    return None


def charge(a: Activite) -> float:
    """Charge d'entraînement (méthode session-RPE de Foster) : minutes × RPE.
    RPE manquant → 5 (effort modéré) pour ne pas sous-estimer la charge."""
    if not a.duree_sec:
        return 0.0
    return (a.duree_sec / 60) * (a.rpe if a.rpe else 5)


# Types de séance à pied reconnus par seance_service (ou choisis à la main)
TYPES_SEANCE = {
    "footing": "Footing",
    "recuperation": "Récupération",
    "sortie_longue": "Sortie longue",
    "fartlek": "Fartlek",
    "fractionne_court": "Fractionné court",
    "fractionne_long": "Fractionné long",
    "seuil": "Seuil / tempo",
    "cotes": "Côtes",
    "course": "Course",
    "test": "Test",
}


def type_seance(details: Optional[dict]) -> Optional[dict]:
    """{cle, label, auto} : le type choisi à la main s'il existe, sinon le type reconnu."""
    det = details if isinstance(details, dict) else {}
    manuel = det.get("type_manuel")
    if manuel in TYPES_SEANCE:
        return {"cle": manuel, "label": TYPES_SEANCE[manuel], "auto": False}
    cle = (det.get("seance") or {}).get("type") if isinstance(det.get("seance"), dict) else None
    return {"cle": cle, "label": TYPES_SEANCE[cle], "auto": True} if cle in TYPES_SEANCE else None


# Trajets du quotidien : vélotaf nommé comme tel, ou vélo/marche sans titre de moins d'une heure
MOTS_TRAJET = ("vélotaf", "velotaf", "trajet", "commute")
TRAJET_MAX_SEC = 3600


def est_trajet(a: Activite) -> bool:
    """Déplacement utilitaire, à distinguer d'une séance (carnet « Séances seulement », plan)."""
    if a.sport not in ("velo", "marche") or a.est_competition:
        return False
    titre = (a.titre or "").strip().lower()
    if titre:
        return any(m in titre for m in MOTS_TRAJET)
    return bool(a.duree_sec) and a.duree_sec < TRAJET_MAX_SEC


def serialiser_activite(a: Activite) -> dict:
    try:
        details = json.loads(a.details) if a.details else None
    except ValueError:
        details = None
    if isinstance(details, dict) and isinstance(details.get("execution"), dict):
        # Le détail étape par étape reste dans le bilan de la fiche : les listes n’en ont pas besoin
        details = {**details, "execution": {k: v for k, v in details["execution"].items() if k != "etapes"}}
    if isinstance(details, dict) and "fc_courbe" in details:
        # Courbe de FC des séances de force : elle ne sert qu'à l'estimation du RPE (rpe_service)
        details = {k: v for k, v in details.items() if k != "fc_courbe"}
    # Temps en mouvement de la montre ; sinon la fiche le recalcule depuis le tracé
    mouv = mouvement_montre(a)
    # Allure et vitesse sur le temps en mouvement (pauses enlevées), comme la fiche de l'activité
    allure = allure_sec_km(a)
    v = vitesse_kmh(a)
    return {
        "id": a.id,
        "source": a.source,
        "sport": a.sport,
        "sport_label": SPORTS.get(a.sport, SPORTS["autre"])["label"],
        "emoji": SPORTS.get(a.sport, SPORTS["autre"])["emoji"],
        "titre": a.titre,
        "trajet": est_trajet(a),
        "debut": a.debut.isoformat() if a.debut else None,
        "duree_sec": a.duree_sec,
        "duree_str": fmt_duree(a.duree_sec),
        "distance_km": round(a.distance_km, 2) if a.distance_km is not None else None,
        "dplus_m": a.dplus_m,
        "allure_sec_km": round(allure) if allure else None,
        "allure_str": fmt_allure(allure),
        "vitesse_kmh": round(v, 1) if v and a.sport not in SPORTS_PIED else None,
        "fc_moyenne_bpm": a.fc_moyenne_bpm,
        "fc_max_bpm": a.fc_max_bpm,
        "calories": a.calories,
        # Temps en mouvement (pauses enlevées) reçu de la montre, quand il est connu
        "duree_mouvement_sec": mouv,
        "rpe": a.rpe,
        "ressenti": a.ressenti,
        "notes": a.notes,
        "est_competition": bool(a.est_competition),
        "objectif_id": a.objectif_id,
        "details": details,
        "type_seance": type_seance(details) if a.sport in SPORTS_PIED else None,
        # RPE estimé (montre ou calcul du carnet), pas encore noté par l'athlète
        "rpe_estime": a.rpe is not None and isinstance(details, dict) and details.get("rpe_source") in SOURCES_RPE_ESTIME,
        # Estimation du carnet : {"base": "fc" | "deroule" | "mediane", "confiance": "faible" si peu sûre}
        "rpe_auto": (details.get("rpe_auto") if a.rpe is not None and isinstance(details, dict)
                     and details.get("rpe_source") == RPE_AUTO else None),
    }


# ---------------------------------------------------------------------------
# Import dédoublonné
# ---------------------------------------------------------------------------

CHAMPS_ACTIVITE = (
    "sport", "titre", "debut", "duree_sec", "distance_km", "dplus_m", "fc_moyenne_bpm",
    "fc_max_bpm", "calories", "rpe", "ressenti", "notes", "est_competition", "details",
)


def _sans_heure(d: datetime) -> bool:
    return (d.hour, d.minute, d.second) == (0, 0, 0)


# D'où vient un RPE que l'athlète n'a pas noté lui-même (details["rpe_source"])
RPE_APPLE = "estime_apple"   # effort estimé par l'Apple Watch (ancien import)
RPE_AUTO = "estime_auto"     # estimé par le carnet (rpe_service)
SOURCES_RPE_ESTIME = (RPE_APPLE, RPE_AUTO)


def _rpe_estime(details: Optional[str]) -> bool:
    """Vrai si le RPE est une estimation (montre ou carnet), pas encore une note de l'athlète."""
    try:
        d = json.loads(details) if details else None
    except ValueError:
        return False
    return isinstance(d, dict) and d.get("rpe_source") in SOURCES_RPE_ESTIME


def rpe_note(a: Activite) -> bool:
    """Vrai si le RPE a été noté par l'athlète."""
    return a.rpe is not None and not _rpe_estime(a.details)


def rpe_fiable(a: Activite) -> bool:
    """Faux pour une estimation peu sûre (médiane des séances du même genre) : on ne la compare pas au plan."""
    if a.rpe is None:
        return False
    d = _details_dict(a)
    return not (d.get("rpe_source") == RPE_AUTO and (d.get("rpe_auto") or {}).get("confiance") == "faible")


def confirmer_rpe(a: Activite, rpe: float) -> None:
    """Note de l'athlète : elle remplace toute estimation et ne sera plus jamais recalculée."""
    a.rpe = float(rpe)
    det = _details_dict(a)
    det.pop("rpe_source", None)
    det.pop("rpe_auto", None)
    a.details = json.dumps(det, ensure_ascii=False) if det else None


def _detectee_auto(a: Activite) -> bool:
    try:
        d = json.loads(a.details) if a.details else None
    except ValueError:
        return False
    return isinstance(d, dict) and bool(d.get("detection_auto"))


def _remplacer_detectee(p: Activite, donnees: dict) -> None:
    ancien = json.loads(p.details) if p.details else {}
    nouveau = json.loads(donnees["details"]) if donnees.get("details") else {}
    rpe_confirme = p.rpe is not None and ancien.get("rpe_source") not in SOURCES_RPE_ESTIME
    sport_modifie = p.sport != ancien.get("sport_detecte")  # type corrigé à la main
    for k, v in donnees.items():
        if v is None or k == "details" or (k == "rpe" and rpe_confirme) or (k == "sport" and sport_modifie):
            continue
        if k in ("notes", "titre") and getattr(p, k) and getattr(p, k) != TITRE_A_PRECISER:
            continue  # saisis à la main
        setattr(p, k, v)
    if p.titre == TITRE_A_PRECISER:
        p.titre = None
    det = {k: v for k, v in ancien.items() if k not in ("detection_auto", "sport_detecte", "champs_raccourci", "nb_echantillons")}
    det.update(nouveau)
    if rpe_confirme:
        det.pop("rpe_source", None)
        det.pop("rpe_auto", None)
    p.details = json.dumps(det, ensure_ascii=False) if det else None


def importer_activite(db: Session, user_id: int, source: str, donnees: dict,
                      id_externe: Optional[str] = None, maj_si_existe: bool = True) -> tuple[Activite, str]:
    """
    Crée ou met à jour une activité. Retourne (activité, statut) avec statut
    ∈ {"cree", "maj", "fusion", "inchange"}.

    1. Même source + même id_externe → mise à jour (ré-import idempotent).
    2. Même activité venant d'une autre source (même famille de sport, début à
       ±15 min) → fusion : on complète les champs vides de l'existante au lieu
       de créer un doublon (ex. une sortie remontée à la fois par Strava et
       Apple Santé). Une séance saisie sans heure (début à 00:00, ex. CSV
       d'historique) correspond à toute séance du même jour et de la même
       famille : l'heure précise remplace alors minuit.
    3. Sinon création.
    """
    if isinstance(donnees.get("details"), (dict, list)):
        donnees = {**donnees, "details": json.dumps(donnees["details"], ensure_ascii=False)}
    donnees = {k: v for k, v in donnees.items() if k in CHAMPS_ACTIVITE}

    if id_externe:
        existante = (
            db.query(Activite)
            .filter(Activite.utilisateur_id == user_id, Activite.source == source,
                    Activite.id_externe == str(id_externe))
            .first()
        )
        if existante:
            if not maj_si_existe:
                return existante, "inchange"
            if (existante.rpe is not None and not _rpe_estime(existante.details)
                    and _rpe_estime(donnees.get("details"))):
                # RPE déjà noté/confirmé : l'estimation Apple ne l'écrase pas
                det = json.loads(donnees["details"])
                det.pop("rpe_source", None)
                donnees = {**donnees, "details": json.dumps(det, ensure_ascii=False)}
                donnees.pop("rpe", None)
            # Un ré-import sans RPE ne transforme pas une estimation en note : sa marque suit
            marque = ({k: v for k, v in _details_dict(existante).items() if k in ("rpe_source", "rpe_auto")}
                      if donnees.get("rpe") is None and existante.rpe is not None else {})
            for k, v in donnees.items():
                if v is None:
                    continue
                if (k == "debut" and _sans_heure(v) and not _sans_heure(existante.debut)
                        and v.date() == existante.debut.date()):
                    continue  # ne pas écraser une heure précise par minuit
                setattr(existante, k, v)
            if marque:
                fusionner_details(existante, marque)
            return existante, "maj"

    debut = donnees.get("debut")
    if debut:
        fam = famille_sport(donnees.get("sport", "autre"))
        jour = datetime.combine(debut.date(), datetime.min.time())
        candidates = (
            db.query(Activite)
            .filter(Activite.utilisateur_id == user_id,
                    Activite.debut >= min(jour, debut - timedelta(minutes=15)),
                    Activite.debut <= max(jour + timedelta(days=1), debut + timedelta(minutes=15)))
            .all()
        )
        candidates.sort(key=lambda p: (famille_sport(p.sport) != fam, abs((p.debut - debut).total_seconds())))
        for p in candidates:
            if p.source == source and not _detectee_auto(p):
                continue  # même source : seul l'id_externe identifie la séance
            det_p = _details_dict(p)
            if det_p.get("montre_hs") and (famille_sport(p.sport) == fam or "autre" in (p.sport, donnees.get("sport")))                     and not _sans_heure(debut) and abs((p.debut - debut).total_seconds()) <= 15 * 60:
                return p, "inchange"  # séance refaite depuis un GPX (montre en panne) : l'envoi de la montre n'y ajoute rien
            if source == "intervals" and id_externe and det_p.get("intervals_id") not in (None, str(id_externe)):
                continue  # déjà associée à une autre séance Intervals : deux sorties distinctes
            if det_p.get("fin") and not _sans_heure(debut) and debut > fin_activite(p) + timedelta(minutes=1):
                continue  # commence après la fin connue de la séance : sortie suivante
            if _detectee_auto(p) and not _sans_heure(debut) and abs((p.debut - debut).total_seconds()) <= 15 * 60:
                # Ancienne séance reconstituée par le raccourci iOS : la vraie séance
                # la remplace, en gardant ce qui a été calculé ou saisi entre-temps
                _remplacer_detectee(p, donnees)
                if id_externe and p.source == source:
                    p.id_externe = str(id_externe)  # le prochain envoi la retrouve par son id
                return p, "fusion"
            sans_heure = _sans_heure(debut) or _sans_heure(p.debut)
            # « autre » (ex. « Entraînement » Strava) est compatible avec tout sport, mais
            # seulement à heure précise : sinon il absorberait une séance du jour (ex. Kiné)
            autre = "autre" in (p.sport, donnees.get("sport", "autre"))
            if sans_heure and autre:
                continue
            if famille_sport(p.sport) != fam and not autre:
                continue
            if sans_heure:
                if p.debut.date() != debut.date():
                    continue
            elif abs((p.debut - debut).total_seconds()) > 15 * 60:
                continue
            heure_precise = _sans_heure(p.debut) and not _sans_heure(debut)
            for k, v in donnees.items():
                if k == "titre" and source == "strava" and v:
                    continue  # traité ci-dessous
                if v is not None and (getattr(p, k) in (None, "") or (k == "debut" and heure_precise)):
                    setattr(p, k, v)
            if source == "strava" and donnees.get("titre") and id_externe:
                # Titre Strava prioritaire. Une séance Santé découpée en plusieurs
                # activités Strava (échauffement + séance) cumule leurs titres.
                det = _details_dict(p)
                titres = det.get("titres_strava") or {}
                titres[str(id_externe)] = donnees["titre"]
                det["titres_strava"] = titres
                p.details = json.dumps(det, ensure_ascii=False)
                ordre = sorted(titres, key=lambda i: (len(i), i))  # id Strava croissant = chronologique
                p.titre = " + ".join(titres[i] for i in ordre)
            if p.sport == "autre" and donnees.get("sport") not in (None, "autre"):
                p.sport = donnees["sport"]
            return p, "fusion"

    a = Activite(utilisateur_id=user_id, source=source,
                 id_externe=str(id_externe) if id_externe else None, **donnees)
    db.add(a)
    db.flush()
    return a, "cree"


# ---------------------------------------------------------------------------
# Statistiques
# ---------------------------------------------------------------------------

DISTANCES_RECORDS = [("5 km", 5.0), ("10 km", 10.0), ("Semi", 21.0975), ("Marathon", 42.195)]


def _lundi(d: date) -> date:
    return d - timedelta(days=d.weekday())


def _agreger(acts: Iterable[Activite]) -> dict:
    acts = list(acts)
    return {
        "nb": len(acts),
        "distance_km": round(sum(a.distance_km or 0 for a in acts), 1),
        "duree_h": round(sum(a.duree_sec or 0 for a in acts) / 3600, 1),
        "dplus_m": int(sum(a.dplus_m or 0 for a in acts)),
        "charge": round(sum(charge(a) for a in acts)),
    }


def predire_temps(acts: list[Activite], distance_km: float, dplus_m: int = 0,
                  depuis: Optional[datetime] = None) -> Optional[dict]:
    """
    Prédiction par la formule de Riegel (T2 = T1 × (D2/D1)^1.06) à partir de
    la meilleure performance course/trail récente. Le dénivelé est converti en
    distance-effort (1 km-effort = 1 km + 100 m D+) pour comparer route et trail.
    """
    cible_effort = distance_km + (dplus_m or 0) / 100
    cible_route = (dplus_m or 0) / distance_km < 15
    candidates = [
        a for a in acts
        if a.sport in SPORTS_PIED and a.duree_sec and a.distance_km and a.distance_km >= 3
        and (not depuis or a.debut >= depuis)
    ]
    if cible_route:
        # Objectif route : la conversion D+ → km-effort flatte les sorties trail,
        # on s'appuie sur les sorties roulantes dès qu'il y en a.
        roulantes = [a for a in candidates if (a.dplus_m or 0) / a.distance_km < 15]
        candidates = roulantes or candidates
    meilleur = None
    for a in candidates:
        effort = a.distance_km + (a.dplus_m or 0) / 100
        t = a.duree_sec * (cible_effort / effort) ** 1.06
        if meilleur is None or t < meilleur["temps_sec"]:
            meilleur = {"temps_sec": int(t), "base_activite_id": a.id,
                        "base": f"{a.debut:%d/%m/%Y} — {a.distance_km:.1f} km en {fmt_duree(a.duree_sec)}"}
    if meilleur:
        meilleur["temps_str"] = fmt_duree(meilleur["temps_sec"])
    return meilleur


def calculer_stats(acts: list[Activite], aujourd_hui: Optional[date] = None, sport: Optional[str] = None) -> dict:
    aujourd_hui = aujourd_hui or date.today()
    if sport:
        acts = [a for a in acts if a.sport == sport]
    acts = sorted(acts, key=lambda a: a.debut)

    def depuis(jours: int):
        lim = datetime.combine(aujourd_hui - timedelta(days=jours - 1), datetime.min.time())
        return [a for a in acts if a.debut >= lim]

    debut_annee = datetime(aujourd_hui.year, 1, 1)
    debut_mois = datetime(aujourd_hui.year, aujourd_hui.month, 1)
    debut_sem = datetime.combine(_lundi(aujourd_hui), datetime.min.time())

    totaux = {
        "semaine": _agreger(a for a in acts if a.debut >= debut_sem),
        "mois": _agreger(a for a in acts if a.debut >= debut_mois),
        "annee": _agreger(a for a in acts if a.debut >= debut_annee),
        "total": _agreger(acts),
        "7j": _agreger(depuis(7)),
        "28j": _agreger(depuis(28)),
    }

    # Répartition par sport (12 derniers mois)
    par_sport = defaultdict(list)
    for a in depuis(365):
        par_sport[a.sport].append(a)
    repartition = sorted(
        ({"sport": s, "label": SPORTS.get(s, SPORTS["autre"])["label"], **_agreger(l)} for s, l in par_sport.items()),
        key=lambda x: -x["duree_h"],
    )

    # Séries hebdomadaires (26 semaines) et mensuelles (12 mois)
    lundi_courant = _lundi(aujourd_hui)
    semaines = []
    for i in range(25, -1, -1):
        lun = lundi_courant - timedelta(weeks=i)
        d0 = datetime.combine(lun, datetime.min.time())
        d1 = d0 + timedelta(days=7)
        sel = [a for a in acts if d0 <= a.debut < d1]
        ligne = {"semaine": lun.isoformat(), "label": f"{lun:%d/%m}", **_agreger(sel)}
        for s in SPORTS:
            ligne[f"h_{s}"] = round(sum(a.duree_sec or 0 for a in sel if a.sport == s) / 3600, 2)
        ligne["km_pied"] = round(sum(a.distance_km or 0 for a in sel if a.sport in SPORTS_PIED), 1)
        semaines.append(ligne)

    mois = []
    y, m = aujourd_hui.year, aujourd_hui.month
    for i in range(11, -1, -1):
        mm, yy = m - i, y
        while mm <= 0:
            mm += 12
            yy -= 1
        d0 = datetime(yy, mm, 1)
        d1 = datetime(yy + (mm == 12), mm % 12 + 1, 1)
        sel = [a for a in acts if d0 <= a.debut < d1]
        mois.append({"mois": f"{yy}-{mm:02d}", "label": f"{mm:02d}/{str(yy)[2:]}", **_agreger(sel),
                     "km_pied": round(sum(a.distance_km or 0 for a in sel if a.sport in SPORTS_PIED), 1)})

    # Charge aiguë / chronique (ACWR) — 7 j vs moyenne hebdo sur 28 j
    aigue = sum(charge(a) for a in depuis(7))
    chronique = sum(charge(a) for a in depuis(28)) / 4
    acwr = round(aigue / chronique, 2) if chronique else None
    if acwr is None:
        zone = None
    elif acwr < 0.8:
        zone = "sous-charge"
    elif acwr <= 1.3:
        zone = "optimale"
    elif acwr <= 1.5:
        zone = "vigilance"
    else:
        zone = "risque"

    # Mêmes repères il y a 7, 14, 21… jours : les courbes miniatures des tuiles
    tendances = {"acwr": [], "h_28j": [], "jours_28j": []}
    for i in range(7, -1, -1):
        fin = datetime.combine(aujourd_hui - timedelta(days=7 * i - 1), datetime.min.time())
        sel = [a for a in acts if fin - timedelta(days=28) <= a.debut < fin]
        chro = sum(charge(a) for a in sel) / 4
        tendances["acwr"].append(round(sum(charge(a) for a in sel if a.debut >= fin - timedelta(days=7)) / chro, 2) if chro else None)
        tendances["h_28j"].append(round(sum(a.duree_sec or 0 for a in sel) / 3600, 1))
        tendances["jours_28j"].append(len({a.debut.date() for a in sel}))

    # Allure et efficacité sur les sorties à pied
    allures = []
    for a in acts:
        if a.sport in SPORTS_PIED:
            al = allure_sec_km(a)
            if al:
                pt = {"date": a.debut.date().isoformat(), "allure_sec_km": round(al),
                      "distance_km": round(a.distance_km, 1), "fc": a.fc_moyenne_bpm, "sport": a.sport}
                if a.fc_moyenne_bpm:
                    # Indice d'efficacité : mètres parcourus par battement cardiaque
                    pt["efficacite"] = round((1000 / al) * 60 / a.fc_moyenne_bpm, 3)
                allures.append(pt)

    # Records
    pied = [a for a in acts if a.sport in SPORTS_PIED and a.distance_km and a.duree_sec]
    records_dist = []
    for label, d in DISTANCES_RECORDS:
        cands = [a for a in pied if d * 0.98 <= a.distance_km <= d * 1.15 and (a.dplus_m or 0) < 15 * d]
        if cands:
            best = min(cands, key=lambda a: duree_mouvement(a) / a.distance_km)
            t = int(duree_mouvement(best) / best.distance_km * d)
            records_dist.append({"label": label, "temps_sec": t, "temps_str": fmt_duree(t),
                                 "allure_str": fmt_allure(duree_mouvement(best) / best.distance_km),
                                 "date": best.debut.date().isoformat(), "activite_id": best.id})

    def record(sel, cle, label, fmt):
        sel = [a for a in sel if getattr(a, cle)]
        if not sel:
            return None
        b = max(sel, key=lambda a: getattr(a, cle))
        return {"label": label, "valeur": fmt(getattr(b, cle)), "date": b.debut.date().isoformat(), "activite_id": b.id}

    records_autres = [r for r in [
        record(pied, "distance_km", "Plus longue sortie à pied", lambda v: f"{v:.1f} km"),
        record(acts, "dplus_m", "Plus gros D+", lambda v: f"{v} m"),
        record([a for a in acts if a.sport == "velo"], "distance_km", "Plus longue sortie vélo", lambda v: f"{v:.1f} km"),
        record(acts, "duree_sec", "Plus longue activité", fmt_duree),
    ] if r]

    # Régularité : semaines consécutives avec au moins une activité
    semaines_actives = {_lundi(a.debut.date()) for a in acts}
    serie, lun = 0, lundi_courant
    if lun not in semaines_actives:
        lun -= timedelta(weeks=1)  # la semaine en cours n'est pas finie
    while lun in semaines_actives:
        serie += 1
        lun -= timedelta(weeks=1)

    # Calendrier d'activité (365 j) : minutes par jour
    jours = defaultdict(int)
    for a in depuis(365):
        jours[a.debut.date().isoformat()] += int((a.duree_sec or 0) / 60) or 1

    return {
        "totaux": totaux,
        "repartition": repartition,
        "semaines": semaines,
        "mois": mois,
        "charge": {"aigue_7j": round(aigue), "chronique_hebdo": round(chronique), "acwr": acwr, "zone": zone},
        "tendances": tendances,
        "allures": allures[-120:],
        "records": {"distances": records_dist, "autres": records_autres},
        "regularite": {
            "serie_semaines": serie,
            "jours_actifs_28j": len({a.debut.date() for a in depuis(28)}),
            "calendrier": dict(jours),
        },
        "premiere_activite": acts[0].debut.date().isoformat() if acts else None,
    }


# ---------------------------------------------------------------------------
# Objectifs
# ---------------------------------------------------------------------------

METRIQUES = {
    "distance_km": "km",
    "duree_h": "h",
    "dplus_m": "m D+",
    "nb_seances": "séances",
    "valeur_libre": None,
}


def seance_de_course(o: Objectif, acts: list[Activite]) -> Optional[tuple[Activite, str]]:
    """La séance qui correspond à la course, et comment elle a été trouvée (liee | jour)."""
    liees = [a for a in acts if a.objectif_id == o.id and a.duree_sec]
    if liees:
        # Plusieurs séances rattachées (préparation) : la plus longue est la course
        return max(liees, key=lambda x: (x.distance_km or 0, x.duree_sec)), "liee"
    if o.date_cible and o.distance_km:
        jour = [a for a in acts if a.debut.date() == o.date_cible and a.sport in SPORTS_PIED
                and a.duree_sec and a.distance_km and abs(a.distance_km - o.distance_km) <= 0.2 * o.distance_km]
        if jour:
            return min(jour, key=lambda x: abs(x.distance_km - o.distance_km)), "jour"
    return None


def course_realisee(o: Objectif, acts: list[Activite]) -> Optional[dict]:
    """
    Temps final d'une course officielle déjà courue, par ordre de priorité :
    1. temps réalisé saisi à la main sur l'objectif ;
    2. séance rattachée explicitement à l'objectif (activites.objectif_id) ;
    3. séance à pied du jour de la course dont la distance est proche (±20 %).
    La durée retenue est celle de l'activité (duree_sec), sur le temps total.
    """
    if o.resultat_temps_sec:
        return {"temps_sec": int(o.resultat_temps_sec), "temps_str": fmt_duree(o.resultat_temps_sec),
                "origine": "saisi", "activite_id": None, "titre": None, "date": None, "distance_km": None}
    trouvee = seance_de_course(o, acts)
    if not trouvee:
        return None
    a, origine = trouvee
    return {"temps_sec": int(a.duree_sec), "temps_str": fmt_duree(a.duree_sec), "origine": origine,
            "activite_id": a.id, "titre": a.titre, "date": a.debut.date().isoformat(), "distance_km": a.distance_km}


def _cumul(metrique: Optional[str], acts: list[Activite]) -> float:
    """Total d'une mesure d'objectif perso sur des séances."""
    if metrique == "distance_km":
        return sum(a.distance_km or 0 for a in acts)
    if metrique == "duree_h":
        return sum(a.duree_sec or 0 for a in acts) / 3600
    if metrique == "dplus_m":
        return sum(a.dplus_m or 0 for a in acts)
    return len(acts)


def progression_objectif(o: Objectif, acts: list[Activite], aujourd_hui: Optional[date] = None) -> dict:
    aujourd_hui = aujourd_hui or date.today()
    res = {
        "id": o.id, "type": o.type, "titre": o.titre, "sport": o.sport, "itineraire_id": o.itineraire_id,
        "date_cible": o.date_cible.isoformat() if o.date_cible else None,
        "date_debut": o.date_debut.isoformat() if o.date_debut else None,
        "jours_restants": (o.date_cible - aujourd_hui).days if o.date_cible else None,
        "distance_km": o.distance_km, "dplus_m": o.dplus_m,
        "temps_cible_sec": o.temps_cible_sec, "temps_cible_str": fmt_duree(o.temps_cible_sec),
        "url": o.url, "metrique": o.metrique, "valeur_cible": o.valeur_cible,
        "valeur_actuelle_saisie": o.valeur_actuelle,
        "unite": o.unite or METRIQUES.get(o.metrique or ""),
        "statut": o.statut, "notes": o.notes,
        "resultat_temps_sec": o.resultat_temps_sec, "resultat_temps_str": fmt_duree(o.resultat_temps_sec),
    }

    if o.type == "course":
        if o.distance_km and o.temps_cible_sec:
            res["allure_cible_str"] = fmt_allure(o.temps_cible_sec / o.distance_km)

        # Course réalisée : temps final = résultat saisi, sinon durée de la séance liée
        realise = course_realisee(o, acts)
        res["realise"] = realise
        if realise and o.temps_cible_sec:
            # Écart sur le TEMPS FINAL (réalisé − visé), pas sur une prédiction
            res["ecart_sec"] = realise["temps_sec"] - o.temps_cible_sec
            if o.distance_km:
                res["ecart_allure_sec_km"] = round(res["ecart_sec"] / o.distance_km, 1)

        if o.distance_km and not realise:
            pred = predire_temps(acts, o.distance_km, o.dplus_m or 0,
                                 depuis=datetime.combine(aujourd_hui - timedelta(days=120), datetime.min.time()))
            res["prediction"] = pred
            if pred and o.temps_cible_sec:
                res["ecart_prediction_sec"] = pred["temps_sec"] - o.temps_cible_sec
        # Volume à pied des 4 dernières semaines (repère de préparation)
        lim = datetime.combine(aujourd_hui - timedelta(days=27), datetime.min.time())
        km4 = sum(a.distance_km or 0 for a in acts if a.sport in SPORTS_PIED and a.debut >= lim)
        res["km_hebdo_4sem"] = round(km4 / 4, 1)
        longues = [a.distance_km for a in acts if a.sport in SPORTS_PIED and a.debut >= lim and a.distance_km]
        res["plus_longue_4sem_km"] = round(max(longues), 1) if longues else None
        return res

    # Objectif perso : cumul de la métrique sur la période
    d0 = o.date_debut or (o.cree_le.date() if o.cree_le else aujourd_hui)
    d1 = o.date_cible or aujourd_hui
    sel = [a for a in acts if d0 <= a.debut.date() <= d1 and (not o.sport or a.sport == o.sport)]
    val = _cumul(o.metrique, sel) if o.metrique in ("distance_km", "duree_h", "dplus_m", "nb_seances") \
        else (o.valeur_actuelle or 0)
    res["valeur_actuelle"] = round(val, 1)
    if o.valeur_cible:
        res["pourcentage"] = round(100 * val / o.valeur_cible, 1)
        if o.metrique != "valeur_libre" and o.date_cible:
            total = max(1, (d1 - d0).days + 1)
            if d0 <= aujourd_hui:
                ecoules = max(1, (min(aujourd_hui, d1) - d0).days + 1)
                res["projection"] = round(val / ecoules * total, 1)
                res["attendu_a_date"] = round(o.valeur_cible * ecoules / total, 1)
            else:
                res["debute_dans_jours"] = (d0 - aujourd_hui).days
            # Rythme : ce qu'il reste, ramené à la semaine, face aux 4 dernières semaines (même mesure)
            reste = o.valeur_cible - val
            jours = (d1 - max(aujourd_hui, d0)).days + 1
            if reste > 0 and jours > 0:
                lim = aujourd_hui - timedelta(days=27)
                recent = _cumul(o.metrique, [a for a in acts if lim <= a.debut.date() <= aujourd_hui
                                             and (not o.sport or a.sport == o.sport)])
                res["reste"] = round(reste, 1)
                if jours >= 7:
                    res["necessaire_semaine"] = round(reste / jours * 7, 1)
                    res["rythme_4sem"] = round(recent / 4, 1)
    return res


# ---------------------------------------------------------------------------
# Export (Markdown pour Claude, JSON, CSV)
# ---------------------------------------------------------------------------

def _profil(db: Session, user: Utilisateur) -> dict:
    # Dernière VMA mesurée par l'ancien programme (table conservée en base, non mappée)
    vma = None
    try:
        with db.begin_nested():
            vma = db.execute(text(
                "SELECT vma_kmh FROM biometries_utilisateurs WHERE utilisateur_id = :u "
                "ORDER BY enregistre_le DESC LIMIT 1"), {"u": user.id}).scalar()
    except Exception:
        vma = None
    age = None
    if user.date_naissance:
        t = date.today()
        dn = user.date_naissance
        age = t.year - dn.year - ((t.month, t.day) < (dn.month, dn.day))
    return {
        "prenom": user.prenom, "sexe": user.sexe, "age": age, "poids_kg": user.poids_kg,
        "fc_max": user.fc_max, "fc_repos": user.fc_repos,
        "vma_kmh": round(vma, 1) if vma else None,
    }


def _executions(db: Session, user: Utilisateur, jours: int = 28) -> list[dict]:
    """Respect du plan des séances d’intensité reliées des dernières semaines (calculé si besoin)."""
    import execution_service as ex
    prevues = (db.query(SeancePrevue)
               .filter(SeancePrevue.utilisateur_id == user.id, SeancePrevue.activite_id.isnot(None),
                       SeancePrevue.jour >= date.today() - timedelta(days=jours))
               .order_by(SeancePrevue.jour, SeancePrevue.id).all())
    ids = [p.activite_id for p in prevues]
    acts = {a.id: a for a in db.query(Activite).filter(Activite.id.in_(ids)).all()} if ids else {}
    out = []
    for p in prevues:
        a = acts.get(p.activite_id)
        if not a:
            continue
        try:
            r = ex.pour_activite(db, user, a, p)
        except Exception:  # une analyse qui échoue ne bloque jamais l’export
            r = None
        if r:
            out.append({"jour": p.jour.isoformat(), "activite_id": a.id, **r})
    if out:
        try:
            db.commit()
        except Exception:
            db.rollback()
    return out


def construire_export(db: Session, user: Utilisateur) -> dict:
    import analyses_service  # import local : le module d'analyses s'appuie sur celui-ci
    # En premier : servies par le cache du jour, sinon calculées puis enregistrées (ce qui périme les objets déjà lus)
    analyses = analyses_service.resume(analyses_service.analyses_du_jour(db, user))
    acts = (
        db.query(Activite).filter(Activite.utilisateur_id == user.id)
        .order_by(Activite.debut.desc()).all()
    )
    objectifs = (
        db.query(Objectif).filter(Objectif.utilisateur_id == user.id)
        .order_by(Objectif.date_cible.is_(None), Objectif.date_cible).all()
    )
    stats = calculer_stats(acts)
    import corps_service
    plan = lister_plan(db, user.id, date.today() - timedelta(days=28), date.today() + timedelta(days=42))
    executions = _executions(db, user)
    return {
        "corps": corps_service.export(db, user.id),
        "genere_le": datetime.utcnow().isoformat(timespec="seconds") + "Z",
        "profil": _profil(db, user),
        "objectifs": [progression_objectif(o, acts) for o in objectifs],
        "stats": {k: v for k, v in stats.items() if k not in ("allures",)},
        "forme": series_mesures(db, user.id),
        "plan": plan,
        "respect_plan": executions,
        "analyses": analyses,
        "activites": [serialiser_activite(a) for a in acts],
    }


def _cell(v) -> str:
    if v is None or v == "":
        return ""
    return re.sub(r"[\r\n|]+", " ", str(v)).strip()


def _markdown_analyses(r: Optional[dict]) -> list[str]:
    if not r:
        return []
    l = []
    ze = r.get("zones_entrainement")
    if ze:
        l += ["## Zones d'entraînement (recalculées automatiquement)", "",
              f"Méthode : {ze['methode']} · FC au seuil {ze['fc_seuil'] or '—'} bpm · FC max {ze['fc_max'] or '—'} · "
              f"FC repos {ze['fc_repos'] or '—'}"
              + (f" · allure critique {ze['allure_critique']} /km" if ze.get("allure_critique") else "")
              + (f" · VMA {ze['vma_kmh']} km/h" if ze.get("vma_kmh") else ""), ""]
        l += [f"- {z['zone']} : {z['fc']}" + (f" · {z['allure']}" if z.get("allure") else "") for z in ze["zones"]]
        for c in (r.get("zones_changements") or [])[-3:]:
            l.append(f"- Évolution : FC au seuil {c['avant']} → {c['apres']} bpm (semaine du {c['semaine']})")
        l.append("")
    l += ["## Analyses (forme, récupération, intensité, plan)", ""]
    f = r.get("forme")
    if f:
        l.append(f"- Forme de fond CTL (42 j) : {f['ctl']} · fatigue ATL (7 j) : {f['atl']} · fraîcheur TSB : {f['tsb']}"
                 f" → {f['etat']}" + (f" · CTL {f['rampe_pct']:+d} % sur 7 j" if f.get("rampe_pct") is not None else ""))
    rec = r.get("recuperation")
    if rec:
        l.append(f"- Récupération du {rec['jour']} : {rec['statut']} (score {rec['score']}) — VFC {rec['vfc']} ms "
                 f"(réf. 60 j {rec['vfc_ref']}), FC repos {rec['fc_repos']} (réf. {rec['fc_ref']})")
    som = r.get("sommeil") or {}
    if som.get("moy_7j"):
        l.append(f"- Sommeil : {som['moy_7j']} h/nuit sur 7 j ({som['moy_28j']} h sur 28 j), "
                 f"{som['nuits_courtes_7j']} nuit{'s' if som['nuits_courtes_7j'] > 1 else ''} < 7 h cette semaine")
    for k, lab in (("zones_4s", "4 dernières semaines"), ("zones_12s", "12 dernières semaines")):
        z = r.get(k) or {}
        if z.get("couvert_min"):
            l.append(f"- Intensité ({lab}, {z['couvert_min']} min avec FC) : {z['bas_pct']} % zones 1-2, "
                     f"{z['modere_pct']} % zone 3, {z['haut_pct']} % zones 4-5")
    for k, lab in (("plan_4s", "4 dernières semaines"), ("plan_12s", "12 dernières semaines")):
        p = r.get(k) or {}
        if p.get("prevues"):
            ligne = (f"- Respect du plan ({lab}) : {p['realisees']}/{p['prevues']} séances réalisées"
                     f" ({p['taux']} %), sautées : {p['sautees']}, non faites : {p['manquees']}")
            if p.get("ecart_duree_pct") is not None:
                ligne += f", durée réelle {p['ecart_duree_pct']:+d} % vs prévu"
            if p.get("nb_rpe"):
                ligne += f", RPE réel {p['rpe_reel_moy']} pour {p['rpe_cible_moy']} visé"
            l.append(ligne)
    eff = r.get("meilleurs_efforts") or {}
    if eff:
        l.append("- Meilleurs efforts (tracés GPS) : " + ", ".join(f"{k} {v['temps']} ({v['date']})" for k, v in eff.items()))
    vma = r.get("vma")
    if vma:
        t = vma.get("dernier_test")
        l.append(f"- VMA estimée (meilleurs efforts + FC, calées sur les tests demi-Cooper) : {vma['estimee']} km/h"
                 + (f" · dernier test {t['vma']} km/h le {t['date']}" if t else ""))
    der = r.get("derives_recentes") or []
    if der:
        l.append("- Dérive cardiaque des dernières sorties longues : "
                 + ", ".join(f"{d['date']} {d['derive_pct']:+.1f} %" for d in der) + " (> 5 % = endurance à consolider)")
    l.append("")
    import corps_analyses
    l += corps_analyses.markdown(r.get("corps"))
    import capacites_service
    l += capacites_service.markdown(r.get("capacites"))
    return l


def export_markdown(data: dict) -> str:
    p = data["profil"]
    l = ["# Carnet d'entraînement — export pour analyse", "",
         f"_Généré le {data['genere_le']}. Données complètes : profil, objectifs, statistiques agrégées et liste exhaustive des activités._", ""]

    l += ["## Profil", ""]
    if not any(p.get(k) is not None for k in ("age", "sexe", "poids_kg", "fc_max", "fc_repos", "vma_kmh")):
        l.append("_Non renseigné._")
    for k, lab in [("age", "Âge"), ("sexe", "Sexe"), ("poids_kg", "Poids (kg)"), ("fc_max", "FC max (bpm)"),
                   ("fc_repos", "FC repos (bpm)"), ("vma_kmh", "VMA (km/h)")]:
        if p.get(k) is not None:
            l.append(f"- {lab} : {p[k]}")
    l.append("")

    l += ["## Objectifs", ""]
    if not data["objectifs"]:
        l.append("_Aucun objectif enregistré._")
    for o in data["objectifs"]:
        if o["type"] == "course":
            ligne = f"- **{o['titre']}** (course, {o['statut']}) — {o.get('date_cible') or 'date ?'}"
            if o.get("distance_km"):
                ligne += f", {o['distance_km']} km"
            if o.get("dplus_m"):
                ligne += f", {o['dplus_m']} m D+"
            if o.get("temps_cible_str"):
                ligne += f", objectif {o['temps_cible_str']} ({o.get('allure_cible_str') or ''})"
            if o.get("prediction"):
                ligne += f" · prédiction actuelle {o['prediction']['temps_str']} (base : {o['prediction']['base']})"
            if o.get("realise"):
                ligne += f" · réalisé {o['realise']['temps_str']}"
                if o.get("ecart_sec") is not None:
                    e = o["ecart_sec"]
                    ligne += f" (écart {'+' if e > 0 else '−'}{abs(e) // 60} min {abs(e) % 60:02d})"
        else:
            ligne = (f"- **{o['titre']}** (perso, {o['statut']}) — {o.get('valeur_actuelle')} / {o.get('valeur_cible')} "
                     f"{o.get('unite') or ''} ({o.get('pourcentage', '?')} %), période {o.get('date_debut') or '?'} → {o.get('date_cible') or '?'}")
            if o.get("projection") is not None:
                ligne += f", projection fin de période {o['projection']}"
        l.append(ligne)
        if o.get("notes"):
            l.append(f"  - Notes : {_cell(o['notes'])}")
    l.append("")

    if data.get("corps"):
        import corps_service
        l += corps_service.markdown(data["corps"])

    s = data["stats"]
    l += ["## Synthèse", "", "| Période | Séances | Distance (km) | Durée (h) | D+ (m) | Charge (min×RPE) |",
          "|---|---|---|---|---|---|"]
    for k, lab in [("semaine", "Semaine en cours"), ("28j", "28 derniers jours"), ("mois", "Mois en cours"),
                   ("annee", "Année en cours"), ("total", "Depuis le début")]:
        t = s["totaux"][k]
        l.append(f"| {lab} | {t['nb']} | {t['distance_km']} | {t['duree_h']} | {t['dplus_m']} | {t['charge']} |")
    c = s["charge"]
    l += ["", f"- Ratio charge aiguë/chronique (ACWR) : {c['acwr']} ({c['zone']})",
          f"- Semaines consécutives actives : {s['regularite']['serie_semaines']}",
          f"- Jours actifs sur 28 j : {s['regularite']['jours_actifs_28j']}", ""]

    l += _markdown_analyses(data.get("analyses"))

    if s["records"]["distances"] or s["records"]["autres"]:
        l += ["### Records", ""]
        for r in s["records"]["distances"]:
            l.append(f"- {r['label']} : {r['temps_str']} ({r['allure_str']}) le {r['date']}")
        for r in s["records"]["autres"]:
            l.append(f"- {r['label']} : {r['valeur']} le {r['date']}")
        l.append("")

    l += ["### Répartition par sport (12 mois)", "", "| Sport | Séances | Distance (km) | Durée (h) | D+ (m) |", "|---|---|---|---|---|"]
    for r in s["repartition"]:
        l.append(f"| {r['label']} | {r['nb']} | {r['distance_km']} | {r['duree_h']} | {r['dplus_m']} |")
    l.append("")

    l += ["### Volume hebdomadaire (26 semaines)", "", "| Semaine du | Séances | km à pied | Durée (h) | D+ (m) | Charge |", "|---|---|---|---|---|---|"]
    for w in s["semaines"]:
        l.append(f"| {w['semaine']} | {w['nb']} | {w['km_pied']} | {w['duree_h']} | {w['dplus_m']} | {w['charge']} |")
    l.append("")

    forme = data.get("forme") or {}
    if any(forme.get(k, {}).get("points") for k in MESURES):
        l += ["## Forme (Apple Santé)", "",
              "| Mesure | Dernière valeur | Moyenne 7 j | Moyenne 28 j | Moyenne 90 j |", "|---|---|---|---|---|"]
        for k, m in MESURES.items():
            f = forme.get(k) or {}
            if f.get("points"):
                d = f["derniere"]
                l.append(f"| {m['label']} ({m['unite']}) | {d['valeur']} ({d['jour']}) | {f['moy_7j']} | {f['moy_28j']} | {f['moy_90j']} |")
        l += ["", "### Mesures hebdomadaires (moyennes)", "",
              "| Semaine du | " + " | ".join(m["label"] for m in MESURES.values()) + " |",
              "|---" * (len(MESURES) + 1) + "|"]
        semaines = sorted({w for k in MESURES for w in (forme.get(k) or {}).get("hebdo", {})}, reverse=True)
        for w in semaines[:26]:
            l.append(f"| {w} | " + " | ".join(_cell((forme.get(k) or {}).get("hebdo", {}).get(w)) for k in MESURES) + " |")
        l.append("")

    plan = data.get("plan") or []
    if plan:
        libelle = {"realisee": "réalisée", "sautee": "sautée", "a_venir": "à venir",
                   "aujourdhui": "aujourd'hui", "manquee": "non faite"}
        l += ["## Plan (4 semaines passées → 6 semaines à venir)", "",
              "| Date | Sport | Séance | Prévu | RPE cible | Statut | Réalisé | Commentaire | id_externe |",
              "|---|---|---|---|---|---|---|---|---|"]
        for p in plan:
            prevu = " · ".join(x for x in [
                f"{p['duree_min']} min" if p["duree_min"] else "",
                f"{p['distance_km']:g} km" if p["distance_km"] else "",
                f"{p['dplus_m']} m D+" if p["dplus_m"] else "",
            ] if x)
            a = p["activite"]
            fait = ""
            if a:
                fait = " · ".join(str(x) for x in [a["duree_str"], f"{a['distance_km']} km" if a["distance_km"] else "",
                                                   a["allure_str"], f"FC {a['fc_moyenne_bpm']}" if a["fc_moyenne_bpm"] else "",
                                                   f"RPE {a['rpe']:g}" if a["rpe"] is not None else ""] if x)
            seance = p["titre"] + (f" — {p['description'][:240]}" if p["description"] else "")
            l.append("| " + " | ".join(_cell(x) for x in [
                p["jour"], p["sport_label"], seance, prevu,
                f"{p['rpe_cible']:g}" if p["rpe_cible"] is not None else None, libelle.get(p["statut"], p["statut"]),
                fait, " — ".join(x for x in [p["commentaire"], texte_deroule(p.get("deroule"))] if x), p["id_externe"],
            ]) + " |")
        l.append("")

    if data.get("respect_plan"):
        import execution_service as ex
        l += ["## Respect du plan — séances d’intensité (4 dernières semaines)", "",
              "Chaque étape prévue (échauffement, efforts, récupérations, retour au calme) est retrouvée dans "
              "l’enregistrement puis comparée au plan.", ""]
        for r in data["respect_plan"]:
            l += ex.texte_markdown(r) + [""]

    l += [f"## Activités ({len(data['activites'])})", "",
          "_RPE suivi de « (est.) » : effort estimé par l'Apple Watch, non noté par l'athlète._", "",
          "| Date | Sport | Titre | Durée | Distance (km) | D+ (m) | Allure / vitesse | FC moy | FC max | RPE | Compét. | Notes |",
          "|---|---|---|---|---|---|---|---|---|---|---|---|"]
    for a in data["activites"]:
        vit = a["allure_str"] or (f"{a['vitesse_kmh']} km/h" if a["vitesse_kmh"] else "")
        rpe = a["rpe"]
        if rpe is not None and a.get("rpe_estime"):
            rpe = f"{rpe:g} (est.)"
        l.append("| " + " | ".join(_cell(x) for x in [
            (a["debut"] or "")[:16].replace("T", " "), a["sport_label"], a["titre"], a["duree_str"], a["distance_km"],
            a["dplus_m"], vit, a["fc_moyenne_bpm"], a["fc_max_bpm"], rpe, "oui" if a["est_competition"] else "",
            a["notes"],
        ]) + " |")
    l.append("")
    return "\n".join(l)


def export_csv(data: dict) -> str:
    buf = io.StringIO()
    cols = ["debut", "sport", "titre", "duree_sec", "distance_km", "dplus_m", "allure_str", "vitesse_kmh",
            "fc_moyenne_bpm", "fc_max_bpm", "calories", "rpe", "ressenti", "est_competition", "source", "notes"]
    w = csv.writer(buf, delimiter=";")
    w.writerow(cols)
    for a in data["activites"]:
        w.writerow([_cell(a.get(c)) for c in cols])
    return buf.getvalue()


# ---------------------------------------------------------------------------
# Import de fichiers CSV (export Strava « activities.csv » ou CSV générique)
# ---------------------------------------------------------------------------

def _num(v) -> Optional[float]:
    if v is None:
        return None
    v = str(v).strip().replace(",", ".").replace(" ", "").replace(" ", "")
    if not v:
        return None
    try:
        return float(v)
    except ValueError:
        return None


_MOIS_FR = {"janv": 1, "fevr": 2, "mars": 3, "avr": 4, "mai": 5, "juin": 6, "juil": 7,
            "aout": 8, "sept": 9, "oct": 10, "nov": 11, "dec": 12}


def _date_souple(v: str) -> Optional[datetime]:
    v = (v or "").strip()
    # Export Strava en français : « 4 oct. 2026, 07:08:42 »
    m = re.match(r"(\d{1,2}) ([^\W\d]+)\.? (\d{4}),? (\d{1,2}):(\d{2})(?::(\d{2}))?$", v)
    if m and _sans_accents(m.group(2)).lower()[:4] in _MOIS_FR:
        j, mois, a, h, mi, s = m.groups()
        return datetime(int(a), _MOIS_FR[_sans_accents(mois).lower()[:4]], int(j), int(h), int(mi), int(s or 0))
    for f in ("%b %d, %Y, %I:%M:%S %p", "%d %b %Y, %H:%M:%S", "%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S",
              "%Y-%m-%d %H:%M", "%d/%m/%Y %H:%M:%S", "%d/%m/%Y %H:%M", "%d/%m/%Y", "%Y-%m-%d"):
        try:
            return datetime.strptime(v, f)
        except ValueError:
            continue
    try:
        return datetime.fromisoformat(v.replace("Z", "")).replace(tzinfo=None)
    except ValueError:
        return None


def parser_csv(contenu: str) -> tuple[str, list[tuple[Optional[str], dict]]]:
    """
    Reconnaît l'export Strava (activities.csv, colonnes anglaises ou françaises)
    et le CSV générique du carnet. Retourne (source, [(id_externe, données)]).
    """
    echantillon = contenu.split("\n", 1)[0]  # en-tête seul : les détails JSON contiennent des virgules
    delim = ";" if echantillon.count(";") > echantillon.count(",") else ","
    lecteur = csv.reader(io.StringIO(contenu), delimiter=delim)
    entetes = next(lecteur, [])
    norm = [_sans_accents(h).strip() for h in entetes]

    def idx(*noms):
        for n in noms:
            if n in norm:
                return norm.index(n)
        return None

    i_id = idx("activity id", "id de l'activite")
    strava = i_id is not None
    if not strava:
        i_id = idx("id_externe")
    i_date = idx("activity date", "date de l'activite", "debut", "date")
    i_nom = idx("activity name", "nom de l'activite", "titre")
    i_type = idx("activity type", "type d'activite", "sport")
    i_desc = idx("activity description", "description de l'activite", "notes")
    # Strava répète « Elapsed Time » et « Distance » : la 2e occurrence est en secondes/mètres
    i_moving = idx("moving time", "temps de deplacement", "duree de deplacement", "duree_sec")
    i_ecoule = [k for k, n in enumerate(norm) if n in ("elapsed time", "temps ecoule")]  # secours
    i_duree_min = None if strava else idx("duree_min")
    i_dist = [k for k, n in enumerate(norm) if n in ("distance", "distance_km")]
    i_dplus = idx("elevation gain", "denivele positif", "dplus_m")
    i_fcm = idx("average heart rate", "frequence cardiaque moyenne", "fc_moyenne_bpm")
    i_fcx = idx("max heart rate", "frequence cardiaque max", "fc_max_bpm")
    i_cal = idx("calories")
    i_rpe = idx("perceived exertion", "effort percu", "rpe")
    i_comp = idx("commute", "est_competition")
    i_details = None if strava else idx("details")

    lignes = []
    for row in lecteur:
        if not row or i_date is None or i_date >= len(row):
            continue
        get = lambda i: row[i] if i is not None and i < len(row) else None
        debut = _date_souple(get(i_date))
        if not debut:
            continue
        dist = None
        if i_dist:
            if strava and len(i_dist) > 1:
                m = _num(get(i_dist[1]))
                dist = m / 1000 if m else None
            else:
                dist = _num(get(i_dist[0]))
        duree = _num(get(i_moving))
        if not duree and i_ecoule:
            duree = _num(get(i_ecoule[-1]))
        if not duree and _num(get(i_duree_min)):
            duree = _num(get(i_duree_min)) * 60
        rpe = _num(get(i_rpe))
        donnees = {
            "sport": normaliser_sport(get(i_type)),
            "titre": get(i_nom) or None,
            "debut": debut,
            "duree_sec": int(duree) if duree else None,
            "distance_km": round(dist, 3) if dist else None,
            "dplus_m": int(_num(get(i_dplus))) if _num(get(i_dplus)) else None,
            "fc_moyenne_bpm": int(_num(get(i_fcm))) if _num(get(i_fcm)) else None,
            "fc_max_bpm": int(_num(get(i_fcx))) if _num(get(i_fcx)) else None,
            "calories": int(_num(get(i_cal))) if _num(get(i_cal)) else None,
            "rpe": rpe if rpe and 1 <= rpe <= 10 else None,
            "notes": get(i_desc) or None,
        }
        if not strava and i_comp is not None:
            donnees["est_competition"] = str(get(i_comp)).strip().lower() in ("1", "true", "oui", "vrai")
        if get(i_details):
            try:
                donnees["details"] = json.loads(get(i_details))
            except ValueError:
                pass
        lignes.append(((get(i_id) or "").strip() or None, donnees))
    return ("strava" if strava else "fichier"), lignes


# ---------------------------------------------------------------------------
# Mesures de forme (FC au repos, VFC, VO2max, sommeil) — une valeur par jour
# ---------------------------------------------------------------------------

MESURES = {
    "fc_repos": {"label": "FC au repos", "unite": "bpm", "min": 25, "max": 120},
    "vfc":      {"label": "VFC (SDNN)",  "unite": "ms",  "min": 5,  "max": 300},
    "vo2max":   {"label": "VO2max",      "unite": "ml/kg/min", "min": 15, "max": 95},
    "sommeil":  {"label": "Sommeil",     "unite": "h",   "min": 1,  "max": 16},
    # Nuit, via Intervals.icu (montre → Santé → Intervals)
    "fc_sommeil":    {"label": "FC pendant le sommeil", "unite": "bpm", "min": 25, "max": 120},
    "score_sommeil": {"label": "Score de sommeil", "unite": "/100", "min": 1, "max": 100},
    "spo2":          {"label": "SpO2 nocturne", "unite": "%", "min": 70, "max": 100},
    "respiration":   {"label": "Fréquence respiratoire", "unite": "/min", "min": 4, "max": 40},
    # Phases de la nuit : champs personnalisés remplis par l'app Intervals Companion
    "sommeil_profond":   {"label": "Sommeil profond", "unite": "h", "min": 0.01, "max": 16},
    "sommeil_leger":     {"label": "Sommeil léger", "unite": "h", "min": 0.01, "max": 16},
    "sommeil_paradoxal": {"label": "Sommeil paradoxal", "unite": "h", "min": 0.01, "max": 16},
    "sommeil_eveil":     {"label": "Éveillé pendant la nuit", "unite": "h", "min": 0.01, "max": 16},
    # Pas de la journée (Santé → Intervals Companion → champ wellness « steps »)
    "pas":               {"label": "Pas", "unite": "pas", "min": 1, "max": 100000},
    # Nouveautés d'Intervals Companion (champs perso, sauf la VFC rMSSD, champ natif « hrv »)
    "vfc_rmssd":     {"label": "VFC (rMSSD)", "unite": "ms", "min": 5, "max": 300},
    "recup_fc":      {"label": "Récupération FC 1 min", "unite": "bpm", "min": 1, "max": 120},
    "temps_au_lit":  {"label": "Temps au lit", "unite": "h", "min": 0.5, "max": 20},
    # Heures du coucher (après minuit : 24 + h, pour que les moyennes restent justes) et du lever
    "coucher":       {"label": "Coucher (heure, 24,5 = 0 h 30)", "unite": "h", "min": 12, "max": 40},
    "lever":         {"label": "Lever (heure)", "unite": "h", "min": 0, "max": 24},
    "asymetrie_marche": {"label": "Asymétrie de marche", "unite": "%", "min": 0, "max": 100},
}
_ALIAS_MESURES = {
    "fc_repos": "fc_repos", "fcrepos": "fc_repos", "restingheartrate": "fc_repos", "fc_au_repos": "fc_repos",
    "vfc": "vfc", "hrv": "vfc", "heartratevariabilitysdnn": "vfc", "variabilite": "vfc",
    "vo2max": "vo2max", "vo2": "vo2max",
    "sommeil": "sommeil", "sleep": "sommeil", "sommeil_h": "sommeil", "sleephours": "sommeil",
    "fc_sommeil": "fc_sommeil", "avgsleepinghr": "fc_sommeil",
    "score_sommeil": "score_sommeil", "sleepscore": "score_sommeil",
    "spo2": "spo2", "oxygensaturation": "spo2",
    "respiration": "respiration", "respiratoryrate": "respiration",
    "sommeil_profond": "sommeil_profond", "deepsleep": "sommeil_profond",
    "sommeil_leger": "sommeil_leger", "lightsleep": "sommeil_leger",
    "sommeil_paradoxal": "sommeil_paradoxal", "remsleep": "sommeil_paradoxal",
    "sommeil_eveil": "sommeil_eveil", "awaketime": "sommeil_eveil", "awake": "sommeil_eveil", "awakesleep": "sommeil_eveil",
    "pas": "pas", "steps": "pas", "stepcount": "pas", "nombre_de_pas": "pas",
    "vfc_rmssd": "vfc_rmssd", "rmssd": "vfc_rmssd",
    "recup_fc": "recup_fc", "hrrecoveryonemin": "recup_fc",
    "temps_au_lit": "temps_au_lit", "timeinbedsecs": "temps_au_lit",
    "coucher": "coucher", "sleepstartlocal": "coucher",
    "lever": "lever", "sleependlocal": "lever",
    "asymetrie_marche": "asymetrie_marche", "walkingasymmetry": "asymetrie_marche",
}


def normaliser_mesure(t: Optional[str]) -> Optional[str]:
    cle = re.sub(r"[^a-z0-9_]", "", _sans_accents(str(t or "")).lower().replace(" ", "_").replace("hkquantitytypeidentifier", ""))
    return _ALIAS_MESURES.get(cle) or _ALIAS_MESURES.get(cle.replace("_", ""))


def importer_mesures(db: Session, user_id: int, items: Iterable[tuple[str, date, float]]) -> dict:
    """Ajoute ou remplace des mesures journalières (clé : type + jour)."""
    bilan = {"cree": 0, "maj": 0, "ignore": 0}
    vus: dict[tuple[str, date], MesureSante] = {}
    for t, jour, valeur in items:
        t = normaliser_mesure(t)
        if not t or valeur is None or not (MESURES[t]["min"] <= valeur <= MESURES[t]["max"]):
            bilan["ignore"] += 1
            continue
        m = vus.get((t, jour)) or (
            db.query(MesureSante)
            .filter(MesureSante.utilisateur_id == user_id, MesureSante.type == t, MesureSante.jour == jour)
            .first()
        )
        valeur = round(valeur, 3 if MESURES[t]["unite"] == "h" else 1)  # durées : à la minute près
        if m:
            m.valeur = valeur
            bilan["maj"] += 1
        else:
            m = MesureSante(utilisateur_id=user_id, type=t, jour=jour, valeur=valeur)
            db.add(m)
            bilan["cree"] += 1
        vus[(t, jour)] = m
    db.flush()
    return bilan


# Titre des anciennes séances reconstituées par le raccourci iOS (fonction retirée)
TITRE_A_PRECISER = "Séance à préciser"


def _details_dict(a: Activite) -> dict:
    try:
        d = json.loads(a.details) if a.details else {}
    except ValueError:
        d = {}
    return d if isinstance(d, dict) else {}


def fin_activite(a: Activite) -> datetime:
    """Fin réelle (pauses comprises) si connue, sinon début + durée."""
    fin = _details_dict(a).get("fin")
    if fin:
        try:
            return datetime.fromisoformat(str(fin))
        except ValueError:
            pass
    return a.debut + timedelta(seconds=a.duree_sec or 0)


def fusionner_details(a: Activite, nouveaux: dict, ecraser: bool = False) -> None:
    det = _details_dict(a)
    for k, v in nouveaux.items():
        if v is not None and (ecraser or k not in det):
            det[k] = v
    a.details = json.dumps(det, ensure_ascii=False) if det else None


def bornes_utilisateur(user: Utilisateur) -> Optional[list[int]]:
    """4 bornes des zones de FC : modèle mixte (réserve repos → seuil), à défaut Friel puis Karvonen."""
    from zones_service import bornes_fc
    return bornes_fc(getattr(user, "fc_seuil", None), user.fc_max, user.fc_repos)[0]


def fc_soutenue(points: list[tuple[float, float]], fenetres=(20, 60)) -> Optional[dict]:
    """Meilleure FC moyenne tenue sur 20 et 60 min (points (secondes, bpm), pondérés par le temps).

    Une mesure vaut jusqu'à la suivante (30 s au plus) : rééchantillonnage à la seconde puis
    sommes cumulées, donc linéaire en durée de séance.
    """
    pts = sorted((float(t), float(v)) for t, v in points if v and 30 <= v <= 230)
    if len(pts) < 10:
        return None
    t0 = pts[0][0]
    n = int(pts[-1][0] - t0) + 1
    if n < min(fenetres) * 60:
        return None
    vals = [None] * n
    for i, (t, v) in enumerate(pts):
        debut = int(t - t0)
        fin = int(pts[i + 1][0] - t0) if i + 1 < len(pts) else debut + 1
        for k in range(debut, min(fin, debut + 30, n)):
            vals[k] = v
    cum, cnt = [0.0], [0]
    for v in vals:
        cum.append(cum[-1] + (v or 0))
        cnt.append(cnt[-1] + (1 if v is not None else 0))
    out = {}
    for m in fenetres:
        w = m * 60
        if n < w:
            continue
        meilleur = None
        for i in range(0, n - w + 1, 5):
            c = cnt[i + w] - cnt[i]
            if c >= 0.9 * w:
                moy = (cum[i + w] - cum[i]) / c
                if meilleur is None or moy > meilleur:
                    meilleur = moy
        if meilleur:
            out[str(m)] = round(meilleur, 1)
    return out or None


def _zones_fc(points, poids, fc_max: Optional[int], fc_repos: Optional[int],
              bornes: Optional[list[int]] = None) -> Optional[list[dict]]:
    """Minutes passées dans les 5 zones (bornes du profil ; à défaut Karvonen 60-70-80-90 %)."""
    if not bornes:
        if not fc_max or not fc_repos or fc_max <= fc_repos:
            return None
        res = fc_max - fc_repos
        bornes = [round(fc_repos + p * res) for p in (0.6, 0.7, 0.8, 0.9)]
    minutes = [0.0] * 5
    for (_, v), p in zip(points, poids):
        minutes[sum(v >= b for b in bornes)] += p / 60
    lim = [None] + bornes + [None]
    return [{"min": lim[i], "max": lim[i + 1], "min_passees": round(minutes[i], 1)} for i in range(5)]


# ---------------------------------------------------------------------------
# Tracés GPS
# ---------------------------------------------------------------------------

def _distance_m(a: list, b: list) -> float:
    """Distance entre deux points [lat, lon, …] (approximation équirectangulaire, suffisante à quelques mètres)."""
    from math import cos, radians, sqrt
    x = radians(b[1] - a[1]) * cos(radians((a[0] + b[0]) / 2))
    y = radians(b[0] - a[0])
    return 6_371_000 * sqrt(x * x + y * y)


def denivele_positif(altitudes: list[float], seuil: float = 3.0) -> Optional[int]:
    """D+ avec hystérésis : une montée n'est comptée qu'au-delà de `seuil` mètres, pour ignorer le bruit.
    None si l'altitude n'est pas mesurée (Apple écrit souvent 0 partout)."""
    alts = [a for a in altitudes if a is not None]
    if len(alts) < 2 or max(alts) - min(alts) < 1:
        return None
    total, ref = 0.0, alts[0]
    for a in alts[1:]:
        if a > ref + seuil:
            total += a - ref
            ref = a
        elif a < ref:
            ref = a
    return round(total)


DPLUS_VERSION = 2          # version du calcul du D+ des tracés : en la changeant, les tracés sont recalculés
LISSAGE_ALT_M = 50         # altitude moyennée sur ±50 m de parcours quand elle est bruitée
BRUIT_ALT = 1.10           # au-delà de 10 % d'écart entre brut et lissé, l'altitude est jugée bruitée


def denivele_trace(points: list, descente: bool = False) -> Optional[int]:
    """D+ (ou D− avec `descente`) d'un tracé [[lat, lon, alt, …], …].
    Une altitude barométrique est régulière : le D+ se compte tel quel. L'altitude GPS d'un téléphone
    oscille de quelques mètres en permanence, et chaque oscillation compterait comme une montée
    (une sortie de 810 m de D+ ressortait à près de 2 000 m) : dans ce cas l'altitude est d'abord
    moyennée sur ±50 m de parcours. Le bruit se reconnaît à l'écart entre les deux calculs."""
    dist, alts, cumul, prec = [], [], 0.0, None
    for p in points:
        if len(p) < 3 or not isinstance(p[2], (int, float)):
            continue
        if prec is not None:
            cumul += _distance_m(prec, p)
        prec = p
        dist.append(cumul)
        alts.append(-p[2] if descente else p[2])
    brut = denivele_positif(alts)
    if brut is None:
        return None
    lisses, a, b, somme, n = [], 0, 0, 0.0, len(alts)
    for i in range(n):
        while b < n and dist[b] - dist[i] <= LISSAGE_ALT_M:
            somme += alts[b]
            b += 1
        while dist[i] - dist[a] > LISSAGE_ALT_M:
            somme -= alts[a]
            a += 1
        lisses.append(somme / (b - a))
    lisse = denivele_positif(lisses) or 0
    return lisse if brut > BRUIT_ALT * lisse else brut


def enregistrer_trace(db: Session, user_id: int, debut: datetime, points: list[list]) -> tuple[TraceGPS, bool]:
    """Crée ou remplace le tracé qui commence à `debut`. Retourne (tracé, créé ?)."""
    dist = sum(_distance_m(a, b) for a, b in zip(points, points[1:])) / 1000
    alts = [p[2] if len(p) > 2 else None for p in points]
    if any(a for a in alts):  # altitudes à 0 en attendant le baromètre : non mesurées
        for p in points:
            if len(p) > 2 and p[2] == 0:
                p[2] = None
        alts = [p[2] if len(p) > 2 else None for p in points]
    fin = debut + timedelta(seconds=points[-1][3] if len(points[-1]) > 3 and points[-1][3] else 0)
    t = db.query(TraceGPS).filter(TraceGPS.utilisateur_id == user_id, TraceGPS.debut == debut).first()
    cree = t is None
    if cree:
        t = TraceGPS(utilisateur_id=user_id, debut=debut)
        db.add(t)
    t.fin, t.distance_km, t.dplus_m, t.dplus_v = fin, round(dist, 3), denivele_trace(points), DPLUS_VERSION
    t.points = json.dumps(points, separators=(",", ":"))
    return t, cree


def rattacher_traces(db: Session, user_id: int) -> int:
    """Rattache chaque tracé sans séance à celle qui le contient (début −5 min → fin), la plus proche.
    Complète la distance et le D+ de la séance s'ils manquent. Retourne le nombre de rattachements."""
    libres = (db.query(TraceGPS).filter(TraceGPS.utilisateur_id == user_id, TraceGPS.activite_id.is_(None))
              .order_by(TraceGPS.debut).all())
    if not libres:
        aligner_dplus_traces(db, user_id)
        return 0
    prises = {i for (i,) in db.query(TraceGPS.activite_id)
              .filter(TraceGPS.utilisateur_id == user_id, TraceGPS.activite_id.isnot(None))}
    acts = (db.query(Activite)
            .filter(Activite.utilisateur_id == user_id,
                    Activite.debut >= libres[0].debut - timedelta(days=1),
                    Activite.debut <= libres[-1].debut + timedelta(minutes=5))
            .order_by(Activite.debut).all())
    n = 0
    for t in libres:
        cands = [a for a in acts if a.id not in prises
                 and a.debut - timedelta(minutes=5) <= t.debut <= max(fin_activite(a), a.debut + timedelta(minutes=5))]
        if not cands:
            continue
        a = min(cands, key=lambda a: abs((a.debut - t.debut).total_seconds()))
        t.activite_id = a.id
        prises.add(a.id)
        if not a.distance_km and t.distance_km:
            a.distance_km = t.distance_km
        if a.dplus_m is None and t.dplus_m is not None:
            a.dplus_m = t.dplus_m
        fusionner_details(a, {"trace": True})
        n += 1
    db.flush()
    aligner_dplus_traces(db, user_id)
    return n


def aligner_dplus_traces(db: Session, user_id: int) -> int:
    """Le D+ d'une séance qui a un tracé est celui du tracé : le chiffre de la source
    (Intervals, export Santé) est souvent filtré ou lissé et sous-estime le dénivelé.
    Un D+ corrigé à la main est gardé. Retourne le nombre de séances corrigées.
    Les tracés dont le D+ vient d'une ancienne version du calcul sont d'abord recalculés (par lots)."""
    anciens = (db.query(TraceGPS)
               .filter(TraceGPS.utilisateur_id == user_id,
                       or_(TraceGPS.dplus_v.is_(None), TraceGPS.dplus_v != DPLUS_VERSION))
               .order_by(TraceGPS.debut.desc()).limit(400).all())
    for t in anciens:
        try:
            t.dplus_m = denivele_trace(json.loads(t.points or "[]"))
        except (ValueError, TypeError):
            pass
        t.dplus_v = DPLUS_VERSION
    if anciens:
        db.flush()
    lignes = (db.query(Activite, TraceGPS.dplus_m)
              .join(TraceGPS, TraceGPS.activite_id == Activite.id)
              .filter(Activite.utilisateur_id == user_id, TraceGPS.dplus_m.isnot(None),
                      or_(Activite.dplus_m.is_(None), Activite.dplus_m != TraceGPS.dplus_m))
              .all())
    n = 0
    for a, dplus in lignes:
        if _details_dict(a).get("dplus_manuel"):
            continue
        a.dplus_m = dplus
        n += 1
    if n:
        db.flush()
    return n


def encoder_trace(points: list[list], pas: float = 12.0) -> list[int]:
    """Tracé allégé (un point tous les `pas` mètres) en entiers delta-encodés au 1e-5 degré :
    [lat0, lon0, dlat1, dlon1, …]. La carte des passages est calculée dans le navigateur."""
    garde = [points[0]]
    for p in points[1:]:
        if _distance_m(garde[-1], p) >= pas:
            garde.append(p)
    if garde[-1] is not points[-1]:
        garde.append(points[-1])
    out, plat, plon = [], 0, 0
    for p in garde:
        la, lo = round(p[0] * 1e5), round(p[1] * 1e5)
        out += [la - plat, lo - plon]
        plat, plon = la, lo
    return out


def _ignorees(user: Utilisateur) -> list[str]:
    try:
        v = json.loads(user.seances_ignorees) if user.seances_ignorees else []
    except ValueError:
        v = []
    return v if isinstance(v, list) else []


def memoriser_seance_ignoree(user: Utilisateur, a: Activite) -> None:
    """Une séance reçue d'Intervals.icu (ou reconstituée par l'ancien raccourci) qu'on supprime
    ne doit pas réapparaître à la synchro suivante."""
    if (_detectee_auto(a) or _details_dict(a).get("intervals_id")) and a.debut:
        user.seances_ignorees = json.dumps((_ignorees(user) + [a.debut.isoformat()])[-60:])


def parser_csv_mesures(contenu: str) -> Optional[list[tuple[str, date, float]]]:
    """CSV « date;type;valeur ». Retourne None si le fichier n'a pas ce format."""
    entete = contenu.split("\n", 1)[0]
    delim = ";" if entete.count(";") >= entete.count(",") else ","
    lecteur = csv.reader(io.StringIO(contenu), delimiter=delim)
    cols = [_sans_accents(c).strip().lower() for c in next(lecteur, [])]
    if not {"date", "type", "valeur"} <= set(cols):
        return None
    i_d, i_t, i_v = cols.index("date"), cols.index("type"), cols.index("valeur")
    items = []
    for r in lecteur:
        if len(r) <= max(i_d, i_t, i_v):
            continue
        d = _date_souple(r[i_d])
        if d:
            items.append((r[i_t], d.date(), _num(r[i_v])))
    return items


def series_mesures(db: Session, user_id: int, jours: int = 365, aujourd_hui: Optional[date] = None) -> dict:
    """Pour chaque mesure : points journaliers, moyennes 7/28/90 j, moyennes hebdomadaires."""
    auj = aujourd_hui or date.today()
    rows = (
        db.query(MesureSante)
        .filter(MesureSante.utilisateur_id == user_id, MesureSante.jour > auj - timedelta(days=jours))
        .order_by(MesureSante.jour).all()
    )
    moy = lambda xs: round(sum(xs) / len(xs), 1) if xs else None
    out = {}
    for t, info in MESURES.items():
        pts = [(r.jour, r.valeur) for r in rows if r.type == t]
        hebdo = defaultdict(list)
        for j, v in pts:
            hebdo[(j - timedelta(days=j.weekday())).isoformat()].append(v)
        fen = lambda n: moy([v for j, v in pts if j > auj - timedelta(days=n)])
        out[t] = {
            **info,
            "points": [{"jour": j.isoformat(), "valeur": v} for j, v in pts],
            "derniere": {"jour": pts[-1][0].isoformat(), "valeur": pts[-1][1]} if pts else None,
            "moy_7j": fen(7), "moy_28j": fen(28), "moy_90j": fen(90),
            "hebdo": {w: moy(vs) for w, vs in sorted(hebdo.items())},
        }
    return out


# ---------------------------------------------------------------------------
# Plan : séances prévues et rapprochement avec les activités réalisées
# ---------------------------------------------------------------------------

CHAMPS_PREVUE = ("jour", "ordre", "sport", "titre", "description", "duree_min", "distance_km",
                 "dplus_m", "rpe_cible", "objectif_id", "structure")
# Ce qu'une correction explicite peut réécrire sur une séance déjà réalisée
CHAMPS_CORRECTION = ("titre", "description", "duree_min", "distance_km", "dplus_m", "rpe_cible")


# Rattachement automatique : jamais au hasard. Le jour écrit dans le plan ne compte pas
# (l'athlète place ses séances où il veut dans la semaine) ; seules comptent la semaine
# (lundi → dimanche), la famille de sport et ce que la séance a réellement été.
# Dans le doute, rien n'est relié : l'athlète relie à la main.
NOTE_MIN_PIED = 70     # conformité minimale (sur 100) d'une sortie à pied avec la séance prévue
MARGE_PIED = 10        # avance exigée sur une autre séance prévue (différente) qui irait aussi
FAMILLES_TYPE = {"footing": "facile", "recuperation": "facile", "sortie_longue": "long",
                 "fartlek": "intense", "fractionne_court": "intense", "fractionne_long": "intense",
                 "seuil": "intense", "cotes": "intense", "course": "course", "test": "test"}


def _groupe(sport: str) -> str:
    """Famille servant au rattachement : muscu et HIIT/cross se confondent (un AMRAP peut arriver en « hiit »)."""
    return "force" if sport in ("muscu", "hiit") else famille_sport(sport)


def _paris(iso) -> Optional[datetime]:
    """Horodatage ISO (UTC du navigateur) → heure de Paris sans fuseau, comme Activite.debut."""
    if not iso:
        return None
    try:
        from zoneinfo import ZoneInfo
        d = datetime.fromisoformat(str(iso).replace("Z", "+00:00"))
        return d.astimezone(ZoneInfo("Europe/Paris")).replace(tzinfo=None) if d.tzinfo else d
    except (ValueError, KeyError):
        return None


def note_pied(p: SeancePrevue, a: Activite) -> Optional[int]:
    """Conformité (0-100) d'une sortie à pied avec une séance prévue, d'après la durée, la distance,
    le D+, l'effort, le type reconnu (footing, seuil, fractionné, côtes…), l'allure et la FC visées.
    None = incompatible ou rien pour en juger."""
    import seance_service as ss
    duree = duree_mouvement(a) or 0
    if p.duree_min and duree and duree < p.duree_min * 60 * 0.5:
        return None                           # un bout de séance ne valide pas la séance
    if p.distance_km and a.distance_km and a.distance_km < p.distance_km * 0.5:
        return None
    prevu_type = ss.type_du_texte(p.titre, p.description)
    fait = ss.type_seance(a)
    if prevu_type and fait:
        familles = {FAMILLES_TYPE[prevu_type], FAMILLES_TYPE[fait["cle"]]}
        # Un footing ne valide pas un seuil, des côtes ne valident pas une sortie longue…
        # (une sortie longue courue tranquille reste une sortie facile, et inversement)
        if len(familles) > 1 and familles != {"facile", "long"}:
            return None
    pr = ss.prevu_realise(a, p)
    if pr["note"] is None or not any(l["cle"] in ("duree", "distance") for l in pr["lignes"]):
        return None                           # sans durée ni distance comparables, on ne devine pas
    return pr["note"]


def _relier(p: SeancePrevue, a: Activite) -> None:
    p.activite_id = a.id
    if (p.titre or "").strip() and not (a.titre or "").strip():
        # nommée une seule fois, au rattachement : un nom déjà donné par l'athlète n'est jamais écrasé
        a.titre = p.titre.strip()
    reporter_effort(p, a)


def reporter_effort(p: SeancePrevue, a: Activite) -> bool:
    """L'effort global noté à la fin de la séance guidée devient le RPE de l'activité reliée,
    sauf si l'athlète a déjà noté cette activité lui-même."""
    effort = (lire_deroule(p) or {}).get("effort_global")
    if isinstance(effort, bool) or not isinstance(effort, (int, float)) or not 1 <= effort <= 10:
        return False
    if rpe_note(a):
        return False
    confirmer_rpe(a, effort)
    return True


def _signature(p: SeancePrevue) -> tuple:
    """Deux séances prévues identiques (même texte) sont interchangeables : pas d'ambiguïté entre elles."""
    return (p.sport, (p.titre or "").strip().lower(), (p.description or "").strip(), p.duree_min, p.distance_km)


def _rapprocher_pied(prevues: list, acts: list) -> list:
    """Sorties à pied d'une même semaine : une sortie va à la séance prévue qui lui ressemble nettement
    le plus. Si deux séances différentes lui vont presque aussi bien, l'athlète choisit."""
    notes = {(p.id, a.id): n for p in prevues for a in acts if (n := note_pied(p, a)) is not None}
    liens, restantes, libres = [], list(prevues), list(acts)
    while True:
        meilleur = None
        for a in libres:
            cand = sorted(((notes[(p.id, a.id)], p) for p in restantes if (p.id, a.id) in notes),
                          key=lambda x: -x[0])
            if not cand or cand[0][0] < NOTE_MIN_PIED:
                continue
            note, p = cand[0]
            autres = [n for n, q in cand[1:] if _signature(q) != _signature(p)]
            if autres and note - autres[0] < MARGE_PIED:
                continue                      # ambigu : à relier à la main
            if meilleur is None or note > meilleur[0]:
                meilleur = (note, p, a)       # la paire la plus nette passe d'abord
        if meilleur is None:
            return liens
        _, p, a = meilleur
        liens.append((p, a))
        restantes.remove(p)
        libres.remove(a)


def _rapprocher_force(prevues: list, acts: list) -> list:
    """Muscu : le contenu ne se lit pas dans l'activité de la montre. On ne relie que sur une preuve :
    l'activité a commencé pendant la séance guidée de cette séance (à une heure près avant le début),
    ou elle porte exactement le nom de la séance prévue."""
    liens, libres = [], list(acts)
    for p in prevues:
        d = lire_deroule(p) or {}
        debut, fin = _paris(d.get("debut")), _paris(d.get("fin"))
        choix = None
        if debut and fin:
            pendant = [a for a in libres if debut - timedelta(hours=1) <= a.debut <= fin + timedelta(minutes=15)]
            if len(pendant) == 1:
                choix = pendant[0]
        if choix is None and (p.titre or "").strip():
            memes = [a for a in libres if (a.titre or "").strip().lower() == p.titre.strip().lower()]
            if len(memes) == 1:
                choix = memes[0]
        if choix is not None:
            liens.append((p, choix))
            libres.remove(choix)
    return liens


def _rapprocher_autre(prevues: list, acts: list) -> list:
    """Vélo, natation, marche… : même sport, durée à ±35 % du prévu, et aucune autre séance prévue
    (différente) qui irait presque aussi bien."""
    paires = []
    for p in prevues:
        cible = (p.duree_min or 0) * 60
        for a in acts:
            if a.sport == p.sport and cible and a.duree_sec and abs(a.duree_sec - cible) / cible <= 0.35:
                paires.append((abs(a.duree_sec - cible) / cible, p, a))
    liens, restantes, libres = [], list(prevues), list(acts)
    for ecart, p, a in sorted(paires, key=lambda x: x[0]):
        if p not in restantes or a not in libres:
            continue
        rivales = [e for e, q, b in paires
                   if b is a and q is not p and q in restantes and _signature(q) != _signature(p)]
        if rivales and min(rivales) - ecart < 0.15:
            continue
        liens.append((p, a))
        restantes.remove(p)
        libres.remove(a)
    return liens


def rapprocher_plan(db: Session, user_id: int, aujourd_hui: Optional[date] = None, jours: int = 60) -> int:
    """Relie automatiquement les séances prévues aux activités réalisées de la même semaine,
    seulement quand la correspondance est nette (voir _rapprocher_pied / _force / _autre) ;
    sinon l'athlète relie à la main. Retourne le nombre de nouveaux rapprochements."""
    auj = aujourd_hui or date.today()
    debut = _lundi(auj - timedelta(days=jours))
    fin_semaine = _lundi(auj) + timedelta(days=6)
    prevues = (
        db.query(SeancePrevue)
        .filter(SeancePrevue.utilisateur_id == user_id, SeancePrevue.jour >= debut, SeancePrevue.jour <= fin_semaine)
        .order_by(SeancePrevue.jour, SeancePrevue.ordre, SeancePrevue.id).all()
    )
    # rattrapage : une activité déjà reliée mais restée sans titre prend le nom de la séance
    liees = {p.activite_id: p.titre for p in prevues if p.activite_id and (p.titre or "").strip()}
    if liees:
        for a in db.query(Activite).filter(Activite.id.in_(liees), Activite.titre.is_(None)).all():
            a.titre = liees[a.id].strip()
    a_relier = [p for p in prevues if p.activite_id is None and not p.lien_manuel and p.statut != "sautee"]
    if not a_relier:
        db.flush()
        return 0
    acts = (
        db.query(Activite)
        .filter(Activite.utilisateur_id == user_id,
                Activite.debut >= datetime.combine(debut, datetime.min.time()),
                Activite.debut < datetime.combine(fin_semaine + timedelta(days=1), datetime.min.time()))
        .all()
    )
    # une activité déjà reliée (même hors période chargée) n'est pas réutilisée
    prises = {i for (i,) in db.query(SeancePrevue.activite_id)
              .filter(SeancePrevue.utilisateur_id == user_id, SeancePrevue.activite_id.isnot(None)).all()}
    semaines = {_lundi(p.jour) for p in a_relier}
    libres = [a for a in acts if a.id not in prises and _lundi(a.debut.date()) in semaines]
    # Le type des sorties à pied (footing, seuil, fractionné…) doit être reconnu avant de comparer
    pied = {a.id for a in libres if a.sport in SPORTS_PIED}
    if pied:
        import seance_service as ss
        contexte = (db.query(Activite)
                    .filter(Activite.utilisateur_id == user_id, Activite.sport.in_(list(SPORTS_PIED)),
                            Activite.debut >= datetime.combine(min(semaines) - timedelta(days=57), datetime.min.time()),
                            Activite.debut < datetime.combine(fin_semaine + timedelta(days=1), datetime.min.time()))
                    .all())
        ss.maj_types(db, user_id, contexte, limite=len(pied), cibles=pied)
    groupes: dict = defaultdict(lambda: ([], []))
    for p in a_relier:
        groupes[(_lundi(p.jour), _groupe(p.sport))][0].append(p)
    for a in libres:
        cle = (_lundi(a.debut.date()), _groupe(a.sport))
        if cle in groupes:
            groupes[cle][1].append(a)
    n = 0
    for (_, famille), (ps, candidates) in groupes.items():
        if not candidates:
            continue
        if famille == "pied":
            liens = _rapprocher_pied(ps, candidates)
        elif famille == "force":
            liens = _rapprocher_force(ps, candidates)
        else:
            liens = _rapprocher_autre(ps, candidates)
        for p, a in liens:
            _relier(p, a)
            n += 1
    db.flush()
    return n


def lire_deroule(p: SeancePrevue) -> Optional[dict]:
    """Déroulé de la séance guidée (JSON stocké en texte), ou None."""
    if not p.deroule:
        return None
    try:
        d = json.loads(p.deroule)
    except ValueError:
        return None
    return d if isinstance(d, dict) else None


DIFFICULTES = {"facile": "facile", "correct": "correct", "dur": "dur", "echec": "échec"}


def texte_deroule(d: Optional[dict]) -> str:
    """Résumé lisible d'une séance guidée, pour l'export lu par l'IA :
    « Séance guidée 58 min · Dips EMOM 10/10 min (dur) : « … » ; Planche 3/3 … »."""
    if not d:
        return ""
    parties = []
    for e in d.get("exercices") or []:
        if not isinstance(e, dict):
            continue
        nom = str(e.get("nom") or "").strip()
        if not nom:
            continue
        if e.get("passe"):
            parties.append(f"{nom} : passé")
            continue
        if e.get("amrap_min"):
            continue  # résumé avec son circuit ci-dessous
        faites, prevues = e.get("series_faites"), e.get("series_prevues")
        t = nom
        if isinstance(e.get("reps_faites"), (int, float)):
            t += f" max {e['reps_faites']:g} reps"
        elif faites is not None and prevues:
            t += f" {faites}/{prevues}" + (" min" if e.get("emom") else "")
        if e.get("difficulte") in DIFFICULTES:
            t += f" ({DIFFICULTES[e['difficulte']]})"
        if (e.get("ressenti") or "").strip():
            t += f" : « {str(e['ressenti']).strip()} »"
        parties.append(t)
    for c in d.get("amrap") or []:
        if not isinstance(c, dict):
            continue
        circuit = ", ".join(f"{x.get('reps') or '?'} {x.get('nom')}" for x in c.get("exercices") or [] if isinstance(x, dict))
        if c.get("passe"):
            parties.append(f"AMRAP {c.get('minutes')} min ({circuit}) : passé")
            continue
        t = f"AMRAP {c.get('minutes')} min ({circuit}) : {c.get('tours') or 0} tours"
        if c.get("reps_plus"):
            t += f" + {c['reps_plus']} reps"
        if c.get("difficulte") in DIFFICULTES:
            t += f" ({DIFFICULTES[c['difficulte']]})"
        if (c.get("ressenti") or "").strip():
            t += f" : « {str(c['ressenti']).strip()} »"
        parties.append(t)
    duree = d.get("duree_s")
    tete = "Séance guidée" + (f" {round(duree / 60)} min" if isinstance(duree, (int, float)) and duree > 0 else "")
    return tete + (" · " + " ; ".join(parties) if parties else "")


def statut_prevue(p: SeancePrevue, aujourd_hui: Optional[date] = None) -> str:
    """realisee | sautee | a_venir (à faire, semaine en cours ou future) | manquee (semaine terminée)."""
    auj = aujourd_hui or date.today()
    if p.activite_id or (lire_deroule(p) or {}).get("fin"):
        return "realisee"
    if p.statut == "sautee":
        return "sautee"
    return "a_venir" if _lundi(p.jour) >= _lundi(auj) else "manquee"


def envoi_montre(p: SeancePrevue) -> Optional[dict]:
    """Séance envoyée sur la montre : jour choisi, date d'envoi, contenu encore identique ou non."""
    e = bl.lire_structure(p.envoi_montre)
    if not isinstance(e, dict) or not e.get("event_id"):
        return None
    # à jour : même contenu, et séance pas déplacée depuis l'envoi (l'envoi la place au jour choisi)
    jour = e.get("jour")
    return {"jour": jour, "le": e.get("le"),
            "a_jour": e.get("empreinte") == bl.empreinte(p) and jour == p.jour.isoformat()}


def serialiser_prevue(p: SeancePrevue, activite: Optional[Activite] = None,
                      aujourd_hui: Optional[date] = None) -> dict:
    info = SPORTS.get(p.sport, SPORTS["autre"])
    d = {
        "id": p.id, "id_externe": p.id_externe, "jour": p.jour.isoformat(),
        "semaine": _lundi(p.jour).isoformat(), "ordre": p.ordre,
        "sport": p.sport, "sport_label": info["label"], "emoji": info["emoji"],
        "titre": p.titre, "description": p.description, "duree_min": p.duree_min,
        "distance_km": p.distance_km, "dplus_m": p.dplus_m, "rpe_cible": p.rpe_cible,
        "objectif_id": p.objectif_id, "commentaire": p.commentaire, "lien_manuel": bool(p.lien_manuel),
        "statut": statut_prevue(p, aujourd_hui), "activite": None,
        "deroule": lire_deroule(p),
        "structure": bl.lire_structure(p.structure),
        "montre": envoi_montre(p),
    }
    if activite:
        d["activite"] = serialiser_activite(activite)
    return d


def lister_plan(db: Session, user_id: int, depuis: date, jusqu_a: date,
                aujourd_hui: Optional[date] = None) -> list[dict]:
    rapprocher_plan(db, user_id, aujourd_hui)
    prevues = (
        db.query(SeancePrevue)
        .filter(SeancePrevue.utilisateur_id == user_id, SeancePrevue.jour >= depuis, SeancePrevue.jour <= jusqu_a)
        .order_by(SeancePrevue.jour, SeancePrevue.ordre, SeancePrevue.id).all()
    )
    ids = [p.activite_id for p in prevues if p.activite_id]
    acts = {a.id: a for a in db.query(Activite).filter(Activite.id.in_(ids)).all()} if ids else {}
    return [serialiser_prevue(p, acts.get(p.activite_id), aujourd_hui) for p in prevues]


def est_saisie_athlete(p: SeancePrevue) -> bool:
    """Séance que l'athlète a ajoutée lui-même (à la main, par blocs, série répétée, test planifié)
    ou envoyée sur sa montre : un plan envoyé ou importé ne la remplace jamais."""
    return bool(p.structure or p.envoi_montre
                or (p.id_externe or "").startswith(("rec-", "manuel-", "test-")))


def est_protegee(p: SeancePrevue) -> bool:
    """Séance qu'un plan envoyé (ou un jeton d'envoi) ne retire jamais : faite, sautée, commentée,
    déroulée en séance guidée, ou ajoutée par l'athlète."""
    return bool(p.activite_id is not None or p.statut == "sautee" or p.commentaire or p.deroule
                or est_saisie_athlete(p))


def enregistrer_plan(db: Session, user_id: int, items: list[dict],
                     remplacer: Optional[tuple[date, date]] = None,
                     aujourd_hui: Optional[date] = None, corriger: bool = False) -> dict:
    """
    Crée ou met à jour des séances prévues (clé : id_externe).
    Le statut, le rapprochement et le commentaire de l'athlète sont conservés.
    `jour` ne sert qu'à rattacher la séance à sa semaine (absent : semaine en cours).
    `remplacer=(depuis, jusqu_a)` supprime les séances de la période absentes de
    l'envoi, sauf celles des semaines passées, réalisées, sautées ou commentées (l'historique reste).
    Une séance déjà réalisée n'est jamais réécrite, sauf demande explicite `corriger` : seuls son titre,
    sa consigne et ses cibles changent alors ; jour, sport, statut, lien et commentaire restent.
    """
    auj = aujourd_hui or date.today()
    bilan = {"cree": 0, "maj": 0, "supprime": 0, "conserve": 0}
    envoyes: set[str] = set()
    for x in items:
        if not x.get("jour"):
            x["jour"] = _lundi(auj)
        id_ext = x.get("id_externe") or f"{x['jour'].isoformat()}-{x['sport']}-{x.get('ordre') or 0}"
        if id_ext in envoyes:
            # deux séances sous le même identifiant : la seconde écraserait la première
            raise ValueError(f"Identifiant en double dans l'envoi : {id_ext}")
        envoyes.add(id_ext)
        p = (db.query(SeancePrevue)
             .filter(SeancePrevue.utilisateur_id == user_id, SeancePrevue.id_externe == id_ext).first())
        if p and statut_prevue(p, auj) == "realisee":
            if not corriger:
                bilan["conserve"] += 1  # séance faite : jamais réécrite
                continue
            if "description" in x and x["description"] != p.description:
                p.structure = None
            for k in CHAMPS_CORRECTION:
                if k in x:
                    setattr(p, k, x[k])
            bilan["maj"] += 1
            continue
        if p:
            if _lundi(p.jour) != _lundi(x["jour"]) and not p.lien_manuel:
                p.activite_id = None  # séance changée de semaine : le rapprochement sera recalculé
            bilan["maj"] += 1
        else:
            p = SeancePrevue(utilisateur_id=user_id, id_externe=id_ext, statut="prevue")
            db.add(p)
            bilan["cree"] += 1
        if p.structure and "description" in x and x["description"] != p.description:
            p.structure = None  # description réécrite (plan hebdo, import) : les blocs ne la décrivent plus
        for k in CHAMPS_PREVUE:
            if k in x:
                setattr(p, k, x[k])
        if p.ordre is None:
            p.ordre = 0
    if remplacer:
        depuis, jusqu_a = remplacer
        for p in (db.query(SeancePrevue)
                  .filter(SeancePrevue.utilisateur_id == user_id,
                          SeancePrevue.jour >= max(depuis, _lundi(auj)), SeancePrevue.jour <= jusqu_a).all()):
            if p.id_externe not in envoyes and not est_protegee(p):
                db.delete(p)
                bilan["supprime"] += 1
    db.flush()
    return bilan


# ---------------------------------------------------------------------------
# Physiologie automatique (FC max / FC repos)
# ---------------------------------------------------------------------------

FC_MAX_PLAUSIBLE = (120, 220)   # bornes d'une FC max de séance crédible
FC_MAX_ECART_ISOLE = 8          # pic dépassant le suivant de plus de 8 bpm = artefact
FC_REPOS_NB_JOURS = 7           # moyenne des 7 dernières mesures…
FC_REPOS_FENETRE_JOURS = 30     # …prises dans les 30 derniers jours


def physiologie_auto(db: Session, user: Utilisateur) -> dict:
    """FC max et FC repos déduites des données importées (None si aucune donnée).

    - FC max : plus haute FC max de séance des 12 derniers mois (tout l'historique
      à défaut), valeurs hors [120, 220] écartées ; un pic isolé (plus de 8 bpm
      au-dessus de la valeur suivante) est considéré comme un artefact capteur.
    - FC repos : moyenne des 7 dernières mesures quotidiennes des 30 derniers jours
      (lisse le bruit jour à jour, ce qu'on veut pour des zones de FC) ; à défaut,
      dernière valeur connue.
    """
    base = db.query(Activite.fc_max_bpm).filter(
        Activite.utilisateur_id == user.id,
        Activite.fc_max_bpm >= FC_MAX_PLAUSIBLE[0], Activite.fc_max_bpm <= FC_MAX_PLAUSIBLE[1])
    vals = [v for (v,) in base.filter(Activite.debut >= datetime.now() - timedelta(days=365))]
    if not vals:
        vals = [v for (v,) in base]
    vals.sort(reverse=True)
    while len(vals) >= 2 and vals[0] - vals[1] > FC_MAX_ECART_ISOLE:
        vals.pop(0)
    fc_max = vals[0] if vals else None

    mesures = (
        db.query(MesureSante.jour, MesureSante.valeur)
        .filter(MesureSante.utilisateur_id == user.id, MesureSante.type == "fc_repos")
        .order_by(MesureSante.jour.desc())
        .limit(FC_REPOS_NB_JOURS).all()
    )
    fc_repos, nb_repos = None, 0
    if mesures:
        recentes = [v for j, v in mesures if j >= date.today() - timedelta(days=FC_REPOS_FENETRE_JOURS)]
        echantillon = recentes or [mesures[0][1]]
        fc_repos, nb_repos = round(sum(echantillon) / len(echantillon)), len(echantillon)

    from zones_service import candidats_seuil, fc_seuil_au
    acts = db.query(Activite).filter(Activite.utilisateur_id == user.id,
                                     Activite.sport.in_(SPORTS_PIED),
                                     Activite.debut >= datetime.now() - timedelta(days=2 * 366)).all()
    seuil = fc_seuil_au(candidats_seuil(acts), date.today(), fc_max)

    return {"fc_max": fc_max, "fc_repos": fc_repos, "nb_jours_fc_repos": nb_repos,
            "fc_seuil": seuil and seuil["valeur"], "seuil_reference": seuil}


def synchroniser_physiologie(db: Session, user: Utilisateur) -> dict:
    """Recopie les valeurs automatiques dans le profil (utilisées pour les zones de FC).

    Une valeur sans donnée source laisse la valeur existante intacte. Commit si changement.
    """
    auto = physiologie_auto(db, user)
    change = False
    for champ in ("fc_max", "fc_repos", "fc_seuil"):
        v = auto[champ]
        if v is not None and getattr(user, champ) != v:
            setattr(user, champ, v)
            change = True
    if change:
        db.commit()
    return auto
