"""
Compte rendu d'une course courue : résultat face au temps visé et à l'estimation, écart kilomètre par
kilomètre, comparaison des deux moitiés, météo et préparation des semaines d'avant.

Rien n'est stocké. L'estimation est recalculée avec les seules données antérieures à la course (séances,
tests, VMA saisie avant) : ce n'est pas forcément le chiffre affiché à l'époque, et le texte le dit.
Les constats décrivent ce qui s'est passé, sans conseil.
"""
from __future__ import annotations

import json
import logging
from bisect import bisect_left
from datetime import date, datetime, timedelta
from typing import Optional

from sqlalchemy.orm import Session

import carnet_service as cs
import decoupage as dc
from models import Activite, ItineraireFavori, MeteoActivite, Objectif, TraceGPS, Utilisateur

log = logging.getLogger(__name__)
SEMAINES_PREPA = 8
TOLERANCE_TRACE = 0.1       # tracé qui s'écarte de plus de 10 % de la séance (coupure GPS) : pas de déroulé
ECART_NOTABLE_ALLURE = 3     # s/km : en dessous, deux moitiés sont dites régulières


def _ms(sec: float) -> str:
    s = abs(round(sec))
    h, m, r = s // 3600, s % 3600 // 60, s % 60
    return f"{h} h {m:02d} min {r:02d}" if h else f"{m} min {r:02d}" if m else f"{r} s"


def _signe(sec: float) -> str:
    return ("+" if sec > 0 else "−" if sec < 0 else "") + _ms(sec)


def _km(x: float) -> str:
    return f"{x:.1f}".rstrip("0").rstrip(".").replace(".", ",")


def _allure(sec: float) -> str:
    return f"{int(round(sec)) // 60}:{int(round(sec)) % 60:02d}"


def _interpoler(xs: list, ys: list, x: float) -> float:
    if x <= xs[0]:
        return ys[0]
    if x >= xs[-1]:
        return ys[-1]
    i = bisect_left(xs, x)
    x0, x1 = xs[i - 1], xs[i]
    return ys[i] if x1 <= x0 else ys[i - 1] + (ys[i] - ys[i - 1]) * (x - x0) / (x1 - x0)


def courbe_prevue(temps_sec: float, passages: Optional[list]) -> tuple[list, list]:
    """Temps cumulé prévu en fonction de la part du parcours (0 → 1) : tableau d'allure du tracé lié,
    ramené au temps donné, sinon allure régulière."""
    if passages and passages[-1].get("cumul_sec") and passages[-1].get("km"):
        d, t = passages[-1]["km"], passages[-1]["cumul_sec"]
        return [0.0] + [p["km"] / d for p in passages], [0.0] + [p["cumul_sec"] * temps_sec / t for p in passages]
    return [0.0, 1.0], [0.0, float(temps_sec)]


def deroule(s: dc.Seance, sport: str, temps_ref: Optional[float], passages_ref: Optional[list]) -> Optional[dict]:
    """Déroulé réel : un passage par kilomètre (temps écoulé, arrêts compris), écart cumulé à la référence, moitiés."""
    total_m = s.dist[-1]
    if total_m < 1000:
        return None
    t0 = s.temps[0]
    prevu = courbe_prevue(temps_ref, passages_ref) if temps_ref else None
    lignes, avant = [], 0.0
    for p in s.splits(1.0):
        cumul = _interpoler(s.dist, s.temps, p["fin_km"] * 1000) - t0
        long_km = p["fin_km"] - p["debut_km"]
        l = {"km": round(p["fin_km"], 2), "longueur_km": round(long_km, 2), "sec": round(cumul - avant),
             "allure_sec_km": round((cumul - avant) / long_km) if long_km else None,
             "gap_sec_km": p.get("gap_sec_km"), "fc": p.get("fc"), "dplus_m": p.get("dplus_m"),
             "dmoins_m": p.get("dmoins_m"), "cumul_sec": round(cumul), "partiel": bool(p.get("partiel"))}
        if prevu:
            l["ecart_sec"] = round(cumul - _interpoler(*prevu, p["fin_km"] * 1000 / total_m))
        lignes.append(l)
        avant = cumul
    if not lignes:
        return None

    def moitie(a_m: float, b_m: float) -> dict:
        i, j = bisect_left(s.dist, a_m), min(bisect_left(s.dist, b_m), s.n - 1)
        b = s.bilan(i, j) or {}
        sec = _interpoler(s.dist, s.temps, b_m) - _interpoler(s.dist, s.temps, a_m)
        return {"km": round((b_m - a_m) / 1000, 2), "sec": round(sec), "allure_sec_km": round(sec / ((b_m - a_m) / 1000)),
                "gap_sec_km": b.get("gap_sec_km"), "fc": b.get("fc"), "dplus_m": b.get("dplus_m")}

    pleins = [x for x in lignes if not x["partiel"] and x["allure_sec_km"]]
    return {"passages": lignes, "distance_km": round(total_m / 1000, 2),
            "moities": [moitie(0, total_m / 2), moitie(total_m / 2, total_m)],
            "plus_rapide": min(pleins, key=lambda x: x["allure_sec_km"])["km"] if len(pleins) >= 3 else None,
            "plus_lent": max(pleins, key=lambda x: x["allure_sec_km"])["km"] if len(pleins) >= 3 else None,
            "tiers": _tiers(s, prevu, total_m) if prevu and total_m >= 5000 else None}


def trace_coherente(s: dc.Seance, distance_km: Optional[float], duree_sec: Optional[int]) -> bool:
    """Le tracé couvre-t-il bien la course ? Sinon les écarts par kilomètre seraient faux."""
    d, t = s.dist[-1] / 1000, s.temps[-1] - s.temps[0]
    return ((not distance_km or abs(d - distance_km) <= TOLERANCE_TRACE * distance_km)
            and (not duree_sec or abs(t - duree_sec) <= TOLERANCE_TRACE * duree_sec))


def _tiers(s: dc.Seance, prevu: tuple, total_m: float) -> list[dict]:
    """Où l'écart à la référence s'est formé : part prise dans chaque tiers du parcours."""
    out, avant = [], 0.0
    for k in range(1, 4):
        ecart = _interpoler(s.dist, s.temps, total_m * k / 3) - s.temps[0] - _interpoler(*prevu, k / 3)
        out.append({"debut_km": round(total_m * (k - 1) / 3000, 1), "fin_km": round(total_m * k / 3000, 1),
                    "ecart_sec": round(ecart - avant)})
        avant = ecart
    return out


def preparation_avant(acts: list[Activite], jour: date) -> dict:
    """Volume à pied des semaines qui précèdent la course (7 jours glissants, la dernière finit la veille)."""
    semaines = []
    for k in range(SEMAINES_PREPA, 0, -1):
        d, f = jour - timedelta(days=7 * k), jour - timedelta(days=7 * (k - 1) + 1)
        sel = [a for a in acts if d <= a.debut.date() <= f]
        pied = [a for a in sel if a.sport in cs.SPORTS_PIED and not cs.est_trajet(a)]
        semaines.append({"debut": d.isoformat(), "fin": f.isoformat(), "j": -7 * k,
                         "km": round(sum(a.distance_km or 0 for a in pied), 1), "seances": len(pied),
                         "dplus_m": round(sum(a.dplus_m or 0 for a in pied)),
                         "plus_longue_km": round(max((a.distance_km or 0 for a in pied), default=0), 1),
                         "charge": round(sum(cs.charge(a) for a in sel))})
    km = [x["km"] for x in semaines]
    return {"semaines": semaines, "km_moyen": round(sum(km) / len(km), 1), "km_total": round(sum(km), 1),
            "seances": sum(x["seances"] for x in semaines),
            "plus_longue_km": max(x["plus_longue_km"] for x in semaines),
            "derniere_vs_moyenne_pct": (round(100 * km[-1] / (sum(km[:-1]) / (len(km) - 1)) - 100)
                                        if sum(km[:-1]) else None)}


def estimation_avant(db: Session, user: Utilisateur, o: Objectif, acts: list[Activite], jour: date) -> Optional[dict]:
    """Estimation recalculée la veille de la course, avec la même méthode que les prédictions actuelles."""
    if o.sport not in (None, "") and o.sport not in cs.SPORTS_PIED:
        return None
    import analyses_service as an
    import capacites_avancees
    import prediction_service as ps
    veille = jour - timedelta(days=1)
    avant = [a for a in acts if a.debut.date() <= veille]
    if not avant:
        return None
    mesures = an._mesures_par_type(db, user.id, veille - timedelta(days=365))
    vma = (an._vma(db, user, avant, mesures, veille).get("actuelle") or {}).get("vma")
    fav = (db.query(ItineraireFavori).filter(ItineraireFavori.id == o.itineraire_id,
                                             ItineraireFavori.utilisateur_id == user.id).first()
           if o.itineraire_id else None)
    r = ps._un(o, fav, avant, vma, an._course(avant, veille),
               ps._facteurs(capacites_avancees.pentes(avant, veille)), veille)
    if not r.get("disponible"):
        return None
    return {"temps": r["temps"], "base": r.get("base_courte"), "passages": r.get("passages") or None}


def constats(ecart: Optional[int], der: Optional[dict], est: Optional[dict], reel_sec: int, ref: Optional[str]) -> list[str]:
    """Phrases neutres, tirées des seuls chiffres affichés."""
    out = []
    if est:
        t = est["temps"]
        out.append(
            f"Temps final plus rapide que l'estimation optimiste ({_ms(t['optimiste']['sec'])})." if reel_sec < t["optimiste"]["sec"]
            else f"Temps final plus lent que l'estimation prudente ({_ms(t['prudente']['sec'])})." if reel_sec > t["prudente"]["sec"]
            else f"Temps final dans la fourchette estimée ({_ms(t['optimiste']['sec'])} à {_ms(t['prudente']['sec'])}).")
    if der:
        a, b = der["moities"]
        d = b["allure_sec_km"] - a["allure_sec_km"]
        allures = f"{_allure(a['allure_sec_km'])}/km puis {_allure(b['allure_sec_km'])}/km"
        out.append(f"Deux moitiés régulières : {allures}." if abs(d) <= ECART_NOTABLE_ALLURE
                   else f"Seconde moitié plus {'lente' if d > 0 else 'rapide'} de {abs(d)} s/km ({allures}).")
        if a.get("fc") and b.get("fc"):
            out.append(f"Fréquence cardiaque moyenne : {a['fc']} bpm sur la première moitié, {b['fc']} sur la seconde.")
        if der.get("tiers") and ecart and abs(ecart) >= 30:
            meme = [t for t in der["tiers"] if t["ecart_sec"] * ecart > 0]
            if meme:
                t = max(meme, key=lambda t: abs(t["ecart_sec"]))
                nom = "au temps visé" if ref == "cible" else "à l'estimation"
                out.append(f"L'écart {nom} s'est surtout formé entre les km {_km(t['debut_km'])} et {_km(t['fin_km'])} "
                           f"({_signe(t['ecart_sec'])}).")
    return out


def compte_rendu(db: Session, user: Utilisateur, o: Objectif, auj: date) -> dict:
    acts = db.query(Activite).filter(Activite.utilisateur_id == user.id).order_by(Activite.debut).all()
    realise = cs.course_realisee(o, acts)
    base = {"objectif": {"id": o.id, "titre": o.titre, "sport": o.sport, "distance_km": o.distance_km, "dplus_m": o.dplus_m,
                         "date": o.date_cible.isoformat() if o.date_cible else None,
                         "temps_cible_sec": o.temps_cible_sec, "itineraire_id": o.itineraire_id, "notes": o.notes},
            "disponible": False}
    if not realise:
        return {**base, "raison": "Course à venir : le compte rendu apparaîtra une fois la séance importée."
                if o.date_cible and o.date_cible >= auj
                else "Aucun résultat trouvé : saisis le temps réalisé dans l'objectif, ou rattache la séance de la course."}

    trouvee = cs.seance_de_course(o, acts)
    act = trouvee[0] if trouvee else None
    jour = act.debut.date() if act else o.date_cible
    reel = realise["temps_sec"]
    ecart = reel - o.temps_cible_sec if o.temps_cible_sec else None

    import qualite_service as qs
    propres = qs.appliquer(acts, {}, qs.exclusions(db, user.id))
    est = None
    if jour:
        try:
            est = estimation_avant(db, user, o, propres, jour)
        except Exception:  # le compte rendu reste utile sans estimation
            log.exception("Estimation d'avant course impossible (objectif %s)", o.id)

    ref = "cible" if o.temps_cible_sec else "estimation" if est else None
    temps_ref = o.temps_cible_sec or (est["temps"]["visee"]["sec"] if est else None)
    der, seance = None, None
    if act:
        seance = {"id": act.id, "titre": act.titre, "date": jour.isoformat(), "distance_km": act.distance_km,
                  "duree_sec": act.duree_sec, "dplus_m": act.dplus_m, "fc_moyenne": act.fc_moyenne_bpm,
                  "fc_max": act.fc_max_bpm, "rpe": act.rpe}
        try:
            import intervals_service as iv
            t = db.query(TraceGPS).filter(TraceGPS.activite_id == act.id).first()
            brut = iv.seance_brute(user, act, json.loads(t.points) if t else None)
            if brut and trace_coherente(brut[0], act.distance_km, act.duree_sec):
                der = deroule(brut[0], act.sport, temps_ref, est["passages"] if est else None)
        except Exception:
            log.exception("Déroulé de course illisible (activité %s)", act.id)
    meteo = None
    m = db.get(MeteoActivite, act.id) if act else None
    if m:
        try:
            meteo = json.loads(m.donnees)
        except ValueError:
            meteo = None
    ecart_ref = reel - temps_ref if temps_ref else None
    return {**base, "disponible": True, "realise": realise, "seance": seance, "ecart_sec": ecart,
            "ecart_allure_sec_km": round(ecart / o.distance_km, 1) if ecart is not None and o.distance_km else None,
            "allure_sec_km": round(reel / o.distance_km) if o.distance_km else None,
            "estimation": {k: est[k] for k in ("temps", "base")} if est else None,
            "reference": ref, "deroule": der, "meteo": meteo,
            "preparation": preparation_avant(propres, jour) if jour else None,
            "constats": constats(ecart_ref, der, est, reel, ref)}
