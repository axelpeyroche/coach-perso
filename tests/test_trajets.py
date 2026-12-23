"""Page Trajets : ce qui compte comme un trajet, totaux par période et par compte."""
from datetime import date, datetime

import carnet_service as cs
import trajets_service as ts
from models import Activite, Utilisateur

AUJ = date(2026, 12, 22)


def _act(user, jour, titre=None, sport="velo", km=5.0, sec=1200, **k):
    return Activite(utilisateur_id=user.id, sport=sport, titre=titre, distance_km=km, duree_sec=sec,
                    debut=datetime(jour.year, jour.month, jour.day, 8), **k)


def test_totaux_par_periode_et_par_compte(db, user):
    autre = Utilisateur(email="trajets@exemple.test", nom="Autre")
    db.add(autre)
    db.flush()
    db.add_all([
        _act(user, date(2026, 12, 21), "Vélotaf"),
        _act(user, date(2026, 12, 21), sport="marche", km=1.5, sec=900),
        _act(user, date(2026, 11, 3)),
        _act(user, date(2025, 12, 1)),
        _act(user, date(2025, 12, 28)),                                   # après la même date l'an dernier
        _act(user, date(2026, 12, 20), "Sortie vallonnée", km=40, sec=6000),  # séance
        _act(user, date(2026, 12, 19), km=40, sec=6000),                  # sans titre mais longue : séance
        _act(user, date(2026, 12, 18), "Footing", sport="course"),
        _act(autre, date(2026, 12, 21), "Vélotaf"),
    ])
    db.commit()
    r = ts.synthese(db, user, AUJ, limite=2)
    t = r["totaux"]
    assert (t["semaine"]["nb"], t["semaine"]["jours"], t["semaine"]["km"]) == (2, 1, 6.5)
    assert (t["mois"]["nb"], t["annee"]["nb"], t["total"]["nb"]) == (2, 3, 5)
    assert t["annee"]["velo"]["nb"] == 2 and t["annee"]["marche"]["duree_sec"] == 900
    assert r["an_dernier"] == {"nb": 1, "km": 5.0, "duree_sec": 1200}
    assert [m["mois"] for m in r["mois"]][::11] == ["2026-01", "2026-12"]
    assert r["mois"][-1]["km_velo"] == 5.0 and r["mois"][-1]["h_marche"] == 0.25
    assert r["part_temps_pct"] == 20 and r["depuis"] == "2025-12-01"
    assert len(r["recents"]) == 2 and all(a["trajet"] for a in r["recents"])


def test_sans_trajet(db, user):
    r = ts.synthese(db, user, AUJ)
    assert r["totaux"]["total"]["nb"] == 0 and r["recents"] == [] and r["jour_prefere"] is None


def test_tendances_des_tuiles(db, user):
    acts = [_act(user, date(2026, 12, j), "Footing", sport="course", sec=3600, rpe=5) for j in (1, 8, 15, 22)]
    t = cs.calculer_stats(acts, AUJ)["tendances"]
    assert len(t["acwr"]) == len(t["h_28j"]) == len(t["jours_28j"]) == 8
    assert t["jours_28j"][-1] == 4 and t["h_28j"][-1] == 4 and t["acwr"][-1] == 1
    assert t["jours_28j"][0] == 0 and t["acwr"][0] is None
