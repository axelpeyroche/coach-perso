"""Records de muscu : séances guidées et notes, sans mot parasite."""
from datetime import date, datetime
from types import SimpleNamespace as N

import suivi_service as sv


def _ligne(jour, nom, reps=None, **k):
    return {"jour": jour, "nom": nom, "groupes": {"dos": 1}, "series": 3, "reps": reps, "tenue_s": None, "kg": None,
            "max": False, "source": "guidee", **k}


def _act(i, jour):
    return N(id=i, sport="muscu", debut=datetime(jour.year, jour.month, jour.day, 18), duree_sec=3600, titre="Muscu", notes=None)


def test_records_guides_et_parasite():
    j1, j2 = date(2026, 12, 1), date(2026, 12, 8)
    r = sv._records_muscu([_act(1, j1), _act(2, j2)], [
        _ligne(j1, "Tractions", 6.0), _ligne(j2, "Tractions", 8.0, kg=5.0),
        _ligne(j2, "Planche", tenue_s=60),
        _ligne(j2, "Douleur", 3.0, groupes={}, max=True, source="notes"),
    ])
    ex = {e["nom"]: e for e in r["exercices"]}
    assert set(ex) == {"Tractions", "Planche"}
    assert ex["Tractions"]["nb"] == 2 and ex["Tractions"]["meilleure_serie"]["activite_id"] == 2
    assert [p["reps"] for p in ex["Tractions"]["progression"]] == [6.0, 8.0]
    assert ex["Planche"]["meilleure_serie"]["tenue_s"] == 60
    assert r["nb_notees"] == 2


def test_records_sans_series():
    r = sv._records_muscu([_act(1, date(2026, 12, 1))])
    assert r["exercices"] == [] and r["nb_notees"] == 0
