"""
Suivi au quotidien : forme du matin (VFC et FC repos comparées à la référence
personnelle), records personnels (course tirée des tracés, muscu tirée des notes)
et notifications push envoyées après la synchro du matin.
"""
from __future__ import annotations

import json
import logging
import os
import re
from collections import defaultdict
from datetime import date, datetime, timedelta
from typing import Optional
from urllib.parse import urlparse
from zoneinfo import ZoneInfo

from sqlalchemy.orm import Session

import analyses_service as an
import carnet_service as cs
import corps_service as co
from models import Activite, MesureSante, PoidsUtilisateur, PushSubscription, SeancePrevue, Utilisateur

_log = logging.getLogger(__name__)

try:
    from pywebpush import WebPushException, webpush
    _PUSH_DISPO = True
except ImportError:  # dépendance absente : l'app fonctionne sans notifications
    _PUSH_DISPO = False

VAPID_PUBLIQUE = os.getenv("VAPID_PUBLIC_KEY", "").strip()
_VAPID_PRIVEE = os.getenv("VAPID_PRIVATE_KEY", "").strip()
_VAPID_EMAIL = os.getenv("VAPID_EMAIL", "").strip()

ALERTE_VFC_JOURS = 3   # mesures consécutives sous la normale avant l'alerte


def push_configure() -> bool:
    return _PUSH_DISPO and bool(VAPID_PUBLIQUE and _VAPID_PRIVEE)


def maintenant_dans(fuseau: Optional[str]) -> datetime:
    try:
        tz = ZoneInfo(fuseau or "Europe/Paris")
    except Exception:
        tz = ZoneInfo("Europe/Paris")
    return datetime.now(tz)


def _maintenant(user: Utilisateur) -> datetime:
    return maintenant_dans(user.fuseau_horaire)


def aujourdhui(user: Utilisateur) -> date:
    return _maintenant(user).date()


HEURE_MATIN_DEFAUT = "07:30"
HEURES_MATIN = [f"{h:02d}:{m:02d}" for h in range(5, 12) for m in (0, 30)][1:]  # 05:30 → 11:30


def heure_notif(user: Utilisateur) -> str:
    return user.notif_matin_heure if user.notif_matin_heure in HEURES_MATIN else HEURE_MATIN_DEFAUT


def _minutes(heure: str) -> int:
    h, m = map(int, heure.split(":"))
    return h * 60 + m


def matin_du(heure: str, envoyee_le: Optional[date], now: datetime, avance_min: int = 10) -> bool:
    """Pas encore envoyée ce jour-là et heure choisie atteinte, à `avance_min` près."""
    return envoyee_le != now.date() and now.hour * 60 + now.minute >= _minutes(heure) - avance_min


def notif_matin_due(user: Utilisateur) -> bool:
    """Pas encore envoyée aujourd'hui et heure choisie atteinte (à 10 min près : la tâche de secours
    GitHub passe à h20 et h50). L'horloge du serveur, elle, attend l'heure exacte (horloge_matin.py)."""
    return matin_du(heure_notif(user), user.notif_matin_le, _maintenant(user))


# Les mesures de la nuit arrivent quand la montre se synchronise, au réveil. Si elles manquent encore à
# l'heure choisie alors qu'elles étaient là la veille, l'envoi patiente (au plus ATTENTE_MESURES_MIN) :
# la « Forme du matin » parle ainsi de ce matin, pas de la veille.
ATTENTE_MESURES_MIN = 120


def mesures_du_matin_attendues(db: Session, user: Utilisateur, now: Optional[datetime] = None) -> bool:
    now = now or _maintenant(user)
    if now.hour * 60 + now.minute >= _minutes(heure_notif(user)) + ATTENTE_MESURES_MIN:
        return False
    hier = now.date() - timedelta(days=1)
    recues = {(t, j) for t, j in db.query(MesureSante.type, MesureSante.jour).filter(
        MesureSante.utilisateur_id == user.id, MesureSante.type.in_(("vfc", "fc_repos")), MesureSante.jour >= hier)}
    for t in ("vfc", "fc_repos"):  # la VFC d'abord : c'est elle qui arrive au réveil
        if (t, hier) in recues:
            return (t, now.date()) not in recues
    return False


# ---------------------------------------------------------------------------
# Forme du matin
# ---------------------------------------------------------------------------

MALADIE_Z = 1.5          # FC de repos au-delà de +1,5 écart-type…
MALADIE_MATINS = 2       # …au moins deux matins de suite…
MALADIE_CHARGE_MAX = 0.8  # …alors que la charge de la semaine est faible : la fatigue d'entraînement n'explique pas

NIVEAU_MALADIE = ("Signes de maladie possible",
                  "Ta FC de repos est nettement au-dessus de ta normale alors que tu t'es peu entraîné : "
                  "repos ou marche, pas de séance dure tant que ça ne revient pas.")

NIVEAU_MALADE = ("Malade", "Tu as marqué ce jour comme malade. Les mesures d'aujourd'hui "
                 "ne compteront pas dans ta référence.")

NIVEAUX = {
    "vert": ("En forme", "VFC et FC de repos dans ta plage habituelle ou au-dessus."),
    "orange": ("Normal", "Une partie de tes mesures est un peu hors de ta plage habituelle."),
    "rouge": ("Fatigue", "Tes mesures sont nettement hors de ta plage habituelle."),
}


def _alerte_vfc(points: list[dict]) -> int:
    """Nombre de mesures consécutives (les plus récentes) sous la normale (référence − 1 écart-type)."""
    n = 0
    for p in reversed(points):
        if p["vfc"] is None:
            continue
        if p.get("vfc_bas") is not None and p["vfc"] < p["vfc_bas"]:
            n += 1
        else:
            break
    return n


ALERTE_FC_JOURS = 2     # matins consécutifs avec une FC de repos nettement au-dessus de la référence
ALERTE_FC_ECART = 5     # battements au-dessus de la référence


def _alerte_fc(points: list[dict]) -> int:
    """Nombre de mesures consécutives (les plus récentes) où la FC de repos dépasse la référence de 5 bpm ou plus."""
    n = 0
    for p in reversed(points):
        if p.get("fc_repos") is None or p.get("fc_ref") is None:
            continue
        if p["fc_repos"] - p["fc_ref"] >= ALERTE_FC_ECART:
            n += 1
        else:
            break
    return n


def _ratio_charge(db: Session, user_id: int, auj: date) -> Optional[float]:
    """Charge des 7 derniers jours rapportée à la moyenne hebdomadaire des 28 derniers (≈ ACWR)."""
    acts = (db.query(Activite).filter(Activite.utilisateur_id == user_id,
                                      Activite.debut >= datetime.combine(auj - timedelta(days=28), datetime.min.time()))
            .all())
    ch = an.charges_quotidiennes(acts)
    c7 = sum(v for d, v in ch.items() if auj - timedelta(days=7) < d <= auj)
    c28 = sum(v for d, v in ch.items() if auj - timedelta(days=28) < d <= auj)
    return round(c7 / (c28 / 4), 2) if c28 > 0 else None


def _maladie_possible(points: list[dict], ratio: Optional[float]) -> bool:
    """FC de repos très au-dessus de la normale plusieurs matins de suite, sans charge pour l'expliquer."""
    mesures = [p for p in points if p.get("fc_z") is not None][-MALADIE_MATINS:]
    if len(mesures) < MALADIE_MATINS or any(p["fc_z"] < MALADIE_Z for p in mesures):
        return False
    return ratio is None or ratio < MALADIE_CHARGE_MAX


def _explication(frais: dict, ratio: Optional[float], maladie: bool) -> list[dict]:
    """Ce qui compose le score du matin, en clair (bouton « Pourquoi ? »)."""
    def sens(z, inverse=False):
        z = -z if inverse else z
        return "bon" if z >= 0.5 else "neutre" if z >= -0.5 else "moyen" if z >= -1.5 else "mauvais"
    lignes = []
    if frais.get("vfc_z") is not None:
        z = frais["vfc_z"]
        lignes.append({"cle": "vfc", "label": "VFC", "valeur": f"{frais['vfc']:.0f} ms",
                       "ref": f"habituelle {frais['vfc_ref']:.0f} ms (de {frais['vfc_bas']:.0f} à {frais['vfc_haut']:.0f})",
                       "z": z, "sens": sens(z),
                       "texte": "dans ta plage" if abs(z) < 0.5 else ("plus haute que d'habitude" if z > 0 else "plus basse que d'habitude")})
    if frais.get("fc_z") is not None:
        z = frais["fc_z"]
        lignes.append({"cle": "fc_repos", "label": "FC de repos", "valeur": f"{frais['fc_repos']:.0f} bpm",
                       "ref": f"habituelle {frais['fc_ref']:.0f} bpm", "z": z, "sens": sens(z, inverse=True),
                       "texte": "dans ta plage" if abs(z) < 0.5 else ("plus haute que d'habitude" if z > 0 else "plus basse que d'habitude")})
    if frais.get("sommeil") is not None:
        h = frais["sommeil"]
        lignes.append({"cle": "sommeil", "label": "Dernière nuit", "valeur": f"{int(h)} h {round((h % 1) * 60):02d}",
                       "ref": "ne compte pas dans le score", "z": None, "sens": "neutre" if h >= 7 else "moyen",
                       "texte": "nuit suffisante" if h >= 7 else "nuit courte"})
    if ratio is not None:
        lignes.append({"cle": "charge", "label": "Charge sur 7 jours", "valeur": f"× {ratio:.2f}".replace(".", ","),
                       "ref": "par rapport à ta moyenne, ne compte pas dans le score", "z": None, "sens": "neutre",
                       "texte": "semaine légère" if ratio < 0.8 else "semaine chargée" if ratio > 1.3 else "semaine habituelle"})
    return lignes


def _intensite(p: SeancePrevue) -> float:
    if p.rpe_cible:
        return p.rpe_cible
    t = f"{p.titre} {p.description or ''}".lower()
    if any(m in t for m in ("fraction", "vma", "seuil", "interval", "tempo", "test", "côte", "cote", "fartlek")):
        return 7
    if any(m in t for m in ("facile", "récup", "recup", "endurance", "footing", "mobilit")):
        return 3
    return 5


def forme_du_jour(db: Session, user: Utilisateur, auj: Optional[date] = None) -> dict:
    auj = auj or aujourdhui(user)
    mesures = an._mesures_par_type(db, user.id, auj - timedelta(days=an.REF_RECUP_JOURS + 30))
    marqueurs = co.marqueurs_par_jour(db, user.id, auj - timedelta(days=an.REF_RECUP_JOURS + 30))
    rec = an._recuperation(mesures, auj, jours=21, marqueurs=marqueurs)
    pts = rec["points"]
    dernier = next((p for p in reversed(pts) if p["score"] is not None), None)
    frais = dernier if dernier and date.fromisoformat(dernier["jour"]) >= auj - timedelta(days=1) else None

    # Séances de la semaine encore à faire (le plan est hebdomadaire : l'athlète choisit le jour)
    lundi = cs._lundi(auj)
    cs.rapprocher_plan(db, user.id, auj)
    restantes = (db.query(SeancePrevue)
                 .filter(SeancePrevue.utilisateur_id == user.id, SeancePrevue.jour >= lundi,
                         SeancePrevue.jour <= lundi + timedelta(days=6), SeancePrevue.activite_id.is_(None),
                         SeancePrevue.statut != "sautee")
                 .order_by(SeancePrevue.jour, SeancePrevue.ordre, SeancePrevue.id).all())
    # Pour l'adaptation : les séances des prochains jours, semaine suivante comprise
    proches = (db.query(SeancePrevue)
               .filter(SeancePrevue.utilisateur_id == user.id, SeancePrevue.jour >= auj,
                       SeancePrevue.jour <= auj + timedelta(days=4), SeancePrevue.activite_id.is_(None),
                       SeancePrevue.statut != "sautee")
               .order_by(SeancePrevue.jour, SeancePrevue.ordre, SeancePrevue.id).all())
    proches = [p for p in proches if not (cs.lire_deroule(p) or {}).get("fin")]
    faite_auj = db.query(Activite.id).filter(
        Activite.utilisateur_id == user.id,
        Activite.debut >= datetime.combine(auj, datetime.min.time()),
        Activite.debut < datetime.combine(auj + timedelta(days=1), datetime.min.time())).first() is not None

    statut = frais["statut"] if frais else None
    ratio = _ratio_charge(db, user.id, auj)
    malade = "malade" in marqueurs.get(auj, [])          # déclaré par l'athlète
    maladie = malade or (bool(frais) and _maladie_possible(pts, ratio))
    if maladie:
        statut = "rouge"
    niveau_maladie = NIVEAU_MALADE if malade else NIVEAU_MALADIE
    conseil, suggestion = None, None
    if restantes:
        tri = sorted(restantes, key=_intensite)
        if maladie:
            conseil = "Laisse les séances de côté aujourd'hui : repos, hydratation, et reprise en douceur quand la FC de repos est revenue."
        elif statut == "rouge":
            suggestion = tri[0] if _intensite(tri[0]) <= 4 else None
            conseil = (f"Si tu t'entraînes, choisis « {suggestion.titre} »." if suggestion
                       else "Les séances restantes sont intenses : remplace-les aujourd'hui par de l'endurance facile ou du repos.")
        elif statut == "orange":
            moderees = [p for p in tri if _intensite(p) <= 6]
            suggestion = moderees[-1] if moderees else tri[0]
            conseil = f"Séance conseillée : « {suggestion.titre} »" + ("" if moderees else ", en gardant l'intensité modérée") + "."
        elif statut == "vert":
            suggestion = tri[-1]
            conseil = f"Bon jour pour « {suggestion.titre} »."

    def ecart_pct(v, ref):
        return round((v - ref) / ref * 100) if v is not None and ref else None

    return {
        "jour": auj.isoformat(),
        "statut": statut,
        "label": niveau_maladie[0] if maladie else NIVEAUX[statut][0] if statut else None,
        "message": niveau_maladie[1] if maladie else NIVEAUX[statut][1] if statut else None,
        "maladie_possible": maladie,
        "malade": malade,
        "marqueurs": marqueurs.get(auj, []),
        "types_marqueurs": co.TYPES_MARQUEURS,
        "ressenti": co.ressenti_du(db, user.id, auj),
        "adaptation": co.proposition_adaptation(proches, auj, statut, malade, marqueurs, _intensite),
        "charge_ratio": ratio,
        "explication": _explication(frais, ratio, maladie) if frais else [],
        "mesure_du": frais["jour"] if frais else None,
        "score": frais["score"] if frais else None,
        "vfc": frais["vfc"] if frais else None,
        "vfc_ref": frais.get("vfc_ref") if frais else None,
        "vfc_ecart_pct": ecart_pct(frais["vfc"], frais.get("vfc_ref")) if frais else None,
        "fc_repos": frais["fc_repos"] if frais else None,
        "fc_ref": frais.get("fc_ref") if frais else None,
        "fc_ecart": round(frais["fc_repos"] - frais["fc_ref"]) if frais and frais["fc_repos"] is not None
        and frais.get("fc_ref") is not None else None,
        "derniere_mesure": dernier["jour"] if dernier else None,
        "vfc_basse_jours": _alerte_vfc(pts),
        "fc_haute_jours": _alerte_fc(pts),
        "alertes_nuit": an.alertes_nuit(mesures, auj),
        "historique": [{"jour": p["jour"], "statut": p["statut"]} for p in pts[-7:]],
        # 14 derniers matins : VFC du jour, plage habituelle et moyenne glissante (mini-courbe de la tuile)
        "tendance": [{"jour": p["jour"], "vfc": p["vfc"], "bas": p.get("vfc_bas"), "haut": p.get("vfc_haut"),
                      "moy7": p.get("vfc_moy7"), "statut": p["statut"]} for p in pts[-14:]],
        "seances_restantes": [{"id": p.id, "titre": p.titre, "sport": p.sport, "duree_min": p.duree_min,
                               "rpe_cible": p.rpe_cible} for p in restantes],
        "suggestion_id": suggestion.id if suggestion else None,
        "conseil": conseil,
        "seance_faite_aujourdhui": faite_auj,
    }


# ---------------------------------------------------------------------------
# Records personnels
# ---------------------------------------------------------------------------

# « Dips 4x8 », « pompes 9 x 8 », « curl 3x12 @ 10 kg », « Développé 4×6 à 12,5 kg »
_RE_SERIES = re.compile(
    r"(?P<nom>[A-Za-zÀ-ÿ'’][A-Za-zÀ-ÿ'’ \-]{1,40}?)(?:\s*\([^)]{0,40}\))?\s*:?\s*(?P<s>\d{1,2})\s*[x×*]\s*(?P<r>\d{1,3})"
    r"(?:\s*(?:@|à|a|avec)?\s*(?P<kg>\d{1,3}(?:[.,]\d{1,2})?)\s*kg)?", re.I)
# « 12 tractions », « Retest 5,5 tractions », « max 30 pompes »
_RE_MAX = re.compile(r"(?:^|[\s,;.(])(?P<n>\d{1,3}(?:[.,]5)?)\s+(?P<nom>[A-Za-zÀ-ÿ'’\-]{4,30})", re.I)
# Résultats de test notés « Tractions pronation : 10 Dips : 22 » (le nombre suit le nom)
_RE_DEUX_POINTS = re.compile(
    r"(?P<nom>[A-Za-zÀ-ÿ'’][A-Za-zÀ-ÿ'’ \-]{1,40}?)\s*:\s*(?P<n>\d{1,3})"
    r"(?!\s*(?:[x×*\d.,:'′]|kg|s\b|sec|min|h\b|tours|rounds|séries|series|reps))", re.I)
_PAS_EXERCICE = {"emom", "amrap", "force", "min", "minutes", "secondes", "sec", "séries", "series", "tours",
                 "blocs", "km", "kg", "fois", "rounds", "reps", "répétitions", "repetitions", "jours", "semaines"}
_ALIAS = {"traction": "Tractions", "pompe": "Pompes", "dip": "Dips", "australienne": "Australiennes",
          "squat": "Squats", "fente": "Fentes", "bulgare": "Fentes bulgares", "curl": "Curl"}
_VARIANTES = {"supination", "sautés", "sautes", "sauté", "lestées", "lestés", "lestees", "diamant", "archer",
              "déclinées", "inclinées", "explosives", "pistol"}


def _nom_exercice(brut: str) -> Optional[str]:
    nom = re.sub(r"\(.*?\)", "", brut).strip(" -:'’").lower()
    nom = re.sub(r"^(retest|test|max|puis|et|then)\s+", "", nom).strip()
    mots = nom.split()
    if not mots or mots[0] in _PAS_EXERCICE or len(nom) < 3:
        return None
    for cle, joli in _ALIAS.items():
        if mots[0].startswith(cle):
            # Une variante (supination, sautés, lestées…) reste un exercice à part
            variante = [m for m in mots[1:] if m in _VARIANTES]
            return f"{joli} {' '.join(variante)}" if variante else joli
    return nom[:1].upper() + nom[1:]


def exercices_muscu(texte: str) -> list[dict]:
    """Séries lues dans un texte libre : [{nom, series, reps, kg}] (reps max seules : series=1)."""
    if not texte:
        return []
    out, pris = [], []
    for m in _RE_SERIES.finditer(texte):
        nom = _nom_exercice(m["nom"].split(",")[-1].split(".")[-1])
        if nom:
            kg = float(m["kg"].replace(",", ".")) if m["kg"] else None
            out.append({"nom": nom, "series": int(m["s"]), "reps": int(m["r"]), "kg": kg})
        pris.append(m.span())
    for m in _RE_DEUX_POINTS.finditer(texte):
        if any(a < m.end() and m.start() < b for a, b in pris):
            continue
        nom = _nom_exercice(re.split(r"[,.;]", m["nom"])[-1])
        if nom:
            out.append({"nom": nom, "series": 1, "reps": int(m["n"]), "kg": None, "max": True})
            pris.append(m.span())
    for m in _RE_MAX.finditer(texte):
        if any(a <= m.start("n") < b for a, b in pris):
            continue
        nom = _nom_exercice(m["nom"])
        if nom:
            out.append({"nom": nom, "series": 1, "reps": float(m["n"].replace(",", ".")), "kg": None, "max": True})
    return out


def _records_muscu(acts: list[Activite], lignes: Optional[list[dict]] = None) -> dict:
    """Records de muscu. `lignes` : séries de capacites_service.series_realisees (séances guidées,
    puis notes libres pour les autres jours)."""
    muscu = [a for a in acts if a.sport in ("muscu", "hiit")]
    par_jour = {a.debut.date(): a for a in muscu}
    par_ex: dict[str, list[dict]] = defaultdict(list)
    for x in lignes or []:
        # Un mot inconnu suivi d'un nombre dans une note (« Douleur : 3 ») n'est pas un exercice
        if x["source"] == "notes" and x["max"] and not x["groupes"]:
            continue
        a = par_jour.get(x["jour"])
        par_ex[x["nom"]].append({**x, "date": x["jour"].isoformat(), "activite_id": a.id if a else None})
    exercices = []
    for nom, toutes in par_ex.items():
        lignes_ex = [x for x in toutes if x["reps"]]
        tenues = [x for x in toutes if x["tenue_s"]]
        nb = len({x["date"] for x in toutes})
        if not lignes_ex and not tenues:
            continue
        # Exercice tenu (planche, gainage…) : le record est la durée, pas les répétitions
        cle = "reps" if lignes_ex else "tenue_s"
        valides = lignes_ex or tenues
        meilleur = max(valides, key=lambda x: (x[cle], x["kg"] or 0))
        volume = max(valides, key=lambda x: x["series"] * x[cle] * (x["kg"] or 1))
        charges = [x for x in lignes_ex if x["kg"]]
        rm = max(charges, key=lambda x: x["kg"] * (1 + min(x["reps"], 20) / 30)) if charges else None
        # Progression : chaque fois que la meilleure série a été battue
        progression, best = [], 0
        for x in valides:
            if x[cle] > best:
                best = x[cle]
                progression.append({"date": x["date"], "reps": x["reps"], "tenue_s": x["tenue_s"], "kg": x["kg"]})
        exercices.append({
            "nom": nom, "nb": nb, "derniere": toutes[-1]["date"],
            "meilleure_serie": {"reps": meilleur["reps"], "tenue_s": meilleur["tenue_s"], "kg": meilleur["kg"],
                                "date": meilleur["date"], "activite_id": meilleur["activite_id"]},
            "meilleur_volume": {"series": volume["series"], "reps": volume["reps"], "tenue_s": volume["tenue_s"],
                                "kg": volume["kg"], "total": round(volume["series"] * volume[cle]),
                                "date": volume["date"], "activite_id": volume["activite_id"]},
            "rm_estime": {"kg": round(rm["kg"] * (1 + min(rm["reps"], 20) / 30), 1), "date": rm["date"],
                          "activite_id": rm["activite_id"]} if rm else None,
            "progression": progression,
        })
    exercices.sort(key=lambda e: (-e["nb"], e["nom"]))

    semaines = defaultdict(int)
    for a in muscu:
        semaines[cs._lundi(a.debut.date())] += 1
    longue = max(muscu, key=lambda a: a.duree_sec or 0, default=None)
    sem = max(semaines.items(), key=lambda kv: (kv[1], kv[0]), default=None)
    return {
        "exercices": exercices,
        "nb_seances": len(muscu),
        "nb_notees": len({x["jour"] for x in lignes or []} & set(par_jour)),
        "plus_longue": {"duree_sec": longue.duree_sec, "duree_str": cs.fmt_duree(longue.duree_sec),
                        "date": longue.debut.date().isoformat(), "activite_id": longue.id, "titre": longue.titre}
        if longue and longue.duree_sec else None,
        "meilleure_semaine": {"semaine": sem[0].isoformat(), "seances": sem[1]} if sem else None,
    }


def _historique_records(acts: list[Activite]) -> dict[str, list[dict]]:
    """Pour chaque distance, la suite des records successifs (date, temps)."""
    hist: dict[str, list[dict]] = {}
    pied = sorted((a for a in acts if a.sport in cs.SPORTS_PIED), key=lambda a: a.debut)
    for label, d in an.EFFORTS:
        best, suite = None, []
        for a in pied:
            t = (cs._details_dict(a).get("efforts") or {}).get(label)
            if t and (best is None or t < best):
                best = t
                suite.append({"date": a.debut.date().isoformat(), "temps_sec": t, "temps_str": cs.fmt_duree(t),
                              "allure_str": cs.fmt_allure(t / (d / 1000)), "activite_id": a.id, "titre": a.titre})
        hist[label] = suite
    return hist


def _series(db: Session, user: Utilisateur, acts: list[Activite]) -> list[dict]:
    from capacites_service import series_realisees
    return series_realisees(db, user.id, acts, aujourdhui(user))


def records(db: Session, user: Utilisateur) -> dict:
    acts = (db.query(Activite).filter(Activite.utilisateur_id == user.id).order_by(Activite.debut).all())
    an.maj_efforts(db, user.id, acts)
    course = an._course(acts, aujourdhui(user))
    stats = cs.calculer_stats(acts)
    return {
        "course": {
            "distances": [l for l, _ in an.EFFORTS],
            "records": course["records"],
            "top": course["top"],
            "historique": _historique_records(acts),
            "evolution": course["evolution"],
        },
        "officiels": stats["records"]["distances"],
        "autres": stats["records"]["autres"],
        "muscu": _records_muscu(acts, _series(db, user, acts)),
    }


def records_recents(db: Session, user: Utilisateur, depuis: datetime) -> list[str]:
    """Records battus par les séances ajoutées depuis `depuis` (pour la notification)."""
    acts = (db.query(Activite).filter(Activite.utilisateur_id == user.id).order_by(Activite.debut).all())
    an.maj_efforts(db, user.id, acts)
    nouvelles = {a.id for a in acts if a.cree_le and a.cree_le >= depuis}
    if not nouvelles:
        return []
    msgs = []
    for label, suite in _historique_records(acts).items():
        if len(suite) >= 2 and suite[-1]["activite_id"] in nouvelles:
            gain = suite[-2]["temps_sec"] - suite[-1]["temps_sec"]
            msgs.append(f"{label} en {suite[-1]['temps_str']} (−{cs.fmt_duree(gain)})")
    for e in _records_muscu(acts, _series(db, user, acts))["exercices"]:
        prog = e["progression"]
        if len(prog) >= 2 and e["meilleure_serie"]["activite_id"] in nouvelles:
            cle, unite = ("reps", "répétitions") if prog[-1]["reps"] else ("tenue_s", "s")
            msgs.append(f"{e['nom']} : {prog[-1][cle]:g} {unite} (avant {prog[-2][cle]:g})")
    return msgs


# ---------------------------------------------------------------------------
# Notifications push
# ---------------------------------------------------------------------------

# Services push des navigateurs (Chrome/Android, Safari/iOS, Firefox, Edge) : le serveur ne contacte que ceux-là
_HOTES_PUSH = ("fcm.googleapis.com", "push.apple.com", "push.services.mozilla.com", "notify.windows.com")


def endpoint_push_autorise(endpoint: str) -> bool:
    try:
        u = urlparse(endpoint)
    except ValueError:
        return False
    hote = (u.hostname or "").lower()
    return (u.scheme == "https" and u.port in (None, 443) and not u.username and not u.password
            and any(hote == h or hote.endswith("." + h) for h in _HOTES_PUSH))


def envoyer(db: Session, user_id: int, titre: str, corps: str, url: str = "/", tag: str = "carnet",
            actions: Optional[list[tuple[str, str]]] = None) -> int:
    """Envoie une notification à tous les appareils abonnés. Retourne le nombre d'envois réussis.
    `actions` : boutons (chemin à ouvrir, libellé), affichés là où le système le permet (Android, ordinateur)."""
    import formulation
    if not formulation.compte_admin(user_id):
        titre, corps = formulation.neutre(titre), formulation.neutre(corps)
    charge = {"title": titre, "body": corps, "url": url, "tag": tag}
    if actions:
        charge["actions"] = [{"action": chemin, "title": libelle} for chemin, libelle in actions[:2]]
    if not push_configure():
        return 0
    n = 0
    for s in db.query(PushSubscription).filter(PushSubscription.utilisateur_id == user_id).all():
        if not endpoint_push_autorise(s.endpoint):
            _log.warning("Abonnement push vers un hôte non autorisé ignoré")
            continue
        try:
            webpush(subscription_info={"endpoint": s.endpoint, "keys": {"p256dh": s.p256dh, "auth": s.auth}},
                    data=json.dumps(charge),
                    vapid_private_key=_VAPID_PRIVEE, vapid_claims={"sub": f"mailto:{_VAPID_EMAIL}"
                                                                   if _VAPID_EMAIL and not _VAPID_EMAIL.startswith("mailto:")
                                                                   else _VAPID_EMAIL or "mailto:carnet@example.com"},
                    timeout=10)
            n += 1
        except WebPushException as e:
            code = getattr(getattr(e, "response", None), "status_code", None)
            if code in (404, 410):  # abonnement expiré (appli désinstallée, autorisation retirée)
                db.delete(s)
            else:
                _log.warning("Notification push refusée (%s)", code)
        except Exception:
            _log.exception("Envoi de notification push en échec")
    db.flush()
    return n


JOURS_SEMAINE = ["lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche"]


def rappel_poids_du(db: Session, user: Utilisateur) -> bool:
    """Jour de pesée choisi et aucun poids saisi depuis 6 jours."""
    jour = user.rappel_poids_jour if user.rappel_poids_jour is not None else 0
    if not 0 <= jour <= 6 or aujourdhui(user).weekday() != jour:
        return False
    return not db.query(PoidsUtilisateur.id).filter(
        PoidsUtilisateur.utilisateur_id == user.id,
        PoidsUtilisateur.enregistre_le >= datetime.utcnow() - timedelta(days=6)).first()


# Notifications réglables une par une (toutes actives par défaut)
NOTIFS = {
    "forme": ("Forme du matin", "Ton état du jour et le conseil pour la séance."),
    "seance": ("Séances de la semaine", "Ce qu'il reste à faire cette semaine, avec les zones à viser."),
    "bilan": ("Bilan de la semaine", "Le lundi matin : la semaine écoulée en quelques chiffres."),
    "fc_repos": ("FC de repos qui décroche", "Deux matins de suite à 5 battements ou plus au-dessus de ta normale."),
    "vfc": ("VFC en baisse", "Trois mesures d'affilée sous ta normale."),
    "nuit": ("Nuit inhabituelle", "Température, respiration ou FC nocturne qui sortent de tes habitudes."),
    "records": ("Records battus", "Dès qu'une séance bat un de tes records."),
}


def reglages_notifs(user: Utilisateur) -> dict[str, bool]:
    try:
        d = json.loads(user.notifs_reglages) if user.notifs_reglages else {}
    except ValueError:
        d = {}
    if not isinstance(d, dict):
        d = {}
    return {k: bool(d.get(k, True)) for k in NOTIFS}


def changer_reglage_notif(user: Utilisateur, cle: str, actif: bool) -> dict[str, bool]:
    r = reglages_notifs(user)
    r[cle] = bool(actif)
    user.notifs_reglages = json.dumps(r)
    return r


def _zone_texte(zones: dict, bas: int, haut: int) -> str:
    """« Z1–Z2, sous 150 bpm » : la zone à viser d'après les zones du moment."""
    nom = f"Z{bas}–Z{haut}"
    zb, zh = zones.get(bas), zones.get(haut)
    if not zb or not zh:
        return nom
    fmin, fmax = zb.get("fc_min"), zh.get("fc_max")
    if bas == 1 and fmax:
        return f"{nom}, sous {fmax + 1} bpm"
    if fmin and fmax:
        return f"{nom}, {fmin}–{fmax} bpm"
    if fmin:
        return f"{nom}, au-dessus de {fmin} bpm"
    return nom


def seances_semaine_texte(db: Session, user: Utilisateur, auj: Optional[date] = None) -> Optional[tuple[str, str]]:
    """(titre, corps) de la notification des séances qu'il reste à faire cette semaine, ou None.
    Pas de « séance du jour » : le jour écrit dans le plan ne compte pas, l'athlète choisit quand les faire."""
    auj = auj or aujourdhui(user)
    lundi = auj - timedelta(days=auj.weekday())
    prevues = [p for p in (db.query(SeancePrevue)
               .filter(SeancePrevue.utilisateur_id == user.id, SeancePrevue.jour >= lundi,
                       SeancePrevue.jour <= lundi + timedelta(days=6), SeancePrevue.activite_id.is_(None))
               .order_by(SeancePrevue.jour, SeancePrevue.ordre, SeancePrevue.id).all())
               if cs.statut_prevue(p, auj) == "a_venir"]
    if not prevues:
        return None
    endurance = [p for p in prevues if p.sport in cs.SPORTS_PIED or p.sport == "velo"]
    zones = {}
    if endurance:
        try:
            import zones_service
            zones = {z["zone"]: z for z in zones_service.zones_actuelles(db, user).get("zones") or []}
        except Exception:
            zones = {}
    lignes = []
    for p in prevues:
        duree = f"{p.duree_min} min" if p.duree_min else None
        cible = None
        if p in endurance:
            i = _intensite(p)
            cible = (_zone_texte(zones, 1, 2) if i <= 3 else _zone_texte(zones, 2, 3) if i < 7
                     else _zone_texte(zones, 4, 5) + " sur les efforts")
        lignes.append(" · ".join(x for x in [p.titre, duree, cible] if x))
    titre = f"{len(prevues)} séance{'s' if len(prevues) > 1 else ''} à faire cette semaine"
    return titre, "\n".join(lignes)


def bilan_semaine_texte(db: Session, user: Utilisateur, auj: Optional[date] = None) -> Optional[tuple[str, str, str]]:
    """Le lundi : (titre, corps, lien) du bilan de la semaine écoulée, ou None un autre jour ou sans séance."""
    auj = auj or aujourdhui(user)
    if auj.weekday() != 0:
        return None
    lundi = auj - timedelta(days=7)
    acts = (db.query(Activite)
            .filter(Activite.utilisateur_id == user.id,
                    Activite.debut >= datetime.combine(lundi - timedelta(days=7), datetime.min.time()),
                    Activite.debut < datetime.combine(auj, datetime.min.time())).all())
    sem = [a for a in acts if a.debut.date() >= lundi]
    avant = [a for a in acts if a.debut.date() < lundi]
    if not sem:
        return None
    minutes = round(sum(a.duree_sec or 0 for a in sem) / 60)
    km = sum(a.distance_km or 0 for a in sem if a.sport in cs.SPORTS_PIED)
    charge, charge_avant = sum(cs.charge(a) for a in sem), sum(cs.charge(a) for a in avant)
    parts = [f"{len(sem)} séance{'s' if len(sem) > 1 else ''}", f"{minutes // 60} h {minutes % 60:02d}"]
    if km >= 1:
        parts.append(f"{km:.0f} km à pied")
    if charge_avant:
        ecart = round((charge / charge_avant - 1) * 100)
        parts.append(f"charge {'+' if ecart >= 0 else '−'}{abs(ecart)} % par rapport à la semaine d'avant")
    prevues = (db.query(SeancePrevue)
               .filter(SeancePrevue.utilisateur_id == user.id, SeancePrevue.jour >= lundi, SeancePrevue.jour < auj).all())
    if prevues:
        faites = sum(1 for p in prevues if p.activite_id)
        parts.append(f"{faites}/{len(prevues)} séances du plan faites")
    return "Bilan de la semaine", ", ".join(parts) + ".", f"/bilan?vue=semaine&ref={lundi.isoformat()}"


def notifications_matin(db: Session, user: Utilisateur, depuis: Optional[datetime] = None) -> dict:
    """Après la synchro du matin : forme du jour, séance prévue, alertes (VFC, FC de repos, nuit), records,
    bilan de la semaine le lundi. Chaque type se coupe dans le Profil."""
    if not push_configure() or not db.query(PushSubscription.id).filter(
            PushSubscription.utilisateur_id == user.id).first():
        return {"envoyees": 0}
    actif = reglages_notifs(user)
    envoyees = 0
    f = forme_du_jour(db, user)
    if actif["forme"] and (f["seances_restantes"] or f["label"]):
        titre = f"Forme du matin : {f['label']}" if f["label"] else "Ta semaine d'entraînement"
        n = len(f["seances_restantes"])
        reste = f"{n} séance{'s' if n > 1 else ''} à faire cette semaine." if n else "Plan de la semaine bouclé."
        corps = " ".join(x for x in [f["conseil"], reste] if x)
        envoyees += envoyer(db, user.id, titre, corps, "/", "forme",
                            actions=[("/plan", "Voir le plan"), ("/analyses", "Mes analyses")])
    if actif["seance"]:
        seance = seances_semaine_texte(db, user)
        if seance:
            envoyees += envoyer(db, user.id, seance[0], seance[1], "/plan?guidee=1", "seance",
                                actions=[("/plan?guidee=1", "Ouvrir la séance"), ("/carnet?nouvelle=1", "Noter une séance")])
    if actif["vfc"] and f["vfc_basse_jours"] >= ALERTE_VFC_JOURS:
        envoyees += envoyer(db, user.id, "VFC en baisse",
                            f"Ta VFC est sous ta normale depuis {f['vfc_basse_jours']} mesures d'affilée : "
                            "fatigue, stress ou maladie qui couve.", "/stats", "vfc")
    if actif["fc_repos"] and f["fc_haute_jours"] >= ALERTE_FC_JOURS and f["fc_ecart"] is not None:
        envoyees += envoyer(db, user.id, "FC de repos en hausse",
                            f"{f['fc_repos']:g} bpm ce matin, soit +{f['fc_ecart']} par rapport à ta normale, "
                            f"pour le {f['fc_haute_jours']}ᵉ matin de suite : fatigue, chaleur, alcool ou maladie "
                            "qui couve. Garde la séance facile aujourd'hui.", "/stats", "fc_repos")
    nuit = f["alertes_nuit"]
    if actif["nuit"] and nuit and nuit["alerte"]:
        details = ", ".join(f"{s['label']} {s['valeur']:g}{s['unite']} (normale {s['ref']:g})"
                            for s in nuit["signaux"] if s["alerte"] and s["ref"] is not None)
        envoyees += envoyer(db, user.id, "Nuit inhabituelle",
                            f"{nuit['message']}." + (f" {details}." if details else ""), "/", "nuit")
    recs = records_recents(db, user, depuis or datetime.utcnow() - timedelta(hours=26)) if actif["records"] else []
    if recs:
        envoyees += envoyer(db, user.id, "Nouveau record 🎉" if len(recs) == 1 else f"{len(recs)} nouveaux records 🎉",
                            " · ".join(recs), "/records", "record")
    if actif["bilan"]:
        bilan = bilan_semaine_texte(db, user)
        if bilan:
            envoyees += envoyer(db, user.id, bilan[0], bilan[1], bilan[2], "bilan")
    poids = rappel_poids_du(db, user)
    if poids:
        envoyees += envoyer(db, user.id, "Pense à te peser ⚖️",
                            "Pèse-toi ce matin, à jeun, et note ton poids dans le carnet : "
                            "il sert au suivi poids / efficacité des Analyses.", "/profil?poids=1", "poids")
    return {"envoyees": envoyees, "statut": f["statut"], "records": len(recs), "rappel_poids": poids}
