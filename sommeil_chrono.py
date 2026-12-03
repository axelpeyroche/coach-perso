"""
Analyses tirées de la chronologie des phases d'une nuit (table phases_nuit, champ « SleepStages »).

Une nuit = segments [début ISO, fin ISO, phase] triés, heures locales, phase = profond | leger | paradoxal | eveil.
Fonctions pures : aucune lecture en base ici.
"""
from __future__ import annotations

from datetime import datetime, timedelta
from statistics import mean
from typing import Optional

PHASES = ("profond", "leger", "paradoxal", "eveil")
REVEIL_LONG_MIN = 5      # un réveil d'au moins 5 min se ressent le lendemain
FUSION_PARADOXAL_MIN = 15  # deux épisodes de paradoxal séparés de moins de 15 min = le même
CYCLE_MIN, CYCLE_MAX = 40, 150  # bornes d'un cycle plausible, en minutes
HEURE_TARDIVE = 19       # une séance qui finit après 19 h est « du soir »


def _lire(segments) -> list[tuple[datetime, datetime, str]]:
    out = []
    for s in segments or []:
        try:
            a, b, p = datetime.fromisoformat(s[0]), datetime.fromisoformat(s[1]), s[2]
        except (ValueError, TypeError, IndexError):
            continue
        if b > a and p in PHASES:
            out.append((a, b, p))
    return sorted(out)


def _min(a: datetime, b: datetime) -> float:
    return (b - a).total_seconds() / 60


def _recouvrement(seg, a: datetime, b: datetime) -> float:
    return max(_min(max(seg[0], a), min(seg[1], b)), 0)


def indicateurs(segments) -> Optional[dict]:
    """Indicateurs d'une nuit, ou None si la chronologie est trop courte (moins d'1 h de sommeil)."""
    segs = _lire(segments)
    dormis = [s for s in segs if s[2] != "eveil"]
    if not dormis:
        return None
    debut, fin = dormis[0][0], max(s[1] for s in dormis)   # endormissement → dernier sommeil
    periode = _min(debut, fin)
    sommeil = sum(_min(s[0], s[1]) for s in dormis)
    if sommeil < 60 or periode <= 0:
        return None
    tiers = periode / 3
    t1, t2 = debut + timedelta(minutes=tiers), debut + timedelta(minutes=2 * tiers)

    def total(phase, a=debut, b=fin):
        return sum(_recouvrement(s, a, b) for s in segs if s[2] == phase)

    profond, paradoxal = total("profond"), total("paradoxal")

    # Réveils : éveil entre l'endormissement et le dernier sommeil (segments contigus réunis)
    reveils: list[list] = []
    for s in segs:
        if s[2] != "eveil" or s[0] < debut or s[0] >= fin:
            continue
        if reveils and _min(reveils[-1][1], s[0]) < 1:
            reveils[-1][1] = s[1]
        else:
            reveils.append([s[0], s[1]])
    durees = [_min(a, b) for a, b in reveils]

    # Épisodes de paradoxal (réunis s'ils sont proches) : chacun clôt un cycle
    episodes: list[list] = []
    for s in segs:
        if s[2] != "paradoxal":
            continue
        if episodes and _min(episodes[-1][1], s[0]) < FUSION_PARADOXAL_MIN:
            episodes[-1][1] = s[1]
        else:
            episodes.append([s[0], s[1]])
    episodes = [e for e in episodes if _min(e[0], e[1]) >= 3]
    bornes = [debut] + [e[1] for e in episodes]
    cycles = [_min(a, b) for a, b in zip(bornes, bornes[1:])]
    plausibles = [c for c in cycles if CYCLE_MIN <= c <= CYCLE_MAX]

    # Temps éveillé total sur la période du coucher enregistré au lever (éveil d'avant et d'après compris)
    etendue = _min(segs[0][0], max(s[1] for s in segs))
    derniere = max(dormis, key=lambda s: s[1])[2]
    return {
        "endormissement": debut.isoformat(timespec="minutes"),
        "reveil": fin.isoformat(timespec="minutes"),
        "sommeil_min": round(sommeil),
        "efficacite": round(100 * sommeil / etendue, 1) if etendue > 0 else None,
        "cycles": len(cycles),
        "cycle_min": round(mean(plausibles)) if plausibles else None,
        "profond_min": round(profond),
        "profond_debut_pct": round(100 * total("profond", debut, t1) / profond) if profond >= 5 else None,
        "delai_profond_min": round(_min(debut, next(s[0] for s in segs if s[2] == "profond"))) if profond else None,
        "delai_paradoxal_min": round(_min(debut, episodes[0][0])) if episodes else None,
        "paradoxal_fin_pct": round(100 * total("paradoxal", t2, fin) / paradoxal) if paradoxal >= 5 else None,
        "reveils": len(reveils),
        "reveils_longs": sum(1 for d in durees if d >= REVEIL_LONG_MIN),
        "eveil_min": round(sum(durees)),
        "reveil_max_min": round(max(durees)) if durees else 0,
        "heures_reveils": [a.isoformat(timespec="minutes") for (a, _), d in zip(reveils, durees) if d >= REVEIL_LONG_MIN],
        "phase_reveil": derniere,
    }


CLES_MOYENNES = ("efficacite", "cycles", "cycle_min", "profond_debut_pct", "delai_profond_min", "delai_paradoxal_min",
                 "paradoxal_fin_pct", "reveils", "reveils_longs", "eveil_min", "profond_min", "sommeil_min")


def moyennes(nuits: list[dict], cles=CLES_MOYENNES) -> dict:
    out = {}
    for c in cles:
        vals = [n[c] for n in nuits if n.get(c) is not None]
        out[c] = round(mean(vals), 1) if vals else None
    return out


def profil_type(chronologies: list, pas_min: int = 15, depart_h: int = 20, duree_h: int = 16) -> list[dict]:
    """Nuit type : pour chaque tranche d'horloge (de 20 h à midi), part des nuits passées dans chaque phase (en %).
    Seules les tranches où au moins une nuit a des données sont rendues."""
    nb = duree_h * 60 // pas_min
    cumul = [{p: 0.0 for p in PHASES} for _ in range(nb)]
    nuits = 0
    for segments in chronologies:
        segs = _lire(segments)
        if not segs:
            continue
        nuits += 1
        fin = max(s[1] for s in segs)
        # Origine : 20 h la veille du réveil
        origine = datetime(fin.year, fin.month, fin.day, depart_h) - timedelta(days=1)
        if fin.hour >= depart_h:   # nuit finie avant minuit (sieste du soir, décalage) : origine le jour même
            origine += timedelta(days=1)
        for i in range(nb):
            a = origine + timedelta(minutes=i * pas_min)
            b = a + timedelta(minutes=pas_min)
            for s in segs:
                r = _recouvrement(s, a, b)
                if r > 0:
                    cumul[i][s[2]] += r / pas_min
    if not nuits:
        return []
    out = []
    for i, c in enumerate(cumul):
        if sum(c.values()) <= 0:
            continue
        m = (depart_h * 60 + i * pas_min) % 1440
        out.append({"h": f"{m // 60:02d}:{m % 60:02d}", **{p: round(100 * v / nuits, 1) for p, v in c.items()}})
    return out


def comparer(nuits: list[dict], critere: str, cles=("profond_min", "reveils", "eveil_min", "efficacite", "sommeil_min"),
             minimum: int = 3) -> Optional[dict]:
    """Moyennes des nuits où `critere` est vrai face aux autres. None s'il n'y a pas `minimum` nuits de chaque côté."""
    avec = [n for n in nuits if n.get(critere)]
    sans = [n for n in nuits if n.get(critere) is False]
    if len(avec) < minimum or len(sans) < minimum:
        return {"avec": len(avec), "sans": len(sans), "minimum": minimum, "pret": False}
    return {"avec": len(avec), "sans": len(sans), "minimum": minimum, "pret": True,
            "moy_avec": moyennes(avec, cles), "moy_sans": moyennes(sans, cles)}


def par_phase_reveil(nuits: list[dict], minimum: int = 3) -> list[dict]:
    """Énergie du matin (1 à 5, saisie dans « Ressenti du matin ») selon la phase du dernier sommeil."""
    out = []
    for p in ("leger", "paradoxal", "profond"):
        groupe = [n for n in nuits if n.get("phase_reveil") == p]
        notes = [n["energie"] for n in groupe if n.get("energie") is not None]
        out.append({"phase": p, "nuits": len(groupe), "notes": len(notes),
                    "energie": round(mean(notes), 1) if len(notes) >= minimum else None})
    return out


def seuil_charge(charges: list[float]) -> Optional[float]:
    """Journée « chargée » : charge au-dessus du 3e quartile des jours d'entraînement (au moins 8 jours connus)."""
    c = sorted(x for x in charges if x and x > 0)
    if len(c) < 8:
        return None
    return c[int(0.75 * (len(c) - 1))]
