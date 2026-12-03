"""Analyses de la chronologie des phases d'une nuit."""
from datetime import datetime, timedelta

import sommeil_chrono as sc


def nuit(depart, phases):
    t, out = depart, []
    for p, m in phases:
        f = t + timedelta(minutes=m)
        out.append([t.isoformat(), f.isoformat(), p])
        t = f
    return out


NUIT = nuit(datetime(2026, 12, 2, 22, 30), [
    ("leger", 20), ("profond", 50), ("leger", 10), ("paradoxal", 10),       # cycle 1 : 90 min
    ("leger", 40), ("profond", 20), ("leger", 10), ("paradoxal", 20),       # cycle 2 : 90 min
    ("eveil", 8), ("leger", 52), ("paradoxal", 30),                         # cycle 3 : 90 min (réveil de 8 min)
    ("eveil", 2), ("leger", 30), ("eveil", 10)])                            # fin sans paradoxal, éveil final


def test_indicateurs_d_une_nuit():
    i = sc.indicateurs(NUIT)
    assert i["cycles"] == 3 and i["cycle_min"] == 90
    assert i["sommeil_min"] == 292 and i["profond_min"] == 70
    assert i["delai_profond_min"] == 20 and i["delai_paradoxal_min"] == 80
    assert i["reveils"] == 2 and i["reveils_longs"] == 1 and i["eveil_min"] == 10 and i["reveil_max_min"] == 8
    assert i["heures_reveils"] == ["2026-12-03T01:30"]
    assert i["phase_reveil"] == "leger"
    assert i["profond_debut_pct"] == 71            # 50 des 70 min dans le premier tiers
    assert i["paradoxal_fin_pct"] == 50            # 30 des 60 min dans le dernier tiers
    assert i["efficacite"] == round(100 * 292 / 312, 1)   # éveil final compté dans le temps au lit


def test_nuit_trop_courte_ou_vide():
    assert sc.indicateurs([]) is None
    assert sc.indicateurs(nuit(datetime(2026, 12, 2, 23), [("leger", 30), ("eveil", 5)])) is None
    assert sc.indicateurs([["x", "y", "leger"]]) is None


def test_profil_type_et_moyennes():
    autre = nuit(datetime(2026, 12, 3, 22, 30), [("leger", 60), ("profond", 60), ("paradoxal", 60)])
    profil = sc.profil_type([NUIT, autre])
    p = {x["h"]: x for x in profil}
    assert p["22:30"]["leger"] == 100 and "22:15" not in p
    assert p["23:00"] == {"h": "23:00", "profond": 50.0, "leger": 50.0, "paradoxal": 0.0, "eveil": 0.0}
    m = sc.moyennes([sc.indicateurs(NUIT), sc.indicateurs(autre)])
    assert m["cycles"] == 2 and m["reveils"] == 1


def test_comparaison_et_phase_au_reveil():
    nuits = [{"chargee": i < 3, "profond_min": 60 if i < 3 else 80, "phase_reveil": "leger", "energie": 4} for i in range(6)]
    c = sc.comparer(nuits, "chargee")
    assert c["pret"] and c["moy_avec"]["profond_min"] == 60 and c["moy_sans"]["profond_min"] == 80
    assert sc.comparer(nuits[:4], "chargee")["pret"] is False
    assert sc.comparer([{"chargee": None}] * 6, "chargee")["pret"] is False
    r = {x["phase"]: x for x in sc.par_phase_reveil(nuits)}
    assert r["leger"]["energie"] == 4 and r["profond"]["nuits"] == 0 and r["profond"]["energie"] is None


def test_seuil_de_charge():
    assert sc.seuil_charge([100, 200]) is None
    assert sc.seuil_charge([0, 100, 200, 300, 400, 500, 600, 700, 800, 900]) == 700
