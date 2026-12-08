"""
« Mon Carnet <année> » : le récap de l'année, raconté en stories.

Celui de l'année s'ouvre le 1er décembre. Une fois ouvert, il reste consultable sans limite de temps :
chaque année garde le sien, pour pouvoir les comparer d'une année à l'autre. Seule l'annonce à
l'ouverture de l'application concerne le dernier en date.
Chaque page n'est renvoyée que si les données existent : sans renfo pas de page Renfo ni Muscles,
sans nuit mesurée pas de page Nuits, etc.
Que des constats : ni jugement, ni conseil.
"""
from __future__ import annotations

import json
import os
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta
from statistics import mean
from typing import Optional

from sqlalchemy import extract, func
from sqlalchemy.orm import Session

import analyses_service as an
import bilan_service as bs
import capacites_service as cap
import carnet_service as cs
import suivi_service as sv
from models import Activite, MesureSante, Objectif, SeancePrevue, TraceGPS, Utilisateur

OUVERTURE = (12, 1)       # mois, jour : le récap de l'année s'ouvre le 1er décembre
PREMIERE_ANNEE = 2026     # pas de récap pour les années d'avant la fonction
SEANCES_MIN = 5           # en dessous, il n'y a rien à raconter
EVEREST_M = 8849
NUITS_MIN = 5

A_PIED = ("course", "trail", "randonnee", "marche")
ORDRE_MUSCLES = ["dos", "biceps", "pectoraux", "epaules", "triceps", "abdos", "quadriceps", "fessiers",
                 "ischios", "mollets", "avant-bras", "lombaires"]
TIRAGE, POUSSEE, JAMBES = ["dos", "biceps"], ["pectoraux", "triceps", "epaules"], ["quadriceps", "fessiers"]
GROUPES_TYPE = {"tirage": TIRAGE, "poussee": POUSSEE, "jambes": JAMBES, "haut": TIRAGE + POUSSEE,
                "entier": TIRAGE + POUSSEE + JAMBES + ["abdos"]}
LIBELLES_TYPE = {"tirage": "tirage", "poussee": "poussée", "jambes": "jambes", "haut": "haut du corps",
                 "entier": "corps entier"}


# ---------------------------------------------------------------------------
# Disponibilité et état « vu »
# ---------------------------------------------------------------------------

def _force() -> bool:
    """Ouverture forcée, réservée aux essais en local (jamais définie en production)."""
    return os.environ.get("RECAP_OUVERT") == "1"


def annee_du_recap(auj: date) -> int:
    """Dernière année racontée à cette date : l'année en cours dès le 1er décembre, la précédente avant."""
    return auj.year if (auj.month, auj.day) >= OUVERTURE or _force() else auj.year - 1


def vus(user: Utilisateur) -> list[int]:
    try:
        v = json.loads(user.recaps_vus) if user.recaps_vus else []
    except ValueError:
        v = []
    return [a for a in v if isinstance(a, int)] if isinstance(v, list) else []


def marquer_vu(user: Utilisateur, annee: int) -> None:
    deja = vus(user)
    if annee not in deja:
        user.recaps_vus = json.dumps(sorted(deja + [annee]))


def annees_disponibles(db: Session, user: Utilisateur) -> list[int]:
    """Années qui ont leur récap, la plus récente d'abord : ouvertes (depuis leur 1er décembre) et assez
    remplies pour être racontées. Une année ouverte le reste : rien ne la referme."""
    derniere = annee_du_recap(sv.aujourdhui(user))
    if derniere < PREMIERE_ANNEE:
        return []
    an_ = extract("year", Activite.debut)
    lignes = (db.query(an_, func.count(Activite.id))
              .filter(Activite.utilisateur_id == user.id, Activite.debut >= datetime(PREMIERE_ANNEE, 1, 1),
                      Activite.debut < datetime(derniere + 1, 1, 1))
              .group_by(an_).all())
    return sorted((int(a) for a, nb in lignes if a is not None and nb >= SEANCES_MIN), reverse=True)


def etat(db: Session, user: Utilisateur) -> dict:
    """Léger, appelé à chaque ouverture de l'application. « annee », « disponible » et « vu » décrivent le
    dernier récap (celui que l'annonce propose) ; « annees » liste tous ceux qui restent consultables."""
    annee = annee_du_recap(sv.aujourdhui(user))
    annees = annees_disponibles(db, user)
    return {"annee": annee, "disponible": annee in annees, "vu": annee in vus(user), "annees": annees}


# ---------------------------------------------------------------------------
# Ce que le Profil ne garde pas : la VMA du test de chaque année
# ---------------------------------------------------------------------------
# Le Profil ne retient que le dernier test. Sans mémoire, le récap d'une année perdrait sa VMA dès qu'un test
# de l'année suivante la remplace : il ne serait plus le même à la relecture.

def _memo(user: Utilisateur) -> dict:
    try:
        m = json.loads(user.recaps_memo) if user.recaps_memo else {}
    except ValueError:
        m = {}
    return m if isinstance(m, dict) else {}


def memoriser_vma(user: Utilisateur) -> None:
    """Retient la VMA du test saisie dans le Profil, rangée à l'année du test."""
    kmh, le = user.vma_test_kmh, user.vma_test_le
    if not kmh or not le or le.year < PREMIERE_ANNEE:
        return
    memo = _memo(user)
    de_l_annee = memo.get(str(le.year)) if isinstance(memo.get(str(le.year)), dict) else {}
    vma = {"kmh": kmh, "date": le.isoformat()}
    if de_l_annee.get("vma") != vma:
        memo[str(le.year)] = {**de_l_annee, "vma": vma}
        user.recaps_memo = json.dumps(memo, sort_keys=True)


def oublier_vma(user: Utilisateur) -> None:
    """Valeur retirée du Profil (saisie par erreur) : elle quitte aussi le récap de son année."""
    if not user.vma_test_le:
        return
    memo = _memo(user)
    de_l_annee = memo.get(str(user.vma_test_le.year))
    if isinstance(de_l_annee, dict) and de_l_annee.pop("vma", None) is not None:
        reste = {a: v for a, v in memo.items() if v}
        user.recaps_memo = json.dumps(reste, sort_keys=True) if reste else None


def _vma_annee(user: Utilisateur, annee: int, fin: date) -> Optional[dict]:
    kmh, le = user.vma_test_kmh, user.vma_test_le
    if kmh and le and le.year == annee:
        return {"kmh": kmh, "date": le.isoformat()} if le <= fin else None
    de_l_annee = _memo(user).get(str(annee))
    v = de_l_annee.get("vma") if isinstance(de_l_annee, dict) else None
    if isinstance(v, dict) and _valide(v.get("kmh")) and isinstance(v.get("date"), str):
        return {"kmh": v["kmh"], "date": v["date"]}
    return None


# ---------------------------------------------------------------------------
# Pages
# ---------------------------------------------------------------------------

def _valide(n) -> float:
    return float(n) if isinstance(n, (int, float)) and not isinstance(n, bool) and n > 0 else 0.0


def _type_titre(titre: Optional[str]) -> Optional[str]:
    """Type d'une séance de renfo d'après son titre (« Pull », « Push », « Full body »…)."""
    p = cap._plat(titre or "")
    if "pull" in p or "tirage" in p:
        return "tirage"
    if "push" in p or "poussee" in p:
        return "poussee"
    if "legs" in p or "bas du corps" in p or "jambes" in p:
        return "jambes"
    if "full body" in p or "corps entier" in p or "amrap" in p or "test" in p:
        return "entier"
    if "haut du corps" in p:
        return "haut"
    return None


def _mois(acts: list[Activite]) -> list[dict]:
    mois = [{"nb": 0, "duree_sec": 0, "km": 0.0, "dplus_m": 0} for _ in range(12)]
    for a in acts:
        m = mois[a.debut.month - 1]
        m["nb"] += 1
        m["duree_sec"] += a.duree_sec or 0
        m["km"] += a.distance_km or 0
        m["dplus_m"] += a.dplus_m or 0
    for m in mois:
        m["km"] = round(m["km"], 1)
    return mois


def _calendrier(acts: list[Activite]) -> dict:
    par_jour: dict[date, int] = defaultdict(int)
    par_semaine_jour = [0] * 7
    heures: Counter = Counter()
    for a in acts:
        par_jour[a.debut.date()] += a.duree_sec or 0
        par_semaine_jour[a.debut.weekday()] += a.duree_sec or 0
        heures[a.debut.hour] += 1
    serie, fin = bs._plus_longue_serie(set(par_jour))
    prefere = Counter(j.weekday() for j in par_jour).most_common(1)
    charge = max(range(7), key=lambda i: par_semaine_jour[i])
    creneau = heures.most_common(1)
    return {
        "jours": sorted([j.isoformat(), round(s / 60)] for j, s in par_jour.items()),
        "serie": {"jours": serie, "debut": (fin - timedelta(days=serie - 1)).isoformat(), "fin": fin.isoformat()}
        if fin and serie >= 2 else None,
        "jour_prefere": bs.JOURS[prefere[0][0]] if prefere else None,
        "jour_charge": {"nom": bs.JOURS[charge], "duree_sec": par_semaine_jour[charge]}
        if par_semaine_jour[charge] else None,
        "creneau": {"heure": creneau[0][0], "nb": creneau[0][1]} if creneau else None,
    }


def _temps_fort(acts: list[Activite], mois: list[dict], en_cours: bool, fin: date) -> Optional[dict]:
    actifs = [i for i in range(12) if mois[i]["nb"]]
    if not actifs:
        return None
    classes = sorted(actifs, key=lambda i: (-mois[i]["duree_sec"], -mois[i]["km"]))
    # Mois le plus léger : parmi les mois entièrement écoulés depuis le premier mois actif
    dernier = fin.month - 2 if en_cours and fin < date(fin.year, 12, 31) else 11
    complets = [i for i in range(actifs[0], dernier + 1) if i != classes[0]]
    leger = min(complets, key=lambda i: mois[i]["duree_sec"]) if len(complets) >= 2 else None
    semaines: dict[date, dict] = {}
    for a in acts:
        s = semaines.setdefault(cs._lundi(a.debut.date()), {"duree_sec": 0, "km": 0.0, "nb": 0})
        s["duree_sec"] += a.duree_sec or 0
        s["km"] += a.distance_km or 0
        s["nb"] += 1
    lundi, top = max(semaines.items(), key=lambda kv: kv[1]["duree_sec"])
    return {
        "mois": classes[0],
        "deuxieme": classes[1] if len(classes) > 1 else None,
        "leger": leger,
        "semaine": {"debut": lundi.isoformat(), "fin": (lundi + timedelta(days=6)).isoformat(),
                    "duree_sec": top["duree_sec"], "km": round(top["km"], 1), "nb": top["nb"]}
        if top["duree_sec"] else None,
    }


def _sports(acts: list[Activite]) -> list[dict]:
    sports: dict[str, dict] = {}
    for a in acts:
        s = sports.setdefault(a.sport, {"sport": a.sport, "label": cs.SPORTS.get(a.sport, cs.SPORTS["autre"])["label"],
                                        "nb": 0, "duree_sec": 0, "km": 0.0, "dplus_m": 0, "nb_dplus": 0})
        s["nb"] += 1
        s["duree_sec"] += a.duree_sec or 0
        s["km"] += a.distance_km or 0
        s["dplus_m"] += a.dplus_m or 0
        s["nb_dplus"] += 1 if a.dplus_m else 0
    for s in sports.values():
        s["km"] = round(s["km"], 1)
    return sorted(sports.values(), key=lambda s: (-s["duree_sec"], -s["nb"]))


def _marquantes(acts: list[Activite], tous: list[Activite], fin: date) -> list[dict]:
    """Jusqu'à quatre sorties différentes ; « record_carnet » quand c'est aussi le maximum de tout le carnet."""
    passe = [a for a in tous if a.debut.date() <= fin]
    criteres = [
        ("pied", "La plus longue à pied", lambda a: a.distance_km if a.sport in A_PIED else None),
        ("duree", "La plus longue en durée", lambda a: a.duree_sec),
        ("dplus", "Le plus gros dénivelé", lambda a: a.dplus_m),
        ("velo", "La plus longue à vélo", lambda a: a.distance_km if a.sport == "velo" else None),
    ]
    res, prises = [], set()
    for cle, libelle, valeur in criteres:
        candidats = sorted((a for a in acts if valeur(a)), key=lambda a: -valeur(a))
        libre = next((a for a in candidats if a.id not in prises), None)
        if not libre:
            continue
        prises.add(libre.id)
        record = libre is candidats[0] and valeur(libre) >= max(valeur(a) or 0 for a in passe)
        res.append({"cle": cle, "libelle": libelle, "record_carnet": record, **bs._breve(libre)})
    return res


def _records(db: Session, user: Utilisateur, acts: list[Activite], tous: list[Activite], annee: int, fin: date) -> dict:
    vma = _vma_annee(user, annee, fin)
    objectifs = [
        {"titre": o.titre, "date": o.date_cible.isoformat() if o.date_cible else None, "temps_sec": o.resultat_temps_sec}
        for o in db.query(Objectif).filter(Objectif.utilisateur_id == user.id, Objectif.statut == "atteint")
        if o.date_cible and o.date_cible.year == annee and o.date_cible <= fin
    ]
    ordre = [label for label, _ in an.EFFORTS]
    liste = sorted(bs._records(tous, annee), key=lambda r: ordre.index(r["label"]) if r["label"] in ordre else 99)
    return {
        "liste": liste,
        "vma": vma,
        "competitions": [bs._breve(a) for a in acts if a.est_competition],
        "objectifs": objectifs,
    }


def _renfo(muscu: list[Activite], fin: date) -> Optional[dict]:
    if not muscu:
        return None
    par_mois = [0] * 12
    types: Counter = Counter()
    for a in muscu:
        par_mois[a.debut.month - 1] += 1
        t = _type_titre(a.titre)
        if t:
            types[t] += 1
    premiere = muscu[0].debut.date()
    duree = sum(a.duree_sec or 0 for a in muscu)
    chronos = [a.duree_sec for a in muscu if a.duree_sec]
    semaines = max(1.0, ((fin - premiere).days + 1) / 7)
    top = max(range(12), key=lambda i: par_mois[i])
    return {
        "nb": len(muscu),
        "duree_sec": duree,
        "premiere": premiere.isoformat(),
        "par_mois": par_mois,
        "mois_top": {"index": top, "nb": par_mois[top]},
        "duree_moy_sec": round(mean(chronos)) if chronos else None,
        "par_semaine": round(len(muscu) / semaines, 1),
        "types": [{"cle": t, "libelle": LIBELLES_TYPE[t], "nb": n} for t, n in types.most_common()],
    }


def _muscles(db: Session, user: Utilisateur, muscu: list[Activite]) -> Optional[dict]:
    """Séances où chaque muscle a travaillé. Séance guidée : séries réellement faites, exercice par exercice
    (muscle principal 1, secondaires 0,5). Sinon : déduit du type de séance lu dans son titre."""
    if not muscu:
        return None
    guidees: dict[int, list[dict]] = defaultdict(list)
    for p in db.query(SeancePrevue).filter(SeancePrevue.utilisateur_id == user.id, SeancePrevue.activite_id.isnot(None),
                                           SeancePrevue.deroule.isnot(None)):
        d = cs.lire_deroule(p)
        if d:
            guidees[p.activite_id].append(d)

    seances: Counter = Counter()
    series: Counter = Counter()
    comptees = deduites = 0
    premiere_guidee: Optional[date] = None
    for a in muscu:
        groupes: set[str] = set()
        for d in guidees.get(a.id, []):
            for e in d.get("exercices") or []:
                n = _valide(e.get("series_faites")) if isinstance(e, dict) and not e.get("passe") else 0
                if not n:
                    continue
                for muscle, poids in cap.identifier(str(e.get("nom") or ""))[1].items():
                    series[muscle] += n * poids
                    groupes.add(muscle)
        if groupes:
            comptees += 1
            premiere_guidee = min(premiere_guidee or a.debut.date(), a.debut.date())
        else:
            groupes = set(GROUPES_TYPE.get(_type_titre(a.titre) or "", ()))
            p = cap._plat(a.titre or "")
            if "gainage" in p or "core" in p or "abdo" in p:
                groupes.add("abdos")
            deduites += 1 if groupes else 0
        for muscle in groupes:
            seances[muscle] += 1
    if not seances:
        return None
    top = max(seances.values())
    rang = lambda m: ORDRE_MUSCLES.index(m) if m in ORDRE_MUSCLES else 99
    return {
        "total": len(muscu),
        "muscles": [{"muscle": m, "seances": n, "series": round(series.get(m, 0)),
                     "palier": 3 if n >= 0.7 * top else 2 if n >= 0.25 * top else 1}
                    for m, n in sorted(seances.items(), key=lambda kv: (-kv[1], rang(kv[0])))],
        "comptees": comptees,
        "deduites": deduites,
        "series_depuis": premiere_guidee.isoformat() if premiere_guidee else None,
    }


def _mesures(db: Session, user: Utilisateur, types: tuple, debut: date, fin: date) -> dict[str, dict[date, float]]:
    res: dict[str, dict[date, float]] = defaultdict(dict)
    for m in db.query(MesureSante).filter(MesureSante.utilisateur_id == user.id, MesureSante.type.in_(types),
                                          MesureSante.jour >= debut, MesureSante.jour <= fin):
        if m.valeur is not None:
            res[m.type][m.jour] = m.valeur
    return res


def _nuits(db: Session, user: Utilisateur, debut: date, fin: date) -> Optional[dict]:
    m = _mesures(db, user, ("sommeil", "sommeil_profond", "sommeil_leger", "sommeil_paradoxal", "coucher", "lever"),
                 debut, fin)
    nuits = {j: v for j, v in m["sommeil"].items() if v > 0}
    if len(nuits) < NUITS_MIN:
        return None
    moy = lambda cle: round(mean(m[cle].values()), 2) if len(m[cle]) >= NUITS_MIN else None
    semaines: dict[date, list[float]] = defaultdict(list)
    for j, v in nuits.items():
        semaines[cs._lundi(j)].append(v)
    longue = max(nuits.items(), key=lambda kv: kv[1])
    premiere = min(nuits)
    coucher = moy("coucher")
    return {
        "nb": len(nuits),
        "moyenne_h": round(mean(nuits.values()), 2),
        "phases": {"profond": moy("sommeil_profond"), "leger": moy("sommeil_leger"), "paradoxal": moy("sommeil_paradoxal")},
        "semaines": [{"debut": s.isoformat(), "h": round(mean(v), 2)} for s, v in sorted(semaines.items()) if len(v) >= 2],
        "coucher_h": round(coucher % 24, 2) if coucher is not None else None,  # après minuit = 24 + heure
        "lever_h": moy("lever"),
        "plus_longue": {"h": round(longue[1], 2), "jour": longue[0].isoformat()},
        "depuis": premiere.isoformat(),
        "partiel": (premiere - debut).days > 31,
    }


def _coeur(db: Session, user: Utilisateur, acts: list[Activite], debut: date, fin: date) -> Optional[dict]:
    zones = [0.0] * 5
    for a in acts:
        z = cs._details_dict(a).get("zones_fc")
        if isinstance(z, list) and len(z) == 5:
            for i, q in enumerate(z):
                zones[i] += _valide(q.get("min_passees")) if isinstance(q, dict) else 0
    m = _mesures(db, user, ("fc_repos", "pas"), debut, fin)
    repos, pas = m["fc_repos"], {j: v for j, v in m["pas"].items() if v > 0}
    res: dict = {"zones_min": [round(z) for z in zones] if sum(zones) >= 60 else None, "fc_repos": None, "pas": None}
    if len(repos) >= NUITS_MIN:
        basse = min(repos.items(), key=lambda kv: kv[1])
        res["fc_repos"] = {"moyenne": round(mean(repos.values())), "min": round(basse[1]), "jour_min": basse[0].isoformat()}
    if len(pas) >= NUITS_MIN:
        record = max(pas.items(), key=lambda kv: kv[1])
        res["pas"] = {"total": round(sum(pas.values())), "par_jour": round(mean(pas.values())), "jours": len(pas),
                      "record": round(record[1]), "jour_record": record[0].isoformat()}
    return res if any(res.values()) else None


def recap(db: Session, user: Utilisateur, annee: Optional[int] = None) -> Optional[dict]:
    """Toutes les pages du récap d'une année (le dernier en date par défaut), ou None s'il n'existe pas."""
    e = etat(db, user)
    annee = e["annee"] if annee is None else annee
    if annee not in e["annees"]:
        return None
    memoriser_vma(user)
    tous = db.query(Activite).filter(Activite.utilisateur_id == user.id).order_by(Activite.debut).all()
    an.maj_efforts(db, user.id, tous)
    acts = [a for a in tous if a.debut.year == annee]
    auj = sv.aujourdhui(user)
    en_cours = annee == auj.year
    debut, fin = date(annee, 1, 1), (auj if en_cours else date(annee, 12, 31))

    mois = _mois(acts)
    cal = _calendrier(acts)
    sports = _sports(acts)
    duree = sum(a.duree_sec or 0 for a in acts)
    dplus = sum(a.dplus_m or 0 for a in acts)
    lundis = {cs._lundi(debut + timedelta(days=i)) for i in range((fin - debut).days + 1)}
    muscu = [a for a in acts if a.sport == "muscu"]
    nb_traces = (db.query(func.count(TraceGPS.id))
                 .filter(TraceGPS.utilisateur_id == user.id, TraceGPS.debut >= datetime(annee, 1, 1),
                         TraceGPS.debut < datetime(annee + 1, 1, 1)).scalar() or 0)
    grimpeurs = sorted((s for s in sports if s["dplus_m"]), key=lambda s: -s["dplus_m"])[:3]

    return {
        "annee": annee,
        "disponible": True,
        "vu": annee in vus(user),
        "annees": e["annees"],
        "du": debut.isoformat(),
        "au": fin.isoformat(),
        "en_cours": en_cours,
        "totaux": {
            "nb": len(acts),
            "duree_sec": duree,
            "jours_entiers": round(duree / 86400),
            "km": round(sum(a.distance_km or 0 for a in acts), 1),
            "km_pied": round(sum(a.distance_km or 0 for a in acts if a.sport in A_PIED), 1),
            "dplus_m": dplus,
            "jours_actifs": len(cal["jours"]),
            "jours_ecoules": (fin - debut).days + 1,
            "nb_sports": len(sports),
            "semaines_actives": len({cs._lundi(a.debut.date()) for a in acts}),
            "semaines_ecoulees": len(lundis),
            "nb_traces": nb_traces,
        },
        "calendrier": cal,
        "mois": mois,
        "temps_fort": _temps_fort(acts, mois, en_cours, fin),
        "sports": sports,
        "denivele": {"total": dplus, "everest": round(dplus / EVEREST_M, 1),
                     "sports": [{"sport": s["sport"], "label": s["label"], "dplus_m": s["dplus_m"], "nb": s["nb_dplus"]}
                                for s in grimpeurs]} if dplus >= 500 else None,
        "marquantes": _marquantes(acts, tous, fin),
        "records": _records(db, user, acts, tous, annee, fin),
        "renfo": _renfo(muscu, fin),
        "muscles": _muscles(db, user, muscu),
        "nuits": _nuits(db, user, debut, fin),
        "coeur": _coeur(db, user, acts, debut, fin),
    }
