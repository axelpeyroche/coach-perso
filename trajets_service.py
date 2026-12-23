"""
Trajets du quotidien (vélotaf, marches) : kilomètres et temps passés, à part de l'entraînement.
La règle qui sépare un trajet d'une séance est celle du carnet (carnet_service.est_trajet).
"""
from collections import Counter
from datetime import date, timedelta

from sqlalchemy.orm import Session

import carnet_service as cs
from models import Activite, Utilisateur

SPORTS_TRAJET = ("velo", "marche")
JOURS = ("lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche")


def _bloc(l) -> dict:
    return {"nb": len(l), "km": round(sum(a.distance_km or 0 for a in l), 1), "duree_sec": int(sum(a.duree_sec or 0 for a in l))}


def _totaux(l) -> dict:
    return {**_bloc(l), "jours": len({a.debut.date() for a in l}),
            **{s: _bloc([a for a in l if a.sport == s]) for s in SPORTS_TRAJET}}


def _il_y_a_un_an(d: date) -> date:
    return d.replace(year=d.year - 1, day=28) if (d.month, d.day) == (2, 29) else d.replace(year=d.year - 1)


def synthese(db: Session, user: Utilisateur, auj: date, limite: int = 20) -> dict:
    A = Activite
    # Colonnes utiles seulement : les détails (tracés, courbes) pèsent lourd sur plusieurs années
    acts = (db.query(A.id, A.sport, A.titre, A.est_competition, A.debut, A.duree_sec, A.distance_km)
            .filter(A.utilisateur_id == user.id).order_by(A.debut.desc()).all())
    acts = [a for a in acts if a.debut and a.debut.date() <= auj]
    trajets = [a for a in acts if cs.est_trajet(a)]

    def entre(l, d0: date, d1: date):
        return [a for a in l if d0 <= a.debut.date() <= d1]

    annee = entre(trajets, date(auj.year, 1, 1), auj)
    an_dernier = entre(trajets, date(auj.year - 1, 1, 1), _il_y_a_un_an(auj))
    mois = []
    for i in range(11, -1, -1):
        y, m = divmod(auj.year * 12 + auj.month - 1 - i, 12)
        l = [a for a in trajets if (a.debut.year, a.debut.month) == (y, m + 1)]
        ligne = {"mois": f"{y}-{m + 1:02d}", "nb": len(l)}
        for s in SPORTS_TRAJET:
            b = _bloc([a for a in l if a.sport == s])
            ligne[f"km_{s}"], ligne[f"h_{s}"] = b["km"], round(b["duree_sec"] / 3600, 2)
        mois.append(ligne)

    temps_annee = sum(a.duree_sec or 0 for a in entre(acts, date(auj.year, 1, 1), auj))
    temps_trajets = sum(a.duree_sec or 0 for a in annee)
    par_jour = Counter(a.debut.weekday() for a in annee)
    ids = [a.id for a in trajets[:limite]]
    recents = db.query(A).filter(A.utilisateur_id == user.id, A.id.in_(ids)).order_by(A.debut.desc()).all() if ids else []
    return {
        "annee": auj.year,
        "totaux": {
            "semaine": _totaux(entre(trajets, auj - timedelta(days=auj.weekday()), auj)),
            "mois": _totaux(entre(trajets, auj.replace(day=1), auj)),
            "annee": _totaux(annee),
            "total": _totaux(trajets),
        },
        # Même période de l'an dernier : seulement s'il y a de quoi comparer
        "an_dernier": _bloc(an_dernier) if an_dernier else None,
        "mois": mois,
        "part_temps_pct": round(temps_trajets / temps_annee * 100) if temps_annee else None,
        "jour_prefere": JOURS[par_jour.most_common(1)[0][0]] if par_jour else None,
        "depuis": trajets[-1].debut.date().isoformat() if trajets else None,
        "recents": [cs.serialiser_activite(a) for a in recents],
    }
