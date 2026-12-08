"""« Mon Carnet <année> » : ouverture le 10 décembre, annonce vue une fois, pages présentes selon les données."""
import json
from datetime import date, datetime, timedelta

import pytest

import recap_service as rc
import suivi_service as sv
from models import Activite, MesureSante, SeancePrevue


@pytest.fixture(autouse=True)
def _sans_forcage(monkeypatch):
    monkeypatch.delenv("RECAP_OUVERT", raising=False)


def _le(monkeypatch, jour: date):
    monkeypatch.setattr(sv, "aujourdhui", lambda user: jour)


def _seance(db, user, jour: date, sport="course", heure=18, **champs):
    a = Activite(utilisateur_id=user.id, source="manuel", sport=sport,
                 debut=datetime(jour.year, jour.month, jour.day, heure), duree_sec=champs.pop("duree_sec", 3600),
                 titre=champs.pop("titre", "Séance"), **champs)
    db.add(a)
    db.flush()
    return a


def _annee(db, user, annee=2026, nb=8):
    return [_seance(db, user, date(annee, 3, 2) + timedelta(days=7 * i), distance_km=10.0, dplus_m=100) for i in range(nb)]


def test_annee_racontee():
    assert rc.annee_du_recap(date(2026, 12, 9)) == 2025
    assert rc.annee_du_recap(date(2026, 12, 10)) == 2026
    assert rc.annee_du_recap(date(2027, 6, 1)) == 2026
    assert rc.annee_du_recap(date(2027, 12, 10)) == 2027


def test_ouverture_le_10_decembre(db, user, monkeypatch):
    _annee(db, user)
    _le(monkeypatch, date(2026, 12, 9))
    assert rc.etat(db, user) == {"annee": 2025, "disponible": False, "vu": False}
    assert rc.recap(db, user) is None
    _le(monkeypatch, date(2026, 12, 10))
    assert rc.etat(db, user) == {"annee": 2026, "disponible": True, "vu": False}
    # Il reste consultable l'année suivante, jusqu'à l'ouverture du récap d'après
    _le(monkeypatch, date(2027, 12, 9))
    assert rc.etat(db, user)["annee"] == 2026 and rc.etat(db, user)["disponible"]
    _le(monkeypatch, date(2027, 12, 10))
    assert rc.etat(db, user) == {"annee": 2027, "disponible": False, "vu": False}


def test_pas_de_recap_avant_la_fonction_ni_sans_seances(db, user, monkeypatch):
    _annee(db, user, annee=2025)
    _le(monkeypatch, date(2026, 6, 1))
    assert not rc.etat(db, user)["disponible"]            # 2025 : avant la première année racontée
    _annee(db, user, annee=2026, nb=rc.SEANCES_MIN - 1)
    _le(monkeypatch, date(2026, 12, 20))
    assert not rc.etat(db, user)["disponible"]            # trop peu de séances pour raconter l'année


def test_forcage_reserve_aux_essais(db, user, monkeypatch):
    _annee(db, user)
    _le(monkeypatch, date(2026, 12, 8))
    monkeypatch.setenv("RECAP_OUVERT", "1")
    assert rc.etat(db, user) == {"annee": 2026, "disponible": True, "vu": False}


def test_vu_une_fois(db, user, monkeypatch):
    _annee(db, user)
    _le(monkeypatch, date(2026, 12, 12))
    rc.marquer_vu(user, 2026)
    rc.marquer_vu(user, 2026)
    assert json.loads(user.recaps_vus) == [2026]
    assert rc.etat(db, user)["vu"]
    user.recaps_vus = "pas du json"
    assert rc.vus(user) == []


def test_pages_de_base(db, user, monkeypatch):
    acts = _annee(db, user)                                # 8 lundis de suite à partir du 2 mars, 10 km et 100 m
    _seance(db, user, date(2026, 3, 3), sport="velo", heure=9, distance_km=60.0, dplus_m=900, duree_sec=3 * 3600,
            titre="Grande boucle")
    _le(monkeypatch, date(2026, 12, 12))
    r = rc.recap(db, user)
    t = r["totaux"]
    assert (r["annee"], r["du"], r["au"], r["en_cours"]) == (2026, "2026-01-01", "2026-12-12", True)
    assert (t["nb"], t["km"], t["km_pied"], t["dplus_m"], t["nb_sports"]) == (9, 140.0, 80.0, 1700, 2)
    assert t["jours_actifs"] == 9 and t["jours_ecoules"] == 346 and t["semaines_actives"] == 8
    cal = r["calendrier"]
    assert cal["serie"] == {"jours": 2, "debut": "2026-03-02", "fin": "2026-03-03"}
    assert cal["jour_prefere"] == "lundi" and cal["jour_charge"] == {"nom": "lundi", "duree_sec": 8 * 3600}
    assert cal["creneau"] == {"heure": 18, "nb": 8}
    assert r["temps_fort"]["mois"] == 2 and r["temps_fort"]["deuxieme"] == 3
    assert r["temps_fort"]["semaine"]["debut"] == "2026-03-02" and r["temps_fort"]["semaine"]["nb"] == 2
    assert [s["sport"] for s in r["sports"]] == ["course", "velo"]
    assert r["denivele"]["total"] == 1700 and r["denivele"]["sports"][0]["sport"] == "velo"
    cles = {m["cle"]: m for m in r["marquantes"]}
    assert cles["pied"]["id"] == acts[0].id and cles["pied"]["record_carnet"]
    assert cles["duree"]["titre"] == "Grande boucle"
    assert "velo" not in cles                               # déjà citée pour sa durée : pas deux fois la même sortie
    # Rien à raconter sur la renfo, les nuits ou le cœur : les pages n'existent pas
    assert r["renfo"] is None and r["muscles"] is None and r["nuits"] is None and r["coeur"] is None


def test_annee_terminee(db, user, monkeypatch):
    _annee(db, user)
    _le(monkeypatch, date(2027, 2, 1))
    r = rc.recap(db, user)
    assert (r["au"], r["en_cours"], r["totaux"]["jours_ecoules"], r["totaux"]["semaines_ecoulees"]) == \
        ("2026-12-31", False, 365, 53)


def test_renfo_et_muscles(db, user, monkeypatch):
    _annee(db, user)
    pull = [_seance(db, user, date(2026, 4, 1) + timedelta(days=7 * i), sport="muscu", titre="Pull", duree_sec=2400)
            for i in range(3)]
    _seance(db, user, date(2026, 5, 6), sport="muscu", titre="Push + gainage", duree_sec=3000)
    guidee = _seance(db, user, date(2026, 11, 10), sport="muscu", titre="Séance du mardi", duree_sec=3000)
    db.add(SeancePrevue(utilisateur_id=user.id, jour=date(2026, 11, 10), sport="muscu", titre="Séance du mardi",
                        activite_id=guidee.id, deroule=json.dumps({"exercices": [
                            {"nom": "Tractions pronation", "series_faites": 4},
                            {"nom": "Squats sautés", "series_faites": 3},
                            {"nom": "Dips", "series_faites": 5, "passe": True}]})))
    db.flush()
    _le(monkeypatch, date(2026, 12, 12))
    r = rc.recap(db, user)
    renfo = r["renfo"]
    assert (renfo["nb"], renfo["premiere"], renfo["par_mois"][3], renfo["mois_top"]) == (5, "2026-04-01", 3, {"index": 3, "nb": 3})
    assert renfo["types"][0] == {"cle": "tirage", "libelle": "tirage", "nb": 3}
    m = {x["muscle"]: x for x in r["muscles"]["muscles"]}
    assert (m["dos"]["seances"], m["dos"]["series"], m["dos"]["palier"]) == (4, 4, 3)   # 3 « Pull » + la guidée
    assert (m["biceps"]["seances"], m["biceps"]["series"]) == (4, 2)                      # secondaire : demi-série
    assert m["abdos"]["seances"] == 1 and m["abdos"]["palier"] == 2
    assert m["quadriceps"]["series"] == 3 and "triceps" in m and m["triceps"]["series"] == 0  # dips passés : non comptés
    assert (r["muscles"]["comptees"], r["muscles"]["deduites"], r["muscles"]["series_depuis"]) == (1, 4, "2026-11-10")
    assert r["muscles"]["muscles"][0]["muscle"] == "dos"
    assert len(pull) == 3


def test_nuits_et_coeur(db, user, monkeypatch):
    acts = _annee(db, user)
    acts[0].details = json.dumps({"zones_fc": [{"min_passees": m} for m in (120, 40, 20, 10, 5)]})
    for i in range(10):
        j = date(2026, 10, 14) + timedelta(days=i)
        for type_, v in (("sommeil", 8 + i / 10), ("sommeil_profond", 1.0), ("coucher", 23.5 if i % 2 else 24.5),
                         ("lever", 7.5), ("fc_repos", 50 + i), ("pas", 8000 + 100 * i)):
            db.add(MesureSante(utilisateur_id=user.id, type=type_, jour=j, valeur=v))
    db.add(MesureSante(utilisateur_id=user.id, type="sommeil", jour=date(2025, 12, 31), valeur=12))  # autre année
    db.flush()
    _le(monkeypatch, date(2026, 12, 12))
    r = rc.recap(db, user)
    n = r["nuits"]
    assert (n["nb"], n["moyenne_h"], n["depuis"], n["partiel"]) == (10, 8.45, "2026-10-14", True)
    assert n["plus_longue"] == {"h": 8.9, "jour": "2026-10-23"}
    assert n["phases"] == {"profond": 1.0, "leger": None, "paradoxal": None}
    assert (n["coucher_h"], n["lever_h"]) == (0.0, 7.5)     # 23 h 30 et 0 h 30 → minuit en moyenne
    assert [s["debut"] for s in n["semaines"]] == ["2026-10-12", "2026-10-19"]
    c = r["coeur"]
    assert c["zones_min"] == [120, 40, 20, 10, 5]
    assert c["fc_repos"] == {"moyenne": 54, "min": 50, "jour_min": "2026-10-14"}
    assert c["pas"]["total"] == 84500 and c["pas"]["record"] == 8900 and c["pas"]["jour_record"] == "2026-10-23"


def test_routes(db, user, monkeypatch):
    from fastapi.testclient import TestClient

    import deps
    from main import app
    _annee(db, user)
    user.password_hash = "empreinte-factice"      # sans mot de passe, aucune session n'est acceptée
    db.commit()
    deps._tentatives.clear()
    entetes = {"Authorization": f"Bearer {deps._create_token(user)}"}
    with TestClient(app) as client:
        assert client.get("/api/recap/etat").status_code == 401
        _le(monkeypatch, date(2026, 12, 9))
        assert client.get("/api/recap/etat", headers=entetes).json()["disponible"] is False
        assert client.get("/api/recap", headers=entetes).status_code == 404
        assert client.post("/api/recap/vu", headers=entetes).json()["vu"] is False   # rien à marquer avant l'ouverture
        _le(monkeypatch, date(2026, 12, 10))
        assert client.get("/api/recap/etat", headers=entetes).json() == {"annee": 2026, "disponible": True, "vu": False}
        assert client.get("/api/recap", headers=entetes).json()["totaux"]["nb"] == 8
        assert client.post("/api/recap/vu", headers=entetes).json()["vu"] is True
        assert client.get("/api/recap/etat", headers=entetes).json()["vu"] is True
